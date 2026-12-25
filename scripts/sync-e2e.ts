#!/usr/bin/env node
// `vp run e2e:sync`: the real daemon on a real folder against a real server. Notes and files are created, edited,
// moved and deleted on both sides, with the laptop offline and killed midway, then both sides are compared note by
// note. Prints how long each change took to reach the other side.
//   --stage standalone   the server to use (default: starts the standalone one and stops it after)
//   --keep               leave the folder and the daemon's log, and say where they are
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import * as S from "effect/Schema";

import { configDir, loadConfig, saveConfig } from "../apps/cli/src/config.ts";
import { cliToken, seed, signInLink } from "./dev-auth.ts";
import { scriptedAgent } from "./scenarios/agent.ts";
import type { Agent } from "./scenarios/agent.ts";

const ROOT = join(import.meta.dirname, "..");
const WAIT_MS = 30_000;
const POLL_MS = 20;
/** Fewer than five notes at once: five or more pause as a mass change. Each burst is killed this long after it. */
const BURST = 4;
const KILLED_AFTER_MS = [0, 40, 120, 250];
const MANY = 8;
const ROUNDS = 5;

const TRANSCRIPT = "Northvale University\nBSc Computer Science\nCGPA 3.82 on a scale of 4\n";
const PASSPORT =
  "PASSPORT\nP<XKXKARIM<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<<\nX12345678<XKX0001019F3001012<<<<<<<<<<<<<<04\n";

const Note = S.Struct({
  id: S.String,
  rev: S.Finite,
  body: S.optionalKey(S.String),
  fields: S.JsonObject,
});
type Note = typeof Note.Type;
const Notes = S.decodeUnknownSync(S.Struct({ notes: S.Array(Note) }));
const Applied = S.decodeUnknownSync(S.Struct({ status: S.Literal("applied"), id: S.optionalKey(S.String) }));
const Rows = S.decodeUnknownSync(
  S.Struct({
    rows: S.Array(S.Struct({ path: S.String, fields: S.optionalKey(S.JsonObject) })),
    next: S.optionalKey(S.NullOr(S.String)),
  }),
);
const Counts = S.decodeUnknownSync(S.Struct({ counts: S.Struct({ byType: S.Record(S.String, S.Finite) }) }));
const Uploaded = S.decodeUnknownSync(S.Struct({ file: S.Struct({ sha256: S.String }) }));
const Files = S.decodeUnknownSync(S.Struct({ files: S.Array(S.Struct({ name: S.NullOr(S.String) })) }));
const NeedsApproval = S.is(S.Struct({ challenge: S.String }));
type Args = Parameters<Agent["call"]>[1];

/** Waits for `read` to give something, and says what never came when it doesn't. */
async function until<T>(what: string, read: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const end = performance.now() + WAIT_MS;
  for (;;) {
    const got = await read();
    if (got !== undefined) return got;
    if (performance.now() > end) throw new Error(`never happened: ${what}`);
    await sleep(POLL_MS);
  }
}

const took: Record<string, Array<number>> = {};
async function timed<T, Seen>(name: string, change: () => T | Promise<T>, seen: (made: T) => Promise<Seen>) {
  const from = performance.now();
  const made = await change();
  await seen(made);
  (took[name] ??= []).push(performance.now() - from);
  return made;
}

const front = (title: string, more = "") => `---\ntype: Note\ntitle: ${title}\n${more}---\n`;

/** The person's own session on the site, for what only they may do: uploads, a file's kind, a laptop's access. */
async function person(origin: string, devToken: string, as: string) {
  const signIn = await fetch(`${origin}/dev/sign-in?as=${as}`, {
    method: "POST",
    headers: { authorization: `Bearer ${devToken}` },
  });
  const cookie = signIn.headers.get("set-cookie")?.split(";")[0] ?? "";
  const headers = { cookie, origin };
  const send = (path: string, body: Args) =>
    fetch(origin + path, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  /** Signs with the dev stand-in when the record asks for a passkey, as the page does. */
  async function approved(path: string, body: Args): Promise<void> {
    let res = await send(path, body);
    let answer: unknown = await res.json();
    if (res.status === 409 && NeedsApproval(answer)) {
      await send("/dev/passkey", { action: answer.challenge });
      res = await send(path, Object.assign({}, body, { challenge: answer.challenge }));
      answer = await res.json();
    }
    if (!res.ok) throw new Error(`${path} answered ${res.status}: ${JSON.stringify(answer)}`);
  }
  return {
    approved,
    async upload(name: string, text: string) {
      const res = await fetch(`${origin}/api/files`, {
        method: "POST",
        headers: { ...headers, "content-type": "text/plain", "x-file-name": encodeURIComponent(name) },
        body: text,
      });
      return Uploaded(await res.json()).file.sha256;
    },
    /** As the person sees them: an agent isn't told the name of a file nobody has confirmed. */
    files: async () => Files(await (await fetch(`${origin}/api/files`, { headers })).json()).files,
    async laptopId() {
      const page = await (await fetch(`${origin}/account`, { headers })).text();
      const id = /data-laptop="([\w-]+)"/.exec(page)?.[1];
      if (!id) throw new Error("the account page lists no laptop");
      return id;
    },
  };
}

class Laptop {
  readonly home = realpathSync(mkdtempSync(join(tmpdir(), "kipi-sync-e2e-")));
  readonly root = join(this.home, "kipi");
  readonly env = {
    ...process.env,
    HOME: this.home,
    XDG_CONFIG_HOME: join(this.home, ".config"),
    APPDATA: this.home,
    KIPI_TOKEN: "",
  };
  readonly #bun = createRequire(join(ROOT, "apps/cli/package.json")).resolve("bun/bin/bun.exe");
  readonly #log = createWriteStream(join(this.home, "daemon.log"), { flags: "a" });
  #daemon: ChildProcess | undefined;

  constructor(server: string, token: string) {
    mkdirSync(this.root);
    saveConfig(this.config, {
      deviceId: "sync-e2e",
      vault: this.root,
      server,
      token,
      offlineModel: false,
    });
  }

  get config() {
    return configDir(this.env, process.platform, this.home);
  }

  #spawn(args: ReadonlyArray<string>) {
    return spawn(this.#bun, [join(ROOT, "apps/cli/src/main.ts"), ...args], {
      env: this.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  }

  async run(...args: Array<string>): Promise<string> {
    const child = this.#spawn(args);
    let out = "";
    child.stdout.on("data", (data) => (out += String(data)));
    child.stderr.on("data", (data) => (out += String(data)));
    await new Promise((resolve) => void child.on("close", resolve));
    return out;
  }

  async start() {
    const daemon = this.#spawn(["daemon", "run"]);
    this.#daemon = daemon;
    daemon.stderr.pipe(this.#log, { end: false });
    const syncing = new Promise<void>((resolve, reject) => {
      daemon.stdout.on("data", (data) => {
        this.#log.write(data);
        if (String(data).includes("Syncing")) resolve();
      });
      daemon.on("close", (code) => reject(new Error(`the daemon stopped (${code}): ${this.log()}`)));
    });
    await syncing;
  }

  async stop(signal: "SIGTERM" | "SIGKILL" = "SIGTERM") {
    const daemon = this.#daemon;
    if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
    const closed = new Promise((resolve) => void daemon.on("close", resolve));
    daemon.kill(signal);
    await closed;
    this.#daemon = undefined;
  }

  log() {
    return existsSync(join(this.home, "daemon.log"))
      ? readFileSync(join(this.home, "daemon.log"), "utf8").slice(-3_000)
      : "";
  }

  read(path: string): string | undefined {
    try {
      return readFileSync(join(this.root, path), "utf8");
    } catch {
      return undefined;
    }
  }

  write(path: string, text: string) {
    mkdirSync(dirname(join(this.root, path)), { recursive: true });
    writeFileSync(join(this.root, path), text);
  }

  move(from: string, to: string) {
    mkdirSync(dirname(join(this.root, to)), { recursive: true });
    renameSync(join(this.root, from), join(this.root, to));
  }

  remove(path: string) {
    rmSync(join(this.root, path));
  }

  paths(): Array<string> {
    return readdirSync(this.root, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll(sep, "/"))
      .filter(
        (path) => !path.startsWith(".") && !/^(?:AGENTS|CLAUDE|INDEX)\.md$|(?:^|\/)CONTEXT\.md$/.test(path),
      )
      .filter((path) => /\.\w+$/.test(path));
  }
}

/** The record, as an agent with full access reads and changes it. */
class Cloud {
  readonly #agent: Agent;
  constructor(agent: Agent) {
    this.#agent = agent;
  }

  async call(name: string, args: Args) {
    const answer = await this.#agent.call(name, args);
    if (!answer.ok) throw new Error(`${name}: ${answer.error}`);
    return answer.value;
  }

  async change(name: string, args: Args) {
    return Applied(await this.call(name, args));
  }

  /** The note at `path`, or nothing. */
  async at(path: string): Promise<Note | undefined> {
    const answer = await this.#agent.call("get", { paths: [path] });
    return answer.ok ? Notes(answer.value).notes[0] : undefined;
  }

  async rows(type: string, fields: Array<string>) {
    const all = [];
    let cursor: string | null | undefined;
    do {
      const page = Rows(await this.call("query", { type, fields, limit: 100, ...(cursor && { cursor }) }));
      all.push(...page.rows);
      cursor = page.next;
    } while (cursor);
    return all;
  }

  /** Every live note's path. */
  async paths(): Promise<Array<string>> {
    const { counts } = Counts(await this.call("describe", { sections: ["counts"] }));
    const rows = await Promise.all(Object.keys(counts.byType).map((type) => this.rows(type, ["title"])));
    return rows.flat().map((row) => row.path);
  }
}

const passed = (step: string) => console.log(`ok    ${step}`);

async function syncs(laptop: Laptop, cloud: Cloud, me: Awaited<ReturnType<typeof person>>) {
  const here = (path: string, text: string) =>
    until(`${path} on the laptop with "${text}"`, () => laptop.read(path)?.includes(text) || undefined);
  const gone = (path: string) =>
    until(`${path} to leave the laptop`, () => laptop.read(path) === undefined || undefined);
  const there = (path: string, text: string) =>
    until(`${path} in the record with "${text}"`, async () => {
      const note = await cloud.at(path);
      return note && `${note.body}${JSON.stringify(note.fields)}`.includes(text) ? note : undefined;
    });
  const left = (path: string) =>
    until(`${path} to leave the record`, async () => ((await cloud.at(path)) ? undefined : true));

  await timed(
    "first sync",
    () => laptop.start(),
    () => here("facts/roles/acme-intern-2025.md", "Acme Robotics"),
  );
  if (laptop.paths().some((path) => path.startsWith("facts/tests/")))
    throw new Error("a sensitive note is on a laptop that doesn't keep them");
  passed("the laptop gets the record's notes, and no sensitive one");

  for (let i = 0; i < ROUNDS; i++) {
    const path = `notes/cloud-${i}.md`;
    const note = await timed(
      "cloud to laptop",
      () => cloud.change("create", { type: "Note", path, fields: { title: `Cloud ${i}` }, body: "first\n" }),
      () => here(path, "first"),
    );
    const { rev } = await there(path, "first");
    await timed(
      "cloud to laptop",
      () => cloud.change("update", { id: note.id ?? "", rev, set: { place: "Berlin" } }),
      () => here(path, "Berlin"),
    );
    await timed(
      "laptop to cloud",
      () => laptop.write(`notes/laptop-${i}.md`, `${front(`Laptop ${i}`)}first\n`),
      () => there(`notes/laptop-${i}.md`, "first"),
    );
    // The record gives the new note its id, so the edit starts from the file as it is now.
    const mine = await until("the note's id in its file", () => {
      const text = laptop.read(`notes/laptop-${i}.md`);
      return text?.includes("id: ") ? text : undefined;
    });
    await timed(
      "laptop to cloud",
      () => laptop.write(`notes/laptop-${i}.md`, `${mine}second\n`),
      () => there(`notes/laptop-${i}.md`, "second"),
    );
  }
  passed("notes created and edited on either side reach the other");

  laptop.move("notes/laptop-0.md", "notes/moved/laptop-0.md");
  await there("notes/moved/laptop-0.md", "second");
  await left("notes/laptop-0.md");
  laptop.remove("notes/laptop-1.md");
  await left("notes/laptop-1.md");
  const doomed = await there("notes/cloud-1.md", "first");
  await cloud.change("update", { id: doomed.id, rev: doomed.rev, delete: true });
  await gone("notes/cloud-1.md");
  const moving = await there("notes/cloud-0.md", "first");
  await cloud.change("update", { id: moving.id, rev: moving.rev, move: "notes/moved/cloud-0.md" });
  await here("notes/moved/cloud-0.md", "first");
  await gone("notes/cloud-0.md");
  passed("moves and deletes on either side reach the other");

  await laptop.stop();
  const both = await there("notes/cloud-2.md", "first");
  await cloud.change("update", { id: both.id, rev: both.rev, set: { place: "Munich" } });
  await cloud.change("create", { type: "Note", path: "notes/while-away.md", fields: { title: "Away" } });
  laptop.write("notes/cloud-2.md", `${laptop.read("notes/cloud-2.md")}written offline\n`);
  laptop.write("notes/offline.md", `${front("Offline")}made offline\n`);
  await laptop.start();
  await here("notes/while-away.md", "Away");
  await here("notes/cloud-2.md", "Munich");
  await there("notes/cloud-2.md", "written offline");
  await there("notes/offline.md", "made offline");
  passed("both sides changed while the laptop was offline, one note on both, and nothing is lost");

  for (const [round, ms] of KILLED_AFTER_MS.entries()) {
    const burst = Array.from({ length: BURST }, (_, i) => `notes/burst-${round}-${i}.md`);
    for (const path of burst) laptop.write(path, `${front(path)}from ${path}\n`);
    const theirs = `notes/cloud-burst-${round}.md`;
    await cloud.change("create", { type: "Note", path: theirs, fields: { title: theirs } });
    await sleep(ms);
    await laptop.stop("SIGKILL");
    await laptop.start();
    await here(theirs, theirs);
    for (const path of burst) await there(path, `from ${path}`);
  }
  passed("a daemon killed midway finishes on its next start");

  const many = Array.from({ length: MANY }, (_, i) => `notes/many-${i}.md`);
  for (const path of many) laptop.write(path, `${front(path)}from ${path}\n`);
  await until("the pause", async () => (await laptop.run("doctor")).includes("Paused") || undefined);
  if (await cloud.at(many[0] ?? "")) throw new Error("a mass change went up without asking");
  await laptop.run("resume");
  for (const path of many) await there(path, `from ${path}`);
  passed("many changes at once wait for the person, and kipi resume sends them");

  const letter = "documents/letter.txt";
  await timed(
    "file, laptop to cloud",
    () => laptop.write(letter, "To the admissions office\n"),
    () =>
      until("the file in the record", async () =>
        (await me.files()).find((file) => file.name === "letter.txt"),
      ),
  );
  if (laptop.read(letter) === undefined) throw new Error("the original left the folder");
  passed("a file saved in the folder is uploaded, and the original stays");

  const transcript = await me.upload("transcript.txt", TRANSCRIPT);
  const passport = await me.upload("passport.txt", PASSPORT);
  await me.approved(`/api/files/${transcript}/kind`, { kind: "transcript" });
  await me.approved(`/api/files/${passport}/kind`, { kind: "passport" });
  const holding = (text: string) => laptop.paths().find((path) => laptop.read(path) === text);
  await me.approved(`/api/connections/${await me.laptopId()}/sensitive`, { on: true });
  await cloud.change("create", { type: "Note", path: "notes/marker.md", fields: { title: "Marker" } });
  await here("notes/marker.md", "Marker");
  if (holding(TRANSCRIPT)) throw new Error("a sensitive file came to a laptop that doesn't keep them");
  passed("sensitive access alone puts nothing sensitive on disk");

  // What `kipi sensitive on` saves once a person types yes, which this can't do for them.
  if (!(await laptop.run("sensitive", "on")).includes("yourself in a terminal"))
    throw new Error("a script turned sensitive notes on");
  saveConfig(laptop.config, { ...loadConfig(laptop.config), keepSensitive: true });
  await laptop.stop();
  await timed(
    "file, cloud to laptop",
    () => laptop.start(),
    () => until("the transcript on the laptop", () => holding(TRANSCRIPT)),
  );
  await until("a sensitive note on the laptop", () =>
    laptop.paths().find((path) => path.startsWith("facts/tests/")),
  );
  await cloud.change("create", { type: "Note", path: "notes/marker-2.md", fields: { title: "Marker 2" } });
  await here("notes/marker-2.md", "Marker 2");
  if (holding(PASSPORT)) throw new Error("a passport is on disk");
  passed("a laptop that keeps sensitive notes gets them and their files, and never a passport");

  await same(laptop, cloud, true);
  passed("both sides hold the same notes");

  await timed(
    "sensitive off",
    () => laptop.run("sensitive", "off"),
    () =>
      until("the sensitive copies to leave", () =>
        holding(TRANSCRIPT) || laptop.paths().some((path) => path.startsWith("facts/tests/"))
          ? undefined
          : true,
      ),
  );
  await cloud.change("create", { type: "Note", path: "notes/marker-3.md", fields: { title: "Marker 3" } });
  await here("notes/marker-3.md", "Marker 3");
  if (laptop.read(letter) === undefined) throw new Error("the person's own file left with them");
  await same(laptop, cloud, false);
  passed("kipi sensitive off takes the copies off the disk, and the running daemon carries on");
}

/** Compares every note: the same paths on both sides, and the same text in each. */
async function same(laptop: Laptop, cloud: Cloud, sensitive: boolean) {
  let last: { readonly missing: Array<string>; readonly extra: Array<string> } | undefined;
  const seen = await until("both sides to settle", async () => {
    const inRecord = (await cloud.paths()).toSorted();
    const onDisk = laptop
      .paths()
      .filter((path) => path.endsWith(".md"))
      .toSorted();
    const missing = inRecord.filter((path) => !onDisk.includes(path));
    const extra = onDisk.filter((path) => !inRecord.includes(path));
    last = { missing, extra };
    return extra.length === 0 && (sensitive ? missing.length === 0 : missing.length > 0) ? onDisk : undefined;
  }).catch((error: unknown) => {
    throw new Error(`${String(error)}: ${JSON.stringify(last)}`);
  });
  for (const path of seen) {
    const note = await cloud.at(path);
    const text = laptop.read(path) ?? "";
    if (!note || !text.includes(note.id) || !text.endsWith(note.body ?? ""))
      throw new Error(`${path} differs: ${JSON.stringify({ record: note, laptop: text })}`);
  }
  if (await cloud.paths().then((paths) => paths.some((path) => path.includes("(conflict"))))
    throw new Error("a conflict copy was made");
}

const rank = (sorted: ReadonlyArray<number>, share: number) =>
  Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);

async function serve(): Promise<() => Promise<void>> {
  const server = spawn(process.execPath, [join(ROOT, "apps/worker/standalone/standalone.ts")], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "inherit"],
  });
  await new Promise<void>((resolve, reject) => {
    server.stdout.on("data", (data) => {
      if (String(data).includes("Kipi (standalone) on")) resolve();
    });
    server.on("close", (code) => reject(new Error(`the standalone server stopped (${code})`)));
  });
  return async () => {
    const closed = new Promise((resolve) => void server.on("close", resolve));
    server.kill("SIGTERM");
    await closed;
  };
}

async function main() {
  const { values } = parseArgs({
    options: { stage: { type: "string" }, keep: { type: "boolean", default: false } },
  });
  const stop = values.stage ? undefined : await serve();
  const stage = values.stage ?? "standalone";
  const as = `sync-${Date.now().toString(36)}`;
  let laptop: Laptop | undefined;
  try {
    const { origin, token } = await signInLink(stage);
    await seed(origin, token, as);
    laptop = new Laptop(origin, await cliToken(origin, token, as));
    const agent = scriptedAgent(origin, token, as, { level: "write", sensitive: true, hold: "0" });
    await syncs(laptop, new Cloud(agent), await person(origin, token, as));
    console.log("\nHow long a change took to reach the other side (ms)");
    for (const [name, all] of Object.entries(took)) {
      const sorted = all.toSorted((a, b) => a - b);
      console.log(`  ${name}: median ${rank(sorted, 0.5)}, slowest ${rank(sorted, 1)} (${all.length})`);
    }
  } catch (error) {
    console.error(`FAIL  ${error instanceof Error ? error.message : String(error)}`);
    if (laptop) {
      console.error(`The daemon's log:\n${laptop.log()}\nkipi doctor:\n${await laptop.run("doctor")}`);
      console.error(`In the folder: ${laptop.paths().join(", ")}`);
    }
    process.exitCode = 1;
  } finally {
    await laptop?.stop();
    if (laptop && values.keep) console.log(`Kept ${laptop.home}`);
    else if (laptop) rmSync(laptop.home, { recursive: true, force: true });
    await stop?.();
  }
}

await main();
