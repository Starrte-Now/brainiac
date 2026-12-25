import { deepStrictEqual as same, equal, ok, throws } from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Readable } from "node:stream";
import { type } from "arktype";

import { callTool, chunkNote, mutate, PERSON, putChunks, search, serve } from "@kipi/base";
import { decodeClientMessage, patch } from "@kipi/core";
import type { NoteState } from "@kipi/core";

import { SyncClient } from "@kipi/sync";
import { doctor, lockVault, request, restore, watchRequests } from "../src/commands.ts";
import { Daemon } from "../src/daemon.ts";
import type { DaemonOptions } from "../src/daemon.ts";
import type { Step } from "../src/disk.ts";
import { embedInBackground } from "../src/embeddings.ts";
import { openIndex } from "../src/index-db.ts";
import { socketLink } from "../src/link.ts";
import { serveStdio } from "../src/mcp.ts";
import {
  download,
  LOCAL_MODEL,
  MODEL_FILES,
  ModelMissing,
  ModelUnsupported,
  openModel,
} from "../src/model.ts";
import type { Embedder, ModelFile } from "../src/model.ts";
import { inWorker } from "../src/offline-model.ts";
import { threadsFor } from "../src/runtime.ts";
import { localCopy, tokenKey } from "../src/offline.ts";
import { DISPLACED_MS, openState } from "../src/state.ts";
import { exchange } from "../src/swap.ts";
import { fileCases } from "./file-cases.ts";
import { restoreBeforeGrades, TestRecord } from "./record.ts";

export type CaseResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

const A = "01M6AAAAAAAAAAAAAAAAAAAAA1";
const B = "01M6AAAAAAAAAAAAAAAAAAAAA2";
const C = "01M6AAAAAAAAAAAAAAAAAAAAA3";

interface Vault {
  readonly root: string;
  readonly record: TestRecord;
  readonly daemon: Daemon;
  read(path: string): string | undefined;
  write(path: string, text: string): void;
  until(done: () => boolean | Promise<boolean>, what: string): Promise<void>;
}

/** How `ask` ranked a question only meaning can answer, and whether it found the note. */
const asked = async (copy: ReturnType<typeof localCopy>) => {
  const answer = await copy.call("ask", { mode: "context", question: "night sky" });
  ok(answer.ok, JSON.stringify(answer));
  const { mode, notes } = type({ mode: "string", notes: type({ path: "string" }).array() }).assert(
    answer.value,
  );
  return [mode, notes.some(({ path }) => path === "notes/a.md")];
};

export const folders: Array<string> = [];

/** A new empty folder under the OS temp folder, with symlinks resolved (macOS's /var is one). */
function folder(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  folders.push(path);
  return path;
}

async function vault(options: Partial<DaemonOptions> = {}, root?: string, extra = 0): Promise<Vault> {
  const record = new TestRecord();
  record.seed(A, "notes/a.md");
  record.seed(B, "notes/b.md");
  record.seed(C, "notes/c.md");
  for (let i = 0; i < extra; i++) record.seed(`01M6AAAAAAAAAAAAAAAAAAAAB${i}`, `notes/x${i}.md`);
  return open(record, root ?? folder("kipi-vault-"), options);
}

async function open(record: TestRecord, root: string, options: Partial<DaemonOptions> = {}): Promise<Vault> {
  const daemon = await Daemon.start({
    root,
    deviceId: "laptop",
    connect: record.connect,
    debounceMs: 20,
    sweepMs: 250, // a save the system drops would otherwise leave a case waiting for good
    ...options,
  });
  const read = (path: string) =>
    existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined;
  const v: Vault = {
    root,
    record,
    daemon,
    read,
    write: (path, text) => writeFileSync(join(root, path), text),
    async until(done, what) {
      for (let events = 0; !(await done()); events++) {
        if (events > 2_000) throw new Error(`never happened: ${what}`);
        await Promise.race([daemon.nextBatch(), record.nextEvent()]);
      }
    },
  };
  await v.until(() => synced(v, A) && synced(v, B), "the first sync");
  return v;
}

const synced = (v: Vault, id: string, path = `notes/${id === A ? "a" : id === B ? "b" : "c"}.md`) =>
  v.read(path) === v.record.note(id)?.raw && v.daemon.client.state.pending.length === 0;

const revisions = (v: Vault, id: string) =>
  v.record.sql
    .all<{ raw: string }>("SELECT raw FROM revisions WHERE noteId = ? ORDER BY rev", id)
    .map((r) => r.raw);

const setField = (raw: string, field: string, value: string) =>
  patch(raw, [{ op: "set", path: [field], value }]);

/** How editors save: in place, write-then-rename (most), and vim's rename-then-write. */
const SAVES: Record<string, (full: string, text: string) => void> = {
  "in place": (full, text) => writeFileSync(full, text),
  "atomic rename": (full, text) => {
    writeFileSync(`${full}.editor-tmp`, text);
    renameSync(`${full}.editor-tmp`, full);
  },
  "rename then write": (full, text) => {
    const had = existsSync(full);
    if (had) renameSync(full, `${full}~`);
    writeFileSync(full, text);
    if (had) rmSync(`${full}~`);
  },
};

const STEPS: ReadonlyArray<Step> = ["temp", "swapped", "read"];

const fed = (noteId: string, path: string): NoteState => ({
  noteId,
  seq: 1,
  deleted: false,
  rev: 1,
  path,
  raw: `---\nid: ${noteId}\n---\nhostile\n`,
  class: "normal",
});

function feed(v: Vault, ...items: Array<NoteState>): void {
  const cursor = v.daemon.client.state.cursor ?? 0;
  v.daemon.client.receive({ type: "changes", from: cursor, to: cursor + 1, items });
}

function sky(): Embedder & { hold(only?: RegExp): void; release(): void; readonly seen: Array<string> } {
  let held: { readonly gate: PromiseWithResolvers<void>; readonly only: RegExp | undefined } | undefined;
  const seen: Array<string> = [];
  return {
    seen,
    async embed(texts) {
      seen.push(...texts);
      if (held && texts.some((text) => held?.only?.test(text) ?? true)) await held.gate.promise;
      return texts.map((text) => (/astrophysics|night sky/i.test(text) ? [1, 0] : [0, 1]));
    },
    hold: (only) => void (held = { gate: Promise.withResolvers(), only }),
    release: () => held?.gate.resolve(),
  };
}

function vectorNotes(root: string): Array<string> {
  const { index } = openIndex(join(root, ".kipi", "index.db"));
  try {
    return index.vectorNotes().toSorted();
  } finally {
    index.close();
  }
}

const served = (body: Uint8Array | ReadableStream<Uint8Array>) => () => Promise.resolve(new Response(body));

async function searched(copy: ReturnType<typeof localCopy>, text: string) {
  const answer = await copy.call("search", { text });
  ok(answer.ok, JSON.stringify(answer));
  const { value } = answer;
  return {
    mode: value.mode,
    message: value.message,
    hits: value.hits.map((h) => ["path" in h ? h.path : h.note?.path, h.matched]),
  };
}

const cases: Record<string, () => Promise<void>> = {
  async "an editor still writing into the file it had open across the swap loses nothing"() {
    let armed = false;
    let fd: number | undefined;
    const local = { text: "" };
    const v = await vault({
      graceMs: 20,
      disk: {
        step: (at, path) => {
          if (!armed || path !== "notes/a.md") return;
          if (at === "temp") fd = openSync(join(v.root, path), "r+");
          if (at === "read" && fd !== undefined) {
            armed = false;
            ftruncateSync(fd, 0);
            writeSync(fd, local.text, 0);
            fsyncSync(fd);
            closeSync(fd);
          }
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    local.text = `${v.read("notes/a.md")}late line\n`;
    armed = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => (v.record.note(A)?.raw.includes("late line") ?? false) && synced(v, A),
      "the late write to reach the record",
    );
    ok(v.record.note(A)?.raw.includes("status: from the site"), "merged with the web edit");
    v.daemon.stop();
  },

  async "an edit to a checked value lands from the laptop once the person approves it on the site"() {
    const v = await vault();
    v.record.verify(A);
    await v.until(() => (v.read("notes/a.md")?.includes("verified") ?? false) && synced(v, A), "the check");
    v.write("notes/a.md", setField(v.read("notes/a.md")!, "title", "Checked, then changed"));
    await v.until(() => v.daemon.client.state.blocked.has(A), "the edit to wait for the passkey");
    const [plan] = v.record.waiting();
    ok(plan, "the site lists the laptop's plan");
    same(v.daemon.client.state.blocked.get(A)?.[0]?.needsApproval?.planHash, plan.planHash);
    equal(v.record.note(A)?.rev, 2);
    v.daemon.stop();
    v.record.approveWaiting();
    const again = await open(v.record, v.root);
    await again.until(
      () => v.record.note(A)?.raw.includes("Checked, then changed") === true && synced(again, A),
      "the approved edit to land",
    );
    equal(again.daemon.client.state.blocked.has(A), false);
    same(v.record.waiting(), []);
    // Landing the edit dropped the check it made stale, so the person checks the note again.
    equal(again.read("notes/a.md")?.includes("verified"), false);
    v.record.verify(A);
    await again.until(
      () => (again.read("notes/a.md")?.includes("verified") ?? false) && synced(again, A),
      "the second check",
    );
    again.write("notes/a.md", setField(again.read("notes/a.md")!, "title", "And again"));
    await again.until(() => again.daemon.client.state.blocked.has(A), "the second edit to wait");
    v.record.approveWaiting();
    await again.until(
      () => v.record.note(A)?.raw.includes("And again") === true && synced(again, A),
      "the second approved edit to land",
    );
    again.daemon.stop();
  },

  async "a kept-aside file named in state.db is only ever read from the daemon's own folder"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    const secret = join(outside, "secret.md");
    writeFileSync(secret, "not yours");
    v.daemon.state.displace("notes/a.md", v.read("notes/a.md")!, Date.now(), A, secret);
    v.daemon.stop();
    const again = await open(v.record, v.root);
    equal(readFileSync(secret, "utf8"), "not yours", "never deleted");
    ok(!v.record.note(A)?.raw.includes("not yours"), "never read into the record");
    again.daemon.stop();
  },

  async "paths planted in state.db never lead the daemon out of the vault"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    writeFileSync(join(outside, "secret.md"), "---\nid: 01M6AAAAAAAAAAAAAAAAAAAAA1\n---\nnot yours\n");
    v.daemon.state.setKnown({ path: `../${outside.split("/").at(-1)}/secret.md`, noteId: A, text: "x" });
    v.daemon.stop();
    const again = await open(v.record, v.root);
    rmSync(join(v.root, ".kipi", "displaced"), { recursive: true, force: true });
    symlinkSync(outside, join(v.root, ".kipi", "displaced"));
    const site = v.record.client();
    await again.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await again.until(
      () => again.read("notes/a.md")?.includes("status: from the site") ?? false,
      "the web edit",
    );
    same(readdirSync(outside), ["secret.md"], "nothing written through the symlink");
    equal(readFileSync(join(outside, "secret.md"), "utf8").includes("not yours"), true, "never touched");
    ok(!v.record.note(A)?.raw.includes("not yours"), "never read into the record");
    again.daemon.stop();
  },

  async "a kept file a crash left with no record is recovered by the note its name carries"() {
    const v = await vault();
    v.daemon.stop();
    mkdirSync(join(v.root, ".kipi", "displaced"), { recursive: true });
    const orphan = join(v.root, ".kipi", "displaced", `1-0000abcd-${A}`);
    writeFileSync(orphan, `${v.read("notes/a.md")}only in the kept file\n`);
    const again = await open(v.record, v.root);
    await again.until(
      () => v.record.note(A)?.raw.includes("only in the kept file") ?? false,
      "the recovered save",
    );
    equal(existsSync(orphan), false);
    again.daemon.stop();
  },

  async "a file the disk won't let the daemon touch is held, and the rest keeps syncing"() {
    const v = await vault();
    mkdirSync(join(v.root, "locked"));
    v.write("locked/new.md", "---\ntype: Note\ntitle: Locked\n---\nbody\n");
    chmodSync(join(v.root, "locked"), 0o555);
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "still syncing"));
    await v.until(() => v.record.note(B)?.raw.includes("status: still syncing") ?? false, "the other save");
    // As root (a container) the folder isn't read-only, and the file just syncs.
    await v.until(
      () => v.daemon.held.has("locked/new.md") || v.record.byPath("locked/new.md") !== undefined,
      "the locked file held or synced",
    );
    chmodSync(join(v.root, "locked"), 0o755);
    v.daemon.stop();
  },

  async "a site delete reaches the paused daemon's file on resume, and the site can bring it back"() {
    const model = sky();
    const v = await vault({ embedder: model });
    await v.daemon.embedded();
    same(vectorNotes(v.root), [A, B, C]);

    v.daemon.state.setPause({ reason: "a test pause", at: Date.now() });
    const site = v.record.client();
    await v.until(() => site.working(B) !== undefined, "the site to load");
    model.hold(/astrophysics/);
    site.edit(B, site.working(B)!.replace("start", "Studied astrophysics at Northvale."));
    await v.until(
      () => model.seen.some((text) => text.includes("astrophysics")),
      "the other note's re-embed",
    );
    site.delete(A);
    await v.until(() => v.daemon.client.state.remote.get(A) === undefined, "the delete to arrive");
    ok(v.read("notes/a.md") !== undefined, "paused: the file stays");
    same(vectorNotes(v.root), [B, C], "vectors leave even while another note is being embedded");

    await v.daemon.resume();
    await v.until(() => v.read("notes/a.md") === undefined, "the file to go");
    const tombstone = v.record.note(A);
    ok(tombstone && tombstone.deletedAt !== null);
    site.restore(A, tombstone.rev);
    await v.until(() => v.read("notes/a.md") === tombstone.raw, "the restored file to come back");
    model.release();
    await v.daemon.embedded();
    same(vectorNotes(v.root), [A, B, C], "the restored note has vectors again");
    v.daemon.stop();
  },

  async "a locked offline index cannot interrupt sync or lose a vector purge"() {
    const v = await vault({ embedder: sky() });
    await v.daemon.embedded();
    same(vectorNotes(v.root), [A, B, C]);
    v.daemon.state.setPause({ reason: "a test pause", at: Date.now() });

    const { index } = openIndex(join(v.root, ".kipi", "index.db"));
    try {
      index.sql.transaction(() => {
        index.sql.all("INSERT INTO meta (key, value) VALUES ('test-lock', 'held')");
        feed(v, { noteId: A, seq: 9, deleted: true });
        equal(v.daemon.client.state.remote.get(A), undefined, "the delete still reaches the synced copy");
        const changed = setField(v.read("notes/b.md")!, "status", "sync continued");
        feed(v, {
          noteId: B,
          seq: 10,
          deleted: false,
          rev: 2,
          path: "notes/b.md",
          raw: changed,
          class: "normal",
        });
        equal(v.daemon.client.state.remote.get(B)?.raw, changed, "later edits still sync");
      });
      feed(v, { noteId: A, seq: 11, deleted: true });
      same(index.vectorNotes().toSorted(), [B, C], "the purge succeeds once the index is writable");
    } finally {
      index.close();
      v.daemon.stop();
    }
  },

  async "a failed vector purge retries while model preparation is still pending"() {
    const { index } = openIndex(":memory:");
    const notes = new Set([A, B]);
    const gate = Promise.withResolvers<boolean>();
    let retry: (() => void) | undefined;
    const queue = embedInBackground({
      index: () => index,
      note: (id) =>
        notes.has(id)
          ? { class: "normal", path: `${id}.md`, raw: "---\ntype: Fact\n---\nfixture", rev: 1 }
          : undefined,
      embedder: { prepare: () => gate.promise, embed: async () => [] },
      model: LOCAL_MODEL,
      schedule(run) {
        retry = run;
        return () => {
          retry = undefined;
        };
      },
    });
    try {
      index.embed(A, LOCAL_MODEL, ["chunk"], new Map([["chunk", new Uint8Array([1])]]));
      queue.touch([B]);
      index.sql.all("PRAGMA query_only = ON");
      notes.delete(A);
      queue.touch([A]);
      same(index.vectorNotes(), [A], "the read-only index still has the withdrawn vector");
      index.sql.all("PRAGMA query_only = OFF");
      ok(retry, "a failed purge schedules a retry");
      retry();
      same(index.vectorNotes(), [], "the retry purges the vector while model preparation is pending");
    } finally {
      gate.resolve(false);
      queue.stop();
      index.close();
    }
  },

  async "a note file replaced by a symlink is never read or written through"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    writeFileSync(join(outside, "secret.md"), "not yours\n");
    rmSync(join(v.root, "notes/a.md"));
    symlinkSync(join(outside, "secret.md"), join(v.root, "notes/a.md"));
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.daemon.held.has("notes/a.md"), "the symlink to be held");
    equal(readFileSync(join(outside, "secret.md"), "utf8"), "not yours\n", "never written through");
    ok(!v.record.note(A)?.raw.includes("not yours"), "never read into the record");
    v.daemon.stop();
  },

  async "notes under a symlinked folder that leads out of the vault are not synced"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    writeFileSync(join(outside, "note.md"), "---\ntype: Note\ntitle: Outside\n---\nnot yours\n");
    symlinkSync(outside, join(v.root, "linked"));
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a batch"));
    await v.until(() => v.record.note(B)?.raw.includes("status: a batch") ?? false, "the batch");
    v.daemon.stop();
    const again = await open(v.record, v.root);
    equal(v.record.byPath("linked/note.md"), undefined, "never synced");
    again.daemon.stop();
  },

  async "an editor saving into its open file after the first check is still caught"() {
    let fd: number | undefined;
    let arm = false;
    const v = await vault({
      graceMs: 20,
      disk: {
        step: (at, path) => {
          if (arm && at === "temp" && path === "notes/a.md") {
            arm = false;
            fd = openSync(join(v.root, path), "r+");
          }
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    const late = `${v.read("notes/a.md")}much later\n`;
    arm = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => synced(v, A) && fd !== undefined, "the web edit");
    await v.daemon.nextBatch();
    ftruncateSync(fd!, 0);
    writeSync(fd!, late, 0);
    fsyncSync(fd!);
    closeSync(fd!);
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.record.note(A)?.raw.includes("much later") ?? false, "the late save");
    v.daemon.stop();
  },

  async "an editor saving into its open file while a web delete removes it brings the note back"() {
    let fd: number | undefined;
    const v = await vault({
      graceMs: 20,
      disk: {
        step: (at, path) => {
          if (fd !== undefined && at === "read" && path === "notes/a.md") {
            ftruncateSync(fd, 0);
            writeSync(fd, late, 0);
            fsyncSync(fd);
            closeSync(fd);
            fd = undefined;
          }
        },
      },
    });
    const late = `${v.read("notes/a.md")}written as it went\n`;
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    fd = openSync(join(v.root, "notes/a.md"), "r+");
    site.delete(A);
    await v.until(
      () =>
        v.record.note(A)?.deletedAt === null &&
        (v.record.note(A)?.raw.includes("written as it went") ?? false),
      "the late save to bring it back",
    );
    v.daemon.stop();
  },

  async "a save made while a sensitive note's file is removed is sent, and the file still goes"() {
    let armed = false;
    const v = await vault({
      disk: {
        step: (at, path) => {
          if (!armed || at !== "swapped" || path !== "notes/a.md") return;
          armed = false;
          writeFileSync(join(v.root, path), `${raw}saved as it went\n`);
        },
      },
    });
    const raw = v.read("notes/a.md")!;
    armed = true;
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
    await v.until(() => v.read("notes/a.md") === undefined, "the file to go");
    await v.until(() => v.record.note(A)?.raw.includes("saved as it went") ?? false, "the save to be sent");
    v.daemon.stop();
  },

  async "a note that becomes sensitive after a move leaves no history at its old path"() {
    const v = await vault();
    v.daemon.state.displace("notes/a.md", "from before the move", Date.now(), A);
    mkdirSync(join(v.root, "moved"));
    renameSync(join(v.root, "notes/a.md"), join(v.root, "moved/a.md"));
    await v.until(() => v.daemon.state.known("moved/a.md") !== undefined, "the move");
    const raw = v.read("moved/a.md")!;
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
    same(restore(v.root, "notes/a.md", Date.now()), [], "no history at the old path");
    v.daemon.stop();
  },

  async "a record note whose name another local note holds is held, not written"() {
    const v = await vault();
    feed(v, {
      noteId: "01M6AAAAAAAAAAAAAAAAAAAAA7",
      seq: 9,
      deleted: false,
      rev: 1,
      path: "notes/b.md",
      raw: "---\nid: 01M6AAAAAAAAAAAAAAAAAAAAA7\n---\nwants b\n",
      class: "normal",
    });
    ok(v.daemon.held.get("notes/b.md")?.includes("01M6AAAAAAAAAAAAAAAAAAAAA7"));
    ok(!v.read("notes/b.md")?.includes("wants b"), "B's file is untouched");
    v.daemon.stop();
  },

  async "a vault reached through a symlink is the same vault to the lock"() {
    const config = folder("kipi-config-");
    const root = folder("kipi-vault-");
    const alias = join(folder("kipi-alias-"), "vault");
    symlinkSync(root, alias);
    const unlock = lockVault(config, root);
    throws(() => lockVault(config, alias), /Another kipi daemon/);
    unlock();
  },

  async "a local delete racing a web write still reaches the record"() {
    let armed = false;
    const v = await vault({
      disk: {
        step: (at, path) => {
          if (!armed || at !== "temp" || path !== "notes/a.md") return;
          armed = false;
          rmSync(join(v.root, path));
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    armed = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => v.daemon.client.state.blocked.get(A)?.some((b) => b.change.kind === "delete") ?? false,
      "the delete to reach the record",
    );
    v.daemon.stop();
  },

  async "a symlink loop in the vault doesn't hide notes, and doctor still runs"() {
    const v = await vault();
    v.daemon.stop();
    mkdirSync(join(v.root, "inbox"));
    symlinkSync(v.root, join(v.root, "inbox", "loop"));
    v.write("notes/offline.md", "---\ntype: Note\ntitle: Offline\n---\nmade while stopped\n");
    const again = await open(v.record, v.root);
    await again.until(() => v.record.byPath("notes/offline.md") !== undefined, "the offline note");
    const config = folder("kipi-config-");
    ok((await doctor(config, v.root)).length > 0, "doctor reports");
    again.daemon.stop();
  },

  async "a note the record moves moves on disk too, and one the person moves moves in the record"() {
    const v = await vault();
    v.record.move(A, "filed/a.md");
    await v.until(() => v.read("filed/a.md") !== undefined && v.read("notes/a.md") === undefined, "the move");
    ok(v.read("filed/a.md")!.includes(`id: ${A}`), "the same note");
    equal(v.daemon.state.known("filed/a.md")?.noteId, A);
    equal(v.record.liveCount(), 3, "no new note");
    v.write("filed/a.md", v.read("filed/a.md")!.replace("start", "saved after the move"));
    await v.until(() => v.record.note(A)?.raw.includes("saved after the move") ?? false, "the save");
    equal(v.record.note(A)?.path, "filed/a.md");
    mkdirSync(join(v.root, "mine"));
    renameSync(join(v.root, "notes/b.md"), join(v.root, "mine/b.md"));
    await v.until(() => v.daemon.client.state.remote.get(B)?.path === "mine/b.md", "the local move");
    equal(v.record.note(B)?.path, "mine/b.md");
    v.record.move(B, "filed/b.md");
    await v.until(
      () => v.read("filed/b.md") !== undefined && v.read("mine/b.md") === undefined,
      "the record's move",
    );
    ok(v.read("filed/b.md")!.includes(`id: ${B}`), "the same note");
    v.daemon.stop();
  },

  async "a note renamed on disk keeps its id, history and every link to it"() {
    const D = "01M6AAAAAAAAAAAAAAAAAAAAA4";
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md", "see [A](a.md)\n");
    record.seed(C, "notes/c.md");
    record.seed(D, "other/d.md", "and [A](../notes/a.md)\n");
    const v = await open(record, folder("kipi-vault-"));
    const before = revisions(v, A);
    mkdirSync(join(v.root, "filed"));
    renameSync(join(v.root, "notes/a.md"), join(v.root, "filed/renamed.md"));
    await v.until(
      () =>
        (v.read("notes/b.md")?.includes("[A](../filed/renamed.md)") ?? false) &&
        (v.read("other/d.md")?.includes("[A](../filed/renamed.md)") ?? false),
      "every link rewritten on disk",
    );
    equal(v.record.note(A)?.path, "filed/renamed.md", "moved in the record");
    equal(v.record.byPath("filed/renamed.md")?.id, A, "the same id");
    equal(v.record.liveCount(), 4, "no new note");
    same(revisions(v, A).slice(0, before.length), before, "its history goes on");
    ok(v.record.note(B)!.raw.includes("[A](../filed/renamed.md)"), "the record's links too");
    ok(v.record.note(D)!.raw.includes("[A](../filed/renamed.md)"));
    equal(v.read("notes/a.md"), undefined);
    renameSync(join(v.root, "filed/renamed.md"), join(v.root, "filed/final.md"));
    v.write("filed/final.md", v.read("filed/final.md")!.replace("start", "edited as it moved"));
    v.write("notes/b.md", v.read("notes/b.md")!.replace("renamed.md", "final.md"));
    await v.until(
      () =>
        v.record.note(A)?.path === "filed/final.md" &&
        (v.record.note(A)?.raw.includes("edited as it moved") ?? false) &&
        v.daemon.client.state.pending.length === 0,
      "the second move",
    );
    ok(v.record.note(B)!.raw.includes("see [A](../filed/final.md)\n"), "one link, to the new name");
    equal(v.daemon.client.state.blocked.size, 0, "no conflict");
    equal(v.read("filed/final.md"), v.record.note(A)!.raw);
    v.daemon.stop();
  },

  async "a move the record refuses leaves the file where the person put it, still in sync"() {
    const record = new TestRecord();
    record.asConnection();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "private/c.md", "about [A](../notes/a.md)\n", "sensitive");
    const v = await open(record, folder("kipi-vault-"));
    renameSync(join(v.root, "notes/a.md"), join(v.root, "notes/z.md"));
    await v.until(
      () => v.daemon.client.state.blocked.get(A)?.some((b) => b.change.kind === "move") ?? false,
      "the refusal",
    );
    equal(v.record.note(A)?.path, "notes/a.md");
    ok(v.record.note(C)!.raw.includes("(../notes/a.md)"), "the hidden note is untouched");
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/z.md")?.includes("from the site") ?? false, "the edit on disk");
    equal(v.read("notes/a.md"), undefined);
    renameSync(join(v.root, "notes/z.md"), join(v.root, "notes/a.md"));
    await v.until(() => !v.daemon.client.state.blocked.has(A), "the refusal to clear");
    v.daemon.stop();
  },

  async "a save made just before the record moves the note reaches it, and leaves no second note"() {
    const v = await vault();
    v.write("notes/a.md", v.read("notes/a.md")!.replace("start", "saved as it moved"));
    v.record.move(A, "filed/a.md");
    await v.until(
      () =>
        (v.record.note(A)?.raw.includes("saved as it moved") ?? false) &&
        (v.read("filed/a.md")?.includes("saved as it moved") ?? false) &&
        v.read("notes/a.md") === undefined,
      "the save and the move",
    );
    equal(v.record.liveCount(), 3, "no second note");
    v.daemon.stop();
  },

  async "a save that matches what the record has still lets the record's move follow"() {
    const v = await vault();
    const text = v.read("notes/a.md")!;
    const edited = text.replace("start", "the same words");
    v.write("notes/a.md", edited);
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 3, path: "filed/a.md", raw: edited, class: "normal" });
    await v.until(() => v.read("filed/a.md") !== undefined && v.read("notes/a.md") === undefined, "the move");
    equal(v.read("filed/a.md"), edited);
    equal(v.record.liveCount(), 3, "no second note");
    v.daemon.stop();
  },

  async "renaming a note to another case keeps one note and its id"() {
    const v = await vault();
    const before = v.read("notes/a.md")!;
    renameSync(join(v.root, "notes/a.md"), join(v.root, "notes/A.md"));
    await v.until(() => v.daemon.state.known("notes/A.md") !== undefined, "the rename");
    ok(v.read("notes/A.md")!.includes(`id: ${A}`), "the same id");
    equal(v.read("notes/A.md"), before, "the file is untouched");
    equal(v.record.liveCount(), 3, "no new note");
    v.daemon.stop();
  },

  async "an editor that truncates then writes across the swap merges with the web edit"() {
    let fd: number | undefined;
    let armed = false;
    const local = { text: "" };
    const v = await vault({
      graceMs: 20,
      disk: {
        step: (at, path) => {
          if (!armed || path !== "notes/a.md") return;
          if (at === "temp") fd = openSync(join(v.root, path), "w");
          if (at === "read" && fd !== undefined) {
            armed = false;
            writeSync(fd, local.text, 0);
            fsyncSync(fd);
            closeSync(fd);
          }
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    local.text = `${v.read("notes/a.md")}line from the editor\n`;
    armed = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => (v.record.note(A)?.raw.includes("line from the editor") ?? false) && synced(v, A),
      "the editor's write",
    );
    ok(v.record.note(A)?.raw.includes("status: from the site"), "merged, not a conflict");
    v.daemon.stop();
  },

  async "temp files under a symlinked folder are never read or deleted"() {
    const v = await vault();
    v.daemon.stop();
    const outside = folder("kipi-outside-");
    writeFileSync(join(outside, ".~kipi-deadbeef-x.md"), "not yours");
    symlinkSync(outside, join(v.root, "linked"));
    const again = await open(v.record, v.root);
    equal(readFileSync(join(outside, ".~kipi-deadbeef-x.md"), "utf8"), "not yours", "untouched");
    again.daemon.stop();
  },

  async "a kept file with no record is recovered on a repair too"() {
    const v = await vault();
    v.daemon.stop();
    mkdirSync(join(v.root, ".kipi", "displaced"), { recursive: true });
    writeFileSync(
      join(v.root, ".kipi", "displaced", `1-0000abcd-${A}`),
      `${v.read("notes/a.md")}only in the kept file\n`,
    );
    const again = await open(v.record, v.root, { repair: true });
    await again.until(
      () => v.record.note(A)?.raw.includes("only in the kept file") ?? false,
      "the recovered save",
    );
    again.daemon.stop();
  },

  async "an editor writing into a sensitive note's open file as it goes is sent, and nothing stays"() {
    let fd: number | undefined;
    const v = await vault({
      graceMs: 20,
      disk: {
        step: (at, path) => {
          if (fd === undefined || at !== "read" || path !== "notes/a.md") return;
          writeSync(fd, late, 0);
          fsyncSync(fd);
          closeSync(fd);
          fd = undefined;
        },
      },
    });
    const raw = v.read("notes/a.md")!;
    const late = `${raw}written as it went\n`;
    fd = openSync(join(v.root, "notes/a.md"), "r+");
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.record.note(A)?.raw.includes("written as it went") ?? false, "the late save");
    await v.until(() => v.daemon.state.asides().length === 0, "the brief watch to end");
    equal(v.read("notes/a.md"), undefined, "the file is gone");
    same(restore(v.root, "notes/a.md", Date.now()), [], "nothing kept");
    v.daemon.stop();
  },

  async "an editor still writing into a file restore replaced is caught by the daemon"() {
    const v = await vault({ graceMs: 20 });
    const original = v.read("notes/a.md")!;
    v.daemon.state.displace("notes/a.md", setField(original, "status", "older"), Date.now(), A);
    const fd = openSync(join(v.root, "notes/a.md"), "r+");
    restore(v.root, "notes/a.md", Date.now(), 1);
    const late = `${original}written into the old file\n`;
    ftruncateSync(fd, 0);
    writeSync(fd, late, 0);
    fsyncSync(fd);
    closeSync(fd);
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => {
      const raw = v.record.note(A)?.raw ?? "";
      return raw.includes("written into the old file") && raw.includes("status: older");
    }, "the late save and the restore");
    v.daemon.stop();
  },

  async "a sensitive note's file an editor saves again is taken off the device again"() {
    const v = await vault();
    const raw = v.read("notes/a.md")!;
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
    equal(v.read("notes/a.md"), undefined);
    v.write("notes/a.md", raw);
    await v.until(() => v.read("notes/a.md") === undefined, "the file to go again");
    v.daemon.stop();
  },

  async "state.db must not be a symlink; a symlinked index.db is just rebuilt"() {
    const v = await vault();
    v.daemon.stop();
    const outside = folder("kipi-outside-");
    renameSync(join(v.root, ".kipi", "index.db"), join(outside, "index.db"));
    symlinkSync(join(outside, "index.db"), join(v.root, ".kipi", "index.db"));
    const again = await open(v.record, v.root);
    again.daemon.stop();
    ok(!lstatSync(join(v.root, ".kipi", "index.db")).isSymbolicLink(), "rebuilt in place");
    renameSync(join(v.root, ".kipi", "state.db"), join(outside, "state.db"));
    symlinkSync(join(outside, "state.db"), join(v.root, ".kipi", "state.db"));
    let refused = false;
    await Daemon.start({ root: v.root, deviceId: "laptop", connect: v.record.connect }).then(
      (d) => d.stop(),
      () => (refused = true),
    );
    ok(refused, "a symlinked state.db is refused");
  },

  async "a refused edit undone in the file clears the block, and web edits flow again"() {
    const v = await vault();
    const original = v.read("notes/a.md")!;
    v.write("notes/a.md", "---\nid: [\n---\nhalf saved\n");
    await v.until(() => v.daemon.client.state.blocked.has(A), "the refused save");
    v.write("notes/a.md", original);
    await v.until(() => !v.daemon.client.state.blocked.has(A), "the block to clear");
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/a.md")?.includes("status: from the site") ?? false, "the web edit");
    v.daemon.stop();
  },

  async "a sensitive note with no file here still loses its history"() {
    const v = await vault();
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "one"));
    await v.until(
      () => (v.read("notes/a.md")?.includes("status: one") ?? false) && synced(v, A),
      "the web edit",
    );
    const raw = v.record.note(A)!.raw;
    site.delete(A);
    await v.until(() => v.read("notes/a.md") === undefined, "the web delete");
    v.daemon.state.displace("notes/a.md", "an older version", Date.now(), A);
    feed(v, { noteId: A, seq: 99, deleted: false, rev: 9, path: "notes/a.md", raw, class: "sensitive" });
    same(restore(v.root, "notes/a.md", Date.now()), [], "none left");
    v.daemon.stop();
  },

  async "a late save in an earlier kept file is sent before a note is withheld"() {
    let fd: number | undefined;
    let arm = false;
    const v = await vault({
      disk: {
        step: (at, path) => {
          if (arm && at === "temp" && path === "notes/a.md") {
            arm = false;
            fd = openSync(join(v.root, path), "r+");
          }
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    const late = `${v.read("notes/a.md")}saved into the old file\n`;
    arm = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => synced(v, A) && fd !== undefined, "the web edit");
    ftruncateSync(fd!, 0);
    writeSync(fd!, late, 0);
    fsyncSync(fd!);
    closeSync(fd!);
    const raw = v.record.note(A)!.raw;
    feed(v, { noteId: A, seq: 99, deleted: false, rev: 9, path: "notes/a.md", raw, class: "sensitive" });
    await v.until(() => v.record.note(A)?.raw.includes("saved into the old file") ?? false, "the late save");
    v.daemon.stop();
  },

  async "a .kipi folder swapped for a symlink while running never leads kept files out"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    renameSync(join(v.root, ".kipi"), join(outside, "moved-meta"));
    symlinkSync(outside, join(v.root, ".kipi"));
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/a.md")?.includes("status: from the site") ?? false, "the web edit");
    equal(existsSync(join(outside, "displaced")), false, "nothing kept through the symlink");
    v.daemon.stop();
  },

  async "an empty save a sync write displaced is kept, and held once it stays empty"() {
    let clock = Date.now();
    let armed = false;
    const v = await vault({
      now: () => clock,
      disk: {
        step: (at, path) => {
          if (!armed || at !== "temp" || path !== "notes/a.md") return;
          armed = false;
          writeFileSync(join(v.root, path), "");
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    armed = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => (v.read("notes/a.md")?.includes("status: from the site") ?? false) && synced(v, A),
      "the web edit",
    );
    clock += 11 * 60_000;
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.daemon.held.has("notes/a.md"), "the empty save to be held");
    ok(
      v.daemon.state.displaced("notes/a.md", clock).some((d) => d.text === ""),
      "the empty version is kept",
    );
    v.daemon.stop();
  },

  async "moving a folder of notes is no mass change"() {
    const v = await vault({}, undefined, 4);
    renameSync(join(v.root, "notes"), join(v.root, "moved"));
    await v.until(() => v.daemon.state.known("moved/a.md") !== undefined, "the move");
    equal(v.daemon.paused(), undefined, "a move is one change to each note, not a delete and a create");
    await v.until(() => v.record.note(A)?.path === "moved/a.md", "the moves in the record");
    equal(v.record.liveCount(), 7);
    v.daemon.stop();
  },

  async "restore finds a note's versions from before a move"() {
    const v = await vault();
    v.daemon.state.displace("notes/a.md", "from before the move", Date.now(), A);
    mkdirSync(join(v.root, "moved"));
    renameSync(join(v.root, "notes/a.md"), join(v.root, "moved/a.md"));
    await v.until(() => v.daemon.state.known("moved/a.md") !== undefined, "the move");
    equal(restore(v.root, "moved/a.md", Date.now()).length, 1);
    v.daemon.stop();
  },

  async "an editor emptying its open file after the read keeps that empty version"() {
    let clock = Date.now();
    let fd: number | undefined;
    let arm = false;
    const v = await vault({
      now: () => clock,
      disk: {
        step: (at, path) => {
          if (!arm || path !== "notes/a.md") return;
          if (at === "temp") fd = openSync(join(v.root, path), "r+");
          if (at === "read" && fd !== undefined) {
            arm = false;
            ftruncateSync(fd, 0);
            fsyncSync(fd);
            closeSync(fd);
          }
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    arm = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => !arm && (v.read("notes/a.md")?.includes("status: from the site") ?? false),
      "the web edit",
    );
    clock += 11 * 60_000;
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.daemon.held.has("notes/a.md"), "the empty save to be held");
    ok(
      v.daemon.state.displaced("notes/a.md", clock).some((d) => d.text === ""),
      "restore has the empty version",
    );
    v.daemon.stop();
  },

  async "with nowhere to keep a displaced file, it stays beside the note and is recovered"() {
    let fd: number | undefined;
    let arm = false;
    const v = await vault({
      disk: {
        step: (at, path) => {
          if (!arm || path !== "notes/a.md") return;
          if (at === "temp") fd = openSync(join(v.root, path), "r+");
          if (at === "read" && fd !== undefined) {
            arm = false;
            ftruncateSync(fd, 0);
            writeSync(fd, late, 0);
            fsyncSync(fd);
            closeSync(fd);
          }
        },
      },
    });
    const late = `${v.read("notes/a.md")}written as it went\n`;
    rmSync(join(v.root, ".kipi", "displaced"), { recursive: true, force: true });
    writeFileSync(join(v.root, ".kipi", "displaced"), "not a folder");
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    arm = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => !arm && (v.read("notes/a.md")?.includes("status: from the site") ?? false),
      "the web edit",
    );
    v.daemon.stop();
    const again = await open(v.record, v.root);
    await again.until(() => v.record.note(A)?.raw.includes("written as it went") ?? false, "the save");
    again.daemon.stop();
  },

  async "a vault folder deleted while a batch waits pauses instead of crashing"() {
    const v = await vault();
    mkdirSync(join(v.root, "new folder"));
    rmSync(v.root, { recursive: true, force: true });
    await v.daemon.nextBatch();
    equal(v.record.liveCount(), 3, "nothing deleted in the record");
    ok(v.daemon.paused()?.includes("gone"));
    v.daemon.stop();
  },

  async "a vault folder deleted and made again pauses instead of syncing deletes"() {
    const v = await vault();
    rmSync(v.root, { recursive: true, force: true });
    mkdirSync(v.root);
    await v.daemon.nextBatch().catch(() => {});
    equal(v.record.liveCount(), 3, "nothing deleted in the record");
    ok(v.daemon.paused()?.includes("gone"));
    v.daemon.stop();
  },

  async "a displaced file left beside the note is no save on the next start"() {
    const v = await vault();
    rmSync(join(v.root, ".kipi", "displaced"), { recursive: true, force: true });
    writeFileSync(join(v.root, ".kipi", "displaced"), "not a folder");
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/a.md")?.includes("status: from the site") ?? false, "the web edit");
    v.daemon.stop();
    const again = await open(v.record, v.root);
    ok(v.record.note(A)?.raw.includes("status: from the site"), "the web edit is not undone");
    same(
      readdirSync(join(v.root, "notes")).filter((name) => name.startsWith(".~")),
      [],
      "the leftover is cleared",
    );
    again.daemon.stop();
  },

  async "a displaced file the daemon can't read stays for the next start"() {
    const v = await vault();
    chmodSync(join(v.root, "notes/a.md"), 0o000);
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    const written = () => {
      try {
        return v.read("notes/a.md")?.includes("status: from the site") ?? false;
      } catch {
        return false;
      }
    };
    await v.until(written, "the web edit");
    const left = readdirSync(join(v.root, "notes")).filter((name) => name.startsWith(".~"));
    // As root (a container) it can be read, and nothing is left; otherwise the displaced file stays.
    ok(left.length <= 1);
    for (const name of left) chmodSync(join(v.root, "notes", name), 0o644);
    v.daemon.stop();
  },

  async "an orphan whose text is already history undoes nothing"() {
    const v = await vault();
    const older = v.read("notes/a.md")!;
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/a.md")?.includes("status: from the site") ?? false, "the web edit");
    v.daemon.stop();
    mkdirSync(join(v.root, ".kipi", "displaced"), { recursive: true });
    for (const name of readdirSync(join(v.root, ".kipi", "displaced"))) {
      rmSync(join(v.root, ".kipi", "displaced", name));
    }
    writeFileSync(join(v.root, ".kipi", "displaced", `1-0000abcd-${A}`), older);
    const again = await open(v.record, v.root);
    ok(v.record.note(A)?.raw.includes("status: from the site"), "the web edit stays");
    again.daemon.stop();
  },

  async "an empty leftover is kept as a version and held"() {
    const v = await vault();
    v.daemon.stop();
    writeFileSync(join(v.root, "notes", ".~kipi-deadbeef-a.md"), "");
    const again = await open(v.record, v.root);
    ok(again.daemon.held.has("notes/a.md"), "held");
    ok(
      again.daemon.state.displaced("notes/a.md", Date.now(), A).some((d) => d.text === ""),
      "kept",
    );
    again.daemon.stop();
  },

  async "withholding a note clears files left beside it"() {
    const v = await vault();
    const raw = v.read("notes/a.md")!;
    writeFileSync(join(v.root, "notes", ".~kipi-deadbeef-a.md"), raw);
    feed(v, { noteId: A, seq: 99, deleted: false, rev: 9, path: "notes/a.md", raw, class: "sensitive" });
    same(
      readdirSync(join(v.root, "notes")).filter((name) => name.includes("a.md")),
      [],
      "nothing of it left",
    );
    v.daemon.stop();
  },

  async "repair refuses a .kipi folder swapped for a symlink"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    writeFileSync(join(outside, "index.db"), "outside");
    renameSync(join(v.root, ".kipi"), join(outside, "moved-meta"));
    symlinkSync(outside, join(v.root, ".kipi"));
    let refused = false;
    await v.daemon.repair().catch(() => (refused = true));
    ok(refused, "refused");
    equal(readFileSync(join(outside, "index.db"), "utf8"), "outside", "untouched");
    v.daemon.stop();
  },

  async "a state.db with a queue but no owner is another machine's"() {
    const v = await vault();
    const oldId = v.daemon.client.state.clientId;
    v.daemon.state.sql.all("DELETE FROM meta WHERE key = 'owner'");
    v.daemon.stop();
    const again = await open(v.record, v.root);
    ok(again.daemon.client.state.clientId !== oldId, "started over");
    again.daemon.stop();
  },

  async "a kept file that can't be read yet is kept until it can"() {
    let fd: number | undefined;
    let arm = false;
    const v = await vault({
      disk: {
        step: (at, path) => {
          if (arm && at === "temp" && path === "notes/a.md") {
            arm = false;
            fd = openSync(join(v.root, path), "r+");
          }
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    const late = `${v.read("notes/a.md")}late and locked\n`;
    arm = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => synced(v, A) && fd !== undefined, "the web edit");
    ftruncateSync(fd!, 0);
    writeSync(fd!, late, 0);
    closeSync(fd!);
    const [name] = readdirSync(join(v.root, ".kipi", "displaced"));
    chmodSync(join(v.root, ".kipi", "displaced", name!), 0o000);
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a batch"));
    await v.until(() => v.record.note(B)?.raw.includes("status: a batch") ?? false, "the batch");
    ok(existsSync(join(v.root, ".kipi", "displaced", name!)), "still kept");
    chmodSync(join(v.root, ".kipi", "displaced", name!), 0o644);
    v.write("notes/c.md", setField(v.read("notes/c.md")!, "status", "another batch"));
    await v.until(() => v.record.note(A)?.raw.includes("late and locked") ?? false, "the late save");
    v.daemon.stop();
  },

  async "a copied vault keeps a late save from its kept files as history, and sends none"() {
    const v = await vault();
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/a.md")?.includes("status: from the site") ?? false, "the web edit");
    const [name] = readdirSync(join(v.root, ".kipi", "displaced"));
    writeFileSync(join(v.root, ".kipi", "displaced", name!), "a late save on the other machine\n");
    v.daemon.stop();
    const copy = await open(v.record, v.root, { deviceId: "another laptop" });
    ok(
      copy.daemon.state.displaced("notes/a.md", Date.now(), A).some((d) => d.text.includes("other machine")),
    );
    ok(!v.record.note(A)?.raw.includes("other machine"), "never sent");
    copy.daemon.stop();
  },

  async "withholding judges files left beside a note while its history still says what they are"() {
    const v = await vault();
    rmSync(join(v.root, ".kipi", "displaced"), { recursive: true, force: true });
    writeFileSync(join(v.root, ".kipi", "displaced"), "not a folder");
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/a.md")?.includes("status: from the site") ?? false, "the web edit");
    const raw = v.record.note(A)!.raw;
    feed(v, { noteId: A, seq: 99, deleted: false, rev: 9, path: "notes/a.md", raw, class: "sensitive" });
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a batch"));
    await v.until(() => v.record.note(B)?.raw.includes("status: a batch") ?? false, "a batch");
    ok(v.record.note(A)?.raw.includes("status: from the site"), "the web edit is not undone");
    v.daemon.stop();
  },

  async "a save not yet synced when its note turns sensitive leaves no history"() {
    const v = await vault({ graceMs: 20 });
    const raw = v.read("notes/a.md")!;
    v.write("notes/a.md", `${raw}saved just before\n`);
    feed(v, { noteId: A, seq: 99, deleted: false, rev: 9, path: "notes/a.md", raw, class: "sensitive" });
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a batch"));
    await v.until(() => v.record.note(A)?.raw.includes("saved just before") ?? false, "the save");
    await v.until(() => v.daemon.state.asides().length === 0, "the brief watch to end");
    same(restore(v.root, "notes/a.md", Date.now()), [], "none of it kept");
    v.daemon.stop();
  },

  async "starting in repair mode ends a pause and does the repair"() {
    const v = await vault();
    v.daemon.state.setPause({ reason: "a test pause", at: Date.now() });
    v.daemon.stop();
    rmSync(join(v.root, "notes/b.md"));
    const again = await open(v.record, v.root, { repair: true });
    equal(again.daemon.paused(), undefined, "not paused");
    ok(again.read("notes/b.md") !== undefined, "the repair wrote the missing file");
    await again.until(() => again.daemon.state.known("notes/a.md") !== undefined, "the files known again");
    again.write("notes/a.md", setField(again.read("notes/a.md")!, "status", "after the repair"));
    await again.until(() => v.record.note(A)?.raw.includes("status: after the repair") ?? false, "the save");
    again.daemon.stop();
  },

  async "withholding keeps an unreadable kept file until its late save can be sent"() {
    let fd: number | undefined;
    let arm = false;
    const v = await vault({
      graceMs: 20,
      disk: {
        step: (at, path) => {
          if (arm && at === "temp" && path === "notes/a.md") {
            arm = false;
            fd = openSync(join(v.root, path), "r+");
          }
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    const late = `${v.read("notes/a.md")}late, then locked\n`;
    arm = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => synced(v, A) && fd !== undefined, "the web edit");
    ftruncateSync(fd!, 0);
    writeSync(fd!, late, 0);
    closeSync(fd!);
    const [name] = readdirSync(join(v.root, ".kipi", "displaced"));
    const kept = join(v.root, ".kipi", "displaced", name!);
    chmodSync(kept, 0o000);
    const raw = v.record.note(A)!.raw;
    feed(v, { noteId: A, seq: 99, deleted: false, rev: 9, path: "notes/a.md", raw, class: "sensitive" });
    // As root (a container) the file is readable, so the save is sent and the file goes at once.
    if (process.getuid?.() !== 0) ok(existsSync(kept), "not purged while unreadable");
    if (existsSync(kept)) chmodSync(kept, 0o644);
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a batch"));
    await v.until(() => v.record.note(A)?.raw.includes("late, then locked") ?? false, "the late save");
    v.daemon.stop();
  },

  async "a save left in a temp file by a crash is recovered on the next start"() {
    const v = await vault();
    v.daemon.stop();
    const leftover = join(v.root, "notes", ".~kipi-deadbeef-a.md");
    writeFileSync(leftover, `${v.read("notes/a.md")}saved before the crash\n`);
    const again = await open(v.record, v.root);
    await again.until(
      () => v.record.note(A)?.raw.includes("saved before the crash") ?? false,
      "the recovered save",
    );
    equal(existsSync(leftover), false, "the temp file is gone");
    again.daemon.stop();
  },

  async "a blocked note that becomes sensitive still leaves the device"() {
    const v = await vault();
    v.write("notes/a.md", "---\nid: [\n---\nhalf saved\n");
    await v.until(() => v.daemon.client.state.blocked.has(A), "the refused save");
    const raw = v.record.note(A)!.raw;
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
    equal(v.read("notes/a.md"), undefined, "the file is gone");
    equal(v.daemon.state.known("notes/a.md"), undefined);
    v.daemon.stop();
  },

  async "a new note the record refused is created once the file is fixed"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    const { id: connection } = record.asConnection();
    record.restrict(connection, { selection: { folders: ["notes"], types: [], notes: [] } });
    const v = await open(record, folder("kipi-vault-"));
    v.record.requireTitles();
    v.write("notes/new.md", "---\ntype: Note\n---\nno title yet\n");
    await v.until(() => /\nid: 01/.test(v.read("notes/new.md") ?? ""), "an id in the file");
    const id = /\nid: (\w+)/.exec(v.read("notes/new.md")!)![1]!;
    await v.until(() => v.daemon.client.state.blocked.has(id), "the refused create");
    v.daemon.stop();
    const again = await open(record, v.root);
    ok(again.read("notes/new.md")?.includes("no title yet"));
    again.write(
      "notes/new.md",
      again.read("notes/new.md")!.replace("type: Note", "type: Note\ntitle: Fixed"),
    );
    await again.until(() => record.note(id)?.raw.includes("title: Fixed") ?? false, "the create");
    again.daemon.stop();
  },

  async "remote changes that missed the disk are written on the next start"() {
    const v = await vault({ disk: { exchange: () => "unsupported" } });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "while it couldn't write"));
    await v.until(
      () => v.daemon.client.state.remote.get(A)?.raw.includes("status:") ?? false,
      "it to arrive",
    );
    ok(!v.read("notes/a.md")?.includes("status:"), "not written");
    v.daemon.stop();
    const again = await open(v.record, v.root);
    ok(again.read("notes/a.md")?.includes("status: while it couldn't write"));
    again.daemon.stop();
  },

  async "a file named in another Unicode form still gets web edits"() {
    const v = await vault();
    const nfd = "notes/re\u0301sume\u0301.md";
    v.write(nfd, "---\ntype: Note\ntitle: CV\n---\nfirst\n");
    await v.until(() => v.record.byPath("notes/r\u00e9sum\u00e9.md") !== undefined, "the create");
    const id = v.record.byPath("notes/r\u00e9sum\u00e9.md")!.id;
    const site = v.record.client();
    await v.until(() => site.working(id) !== undefined, "the site to load");
    site.edit(id, setField(site.working(id)!, "status", "from the site"));
    await v.until(() => v.read(nfd)?.includes("status: from the site") ?? false, "the web edit on disk");
    v.daemon.stop();
  },

  async "symlinks and folders named like notes are left alone, and the rest keeps syncing"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    writeFileSync(join(outside, "secret.md"), "---\ntitle: not yours\n---\nsecret\n");
    symlinkSync(join(outside, "secret.md"), join(v.root, "notes/link.md"));
    mkdirSync(join(v.root, "notes/folder.md"));
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "still syncing"));
    await v.until(() => v.record.note(B)?.raw.includes("status: still syncing") ?? false, "the save");
    await v.until(() => v.daemon.held.has("notes/link.md"), "the symlink to be held");
    equal(v.record.byPath("notes/link.md"), undefined, "the symlink's target never reached the record");
    v.daemon.stop();
  },

  async "an editor saving a new file without the id the daemon added keeps the note's id"() {
    const v = await vault();
    const first = "---\ntype: Note\ntitle: New\n---\nfirst\n";
    v.write("notes/new.md", first);
    await v.until(() => /\nid: 01/.test(v.read("notes/new.md") ?? ""), "an id in the file");
    const id = /\nid: (\w+)/.exec(v.read("notes/new.md")!)![1]!;
    await v.until(() => v.record.note(id) !== undefined, "the create");
    v.write("notes/new.md", `${first}second\n`);
    await v.until(() => v.record.note(id)?.raw.includes("second") ?? false, "the save");
    equal(v.daemon.client.state.blocked.has(id), false);
    await v.until(() => v.read("notes/new.md")?.includes(`id: ${id}`) ?? false, "the id back in the file");
    v.daemon.stop();
  },

  async "offline, the local copy answers search as the record does, keyword-only, on either device setting"() {
    const notes = [
      [
        A,
        "notes/a.md",
        "normal",
        "type: Project\ntitle: Transit app\n",
        "Thesis on transit apps for Dhaka buses.",
      ],
      [
        B,
        "notes/b.md",
        "normal",
        "type: Award\ntitle: Transit award\nproves: [c.md]\n",
        "বিশ্ববিদ্যালয়ে transit award.",
      ],
      [
        C,
        "notes/c.md",
        "sensitive",
        "type: TestScore\ntitle: IELTS\ntest: ielts-academic\noverall: 7.5\ndate: 2026-11-02\nsupersedes: a.md\n",
        "Writing held the transit score back.",
      ],
    ] as const;
    const questions = ["transit", "award", "held the score", "বিশ্ববিদ্যালয়ে", "Dhaka buses", "IELTS"];
    for (const keepSensitive of [false, true]) {
      const record = new TestRecord();
      for (const [id, path, cls, fields, body] of notes) {
        const raw = `---\nid: ${id}\n${fields}---\n${body}\n`;
        const made = mutate(record.sql, { op: "create", path, raw, class: cls }, { actor: "site", now: 1 });
        equal(made.status, "applied", JSON.stringify(made));
        const note = record.note(id);
        ok(note);
        putChunks(record.sql, id, note.rev, chunkNote(note));
      }
      const v = await open(record, folder("kipi-vault-"), { keepSensitive });
      if (keepSensitive)
        await v.until(() => v.read("notes/c.md") === record.note(C)?.raw, "the sensitive note");
      equal(v.read("notes/c.md") !== undefined, keepSensitive, "only a device that keeps them holds one");
      const { index } = openIndex(join(v.root, ".kipi", "index.db"));
      const reader = keepSensitive ? PERSON : { sensitive: false };
      for (const q of questions) {
        same(
          search(index.sql, PERSON, q),
          search(record.sql, reader, q),
          `${q}, keepSensitive: ${keepSensitive}`,
        );
      }
      const transit = search(index.sql, PERSON, "transit");
      same([transit.mode, transit.hits.length], ["keyword", keepSensitive ? 3 : 2]);
      same(
        search(index.sql, PERSON, "award").neighbors,
        keepSensitive ? [{ noteId: C, via: { noteId: B, field: "proves", direction: "out" } }] : [],
      );
      same(
        search(index.sql, PERSON, "Dhaka buses").neighbors.map((n) => n.noteId),
        keepSensitive ? [C] : [],
      );
      index.close();
      v.daemon.stop();
    }
  },

  async "offline, the stdio server answers reads from the local copy as the connection, and refuses writes"() {
    const devices = [
      { scope: false, keepSensitive: false },
      { scope: true, keepSensitive: true },
      { scope: true, keepSensitive: false },
    ];
    for (const { scope, keepSensitive } of devices) {
      const what = `scope: ${scope}, keepSensitive: ${keepSensitive}`;
      const record = new TestRecord();
      const notes = [
        [A, "notes/a.md", "normal", "type: Project\ntitle: Transit app\ndate: 2025-03-01\n"],
        [B, "notes/b.md", "normal", "type: Note\n"],
        [C, "notes/c.md", "sensitive", "type: Note\n"],
      ] as const;
      for (const [id, path, cls, fields] of notes) {
        const raw = `---\nid: ${id}\n${fields}---\nbody of ${id}\n`;
        const made = mutate(record.sql, { op: "create", path, raw, class: cls }, { actor: "site", now: 1 });
        equal(made.status, "applied", JSON.stringify(made));
      }
      const a = record.note(A)!;
      mutate(
        record.sql,
        { op: "put", noteId: A, baseRev: a.rev, raw: setField(a.raw, "status", "done") },
        { actor: "site", now: 2 },
      );
      record.requireTitles();
      for (const [id] of notes) {
        const note = record.note(id)!;
        putChunks(record.sql, id, note.rev, chunkNote(note));
      }
      const connection = record.asConnection(scope);
      const token = "brn_e0a1_offline";
      const v = await open(record, folder("kipi-vault-"), {
        keepSensitive,
        tokenKey: tokenKey(token),
      });
      if (keepSensitive && scope)
        await v.until(() => v.read("notes/c.md") === record.note(C)?.raw, "the sensitive note");
      v.daemon.stop();
      // A record at rest: this one runs no jobs, and only the record says a note is still being indexed.
      record.sql.all("DELETE FROM jobs");

      const now = Date.UTC(2026, 10, 15);
      const calls = [
        ["describe", {}],
        ["query", {}],
        ["query", { type: "Project", fields: ["title", "date", "status"] }],
        ["query", { type: "Question" }],
        ["get", { ids: [A, B, C] }],
        ["get", { paths: ["notes/c.md"], body: false }],
        ["search", { text: "transit" }],
        ["search", { text: "body" }],
        ["search", { text: "body", type: "Note", limit: 1 }],
      ] as const;
      const refused = [
        ["update", { id: A, rev: record.note(A)!.rev, set: { status: "offline edit" } }],
        ["create", { type: "Note", fields: { title: "Offline note" } }],
        ["undo", { run: "x" }],
        ["organize", { notes: [{ id: A, rev: 1, move: "notes/moved.md" }] }],
        ["request_info", { question: "Which school?" }],
        ["related", { id: A }],
        ["draft", { kind: "cv" }],
        ["get", { secrets: ["portal.tum"] }],
        ["photos", {}],
      ] as const;
      const requests = [
        {
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
          },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        ...[...calls, ...refused].map(([name, args], i) => ({
          jsonrpc: "2.0",
          id: i + 2,
          method: "tools/call",
          params: { name, arguments: args },
        })),
        {
          jsonrpc: "2.0",
          id: 900,
          method: "tools/call",
          params: { name: "ask", arguments: { mode: "context", question: "transit app" } },
        },
      ];
      const lines: Array<string> = [];
      const copy = localCopy({
        files: true,
        vault: v.root,
        deviceId: "laptop",
        token,
        keepSensitive,
        now: () => now,
      });
      await serveStdio({
        server: "http://127.0.0.1:1",
        token,
        input: Readable.from(requests.map((r) => `${JSON.stringify(r)}\n`)),
        write: (line) => lines.push(line),
        offline: (name, args) => copy.call(name, args),
      });
      copy.close();
      const Response = type({
        id: "number",
        result: {
          "serverInfo?": { name: "string" },
          "tools?": type({ name: "string", description: "string" }).array(),
          "content?": type({ text: "string" }).array(),
          "isError?": "boolean",
        },
      });
      const answers = new Map(
        lines.map((line) => {
          const message = Response.assert(JSON.parse(line));
          return [message.id, message] as const;
        }),
      );
      const answerText = (id: number) => {
        const text = answers.get(id)?.result.content?.[0]?.text;
        ok(text, "a tool result");
        return text;
      };
      equal(answers.get(0)?.result?.serverInfo?.name, "kipi", `initialize answers offline, ${what}`);
      const tools = answers.get(1)?.result?.tools ?? [];
      ok(
        tools.find(({ name }) => name === "ask")?.description.includes("alsoMentionedIn"),
        "as online says it",
      );
      const said = answerText(900);
      ok(said.includes("notes/a.md") && /this laptop's copy, last synced/.test(said), said);
      same(
        tools.map((t) => t.name),
        [
          "describe",
          "query",
          "get",
          "search",
          "related",
          "ask",
          "draft",
          "add",
          "create",
          "import",
          "update",
          "undo",
          "organize",
          "request_info",
          "inbox",
          "photos",
          "fill_form",
          "log",
          "report",
          "company",
        ],
      );
      const syncedAt = Number(
        new Date(type({ syncedAt: "string" }).assert(JSON.parse(answerText(2))).syncedAt),
      );
      ok(syncedAt > 0 && syncedAt <= Date.now(), "the time of the last sync");
      const ctx = { actor: `connection:${connection.id}`, connection, now, passages: true };
      const held = { ...ctx, connection: { ...connection, sensitive: scope && keepSensitive } };
      for (const [i, [name, args]] of calls.entries()) {
        const online = callTool(record.sql, name, args, name === "search" ? held : ctx);
        if (!online.ok || typeof online.value !== "object" || online.value === null)
          throw new Error(JSON.stringify(online));
        if ("type" in args && args.type === "Question")
          ok(JSON.stringify(online.value).includes(B), "not vacuous: B's missing title is a question");
        if (scope && !keepSensitive && name !== "search") continue;
        const expected = {
          ...online.value,
          offline: true,
          syncedAt: new Date(syncedAt).toISOString(),
          ...(name === "describe" && { openProposals: null }),
          ...(scope &&
            !keepSensitive && {
              cloudOnly:
                "Sensitive notes are cloud-only on this laptop, so they aren't in this answer. They are once the record is back online.",
            }),
        };
        same(JSON.parse(answerText(i + 2)), expected, `${name} ${JSON.stringify(args)}, ${what}`);
      }
      const got = type({
        missing: "string[]",
        notes: type({ id: "string", rev: "number" }).array(),
        "cloudOnly?": "string",
      }).assert(JSON.parse(answerText(6)));
      same(got.missing, scope && keepSensitive ? [] : [C], `the sensitive note offline, ${what}`);
      equal(got.notes.find((n: { id: string }) => n.id === A)?.rev, record.note(A)!.rev, "the record's rev");
      if (scope && !keepSensitive) ok(got.cloudOnly, "says sensitive notes are cloud-only here");
      const found = type({ mode: "string", hits: type({ id: "string" }).array() }).assert(
        JSON.parse(answerText(calls.length)),
      );
      same(
        [found.mode, found.hits.map((h: { id: string }) => h.id).toSorted()],
        ["keyword", scope && keepSensitive ? [A, B, C] : [A, B]],
        `search offline, ${what}`,
      );
      for (const [i, [name]] of refused.entries()) {
        const id = calls.length + 2 + i;
        const text = answerText(id);
        equal(answers.get(id)?.result.isError, true, `${name} refuses offline, ${what}`);
        ok(/can't be reached/.test(text), text);
        equal(/changed nothing/.test(text), !["related", "draft", "photos", "get"].includes(name), text);
      }
      equal(record.note(A)?.raw.includes("offline edit"), false);
      equal(record.liveCount(), 3, "no note made");
      equal(v.read("notes/a.md"), record.note(A)?.raw);
      const state = openState(join(v.root, ".kipi", "state.db"));
      same(
        JSON.parse(state.sql.all<{ saved: string }>("SELECT saved FROM sync_client")[0]!.saved).pending,
        [],
      );
      state.close();
    }
  },

  async "offline, ask answers from the copy, says how old it is, and never passes a match off as a live check"() {
    const record = new TestRecord();
    const seed = (id: string, path: string, fields: string, cls: "normal" | "sensitive" = "normal") => {
      const raw = `---\nid: ${id}\n${fields}---\nNotes on the ferry.\n`;
      const made = mutate(record.sql, { op: "create", path, raw, class: cls }, { actor: "site", now: 1 });
      equal(made.status, "applied", JSON.stringify(made));
    };
    seed(A, "notes/a.md", "type: Note\ntitle: Ferry rule\nleaves: 7:40pm\n");
    seed(B, "notes/b.md", "type: Note\ntitle: Warranty\n");
    seed(C, "notes/c.md", "type: Note\ntitle: Clinic visit\n", "sensitive");
    const [old, latest] = ["01M6AAAAAAAAAAAAAAAAAAAAE1", "01M6AAAAAAAAAAAAAAAAAAAAE2"];
    seed(old, "notes/old.md", "type: Note\ntitle: First fare\nfare: 7\n");
    seed(latest, "notes/latest.md", "type: Note\ntitle: Fare\nfare: 9\nsupersedes: old.md\n");
    record.asConnection(true);
    const token = "brn_e0a1_offline";
    const v = await open(record, folder("kipi-vault-"), { tokenKey: tokenKey(token) });
    v.daemon.stop();
    // Changed online since, which the copy can't know.
    const a = record.note(A)!;
    mutate(
      record.sql,
      { op: "put", noteId: A, baseRev: a.rev, raw: setField(a.raw, "leaves", "8:15pm") },
      { actor: "site", now: 2 },
    );
    const copy = localCopy({ files: true, vault: v.root, deviceId: "laptop", token, keepSensitive: false });
    const ask = async (args: object) => {
      const answer = await copy.call("ask", args);
      ok(answer.ok, JSON.stringify(answer));
      return JSON.stringify(answer.value);
    };
    const said = await ask({ mode: "context", question: "When does the ferry leave?" });
    ok(said.includes("7:40pm") && !said.includes("8:15pm"), "the copy's value");
    ok(/this laptop's copy, last synced \d{4}-/.test(said) && /"offline":true/.test(said), said);
    ok(!said.includes("isn't in the person's record"), "a copy never says the record lacks something");
    ok(!said.includes("Clinic visit") && said.includes("cloud-only"), "nor hides that it left something out");

    const claim = (value: string) => ({
      mode: "verify",
      text: `It leaves at ${value}.`,
      claims: [{ note: A, field: "leaves", value }],
    });
    const at = () =>
      record.sql.all("SELECT (SELECT max(seq) FROM changes) AS seq, (SELECT count(*) FROM audit) AS calls");
    const before = at();
    const matches = await ask(claim("7:40pm"));
    ok(/"status":"matchesCopy"/.test(matches) && /isn't a check of the record/.test(matches), matches);
    ok(/Say which values are unverified/.test(matches) && /check again online/.test(matches), matches);
    const fare = await ask({ mode: "verify", text: "", claims: [{ note: old, field: "fare", value: 7 }] });
    ok(/"status":"matchesCopy"/.test(fare) && /newer note in this copy replaces/.test(fare), fare);
    ok(/without rev/.test(fare) && !/send each claim's rev/.test(fare), "online, a rev would refuse it");
    const mixed = await ask({ mode: "verify", text: "", claims: [{ note: old, field: "fare", value: 9 }] });
    ok(/"copy":7/.test(mixed) && /newer note in this copy replaces/.test(mixed), mixed);
    // Each is right in the record, so none may be called wrong or missing, or be told to change.
    const hidden = {
      mode: "verify",
      text: "A visit.",
      claims: [{ note: C, field: "title", value: "Clinic visit" }],
    };
    for (const doubt of [claim("8:15pm"), hidden]) {
      const told = await ask(doubt);
      ok(/"status":"recheckOnline"/.test(told) && /Don't change the draft/.test(told), told);
      ok(!/Fix the draft|"mismatch"|"missing"|"record":/.test(told), told);
    }
    const none = await ask({ mode: "verify", text: "The ferry is cancelled.", claims: [] });
    ok(/Nothing was compared/.test(none) && /"status":"recheckOnline"/.test(none), none);
    const titled = (rev: number) => ({
      mode: "verify",
      text: "A rule.",
      claims: [{ note: A, rev, field: "title", value: "Ferry rule" }],
    });
    // Right in the record at rev 2, which the copy is still behind.
    const behind = await ask(titled(2));
    ok(
      /"status":"unconfirmed"/.test(behind) && /cite rev 2, and this laptop's copy has rev 1/.test(behind),
      behind,
    );
    ok(
      /search couldn't find it/.test(await ask({ mode: "context", question: "Which boat?" })),
      "a miss, not an absence",
    );
    same(at(), before, "and the record heard nothing");
    copy.close();

    const online = await open(record, v.root, { tokenKey: tokenKey(token) });
    await online.until(() => online.read("notes/a.md")?.includes("8:15pm") ?? false, "the newer value");
    online.daemon.stop();
    const fresh = localCopy({ files: true, vault: v.root, deviceId: "laptop", token, keepSensitive: false });
    const again = await fresh.call("ask", claim("8:15pm"));
    ok(/"status":"matchesCopy"/.test(JSON.stringify(again)), "once synced, the copy has it");
    fresh.close();
    // Online again, the revision the offline answer cited shows what moved, and checking it writes nothing.
    const connection = record.asConnection(true);
    const revs = () => record.sql.all("SELECT id, rev FROM notes ORDER BY id");
    const held = revs();
    const live = callTool(record.sql, "ask", titled(1), {
      actor: `connection:${connection.id}`,
      connection,
      now: 3,
    });
    ok(/you read rev 1, and it is at rev 2/.test(JSON.stringify(live)), JSON.stringify(live));
    same(revs(), held);
  },

  async "offline, sensitive notes leave every answer once the laptop stops keeping them, before the daemon takes them away"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", "secret ferry plans\n", "sensitive");
    record.asConnection(true);
    const token = "brn_e0a1_offline";
    const v = await open(record, folder("kipi-vault-"), { keepSensitive: true, tokenKey: tokenKey(token) });
    await v.until(() => v.read("notes/c.md") !== undefined, "the sensitive note");
    v.daemon.stop();
    let unreadable = false;
    const options = {
      vault: v.root,
      deviceId: "laptop",
      keepSensitive: true,
      files: true,
      get token() {
        if (unreadable) throw new Error("the disk failed");
        return token;
      },
    };
    const copy = localCopy(options);
    const all = async () => {
      const calls = [
        ["ask", { mode: "context", question: "ferry plans" }],
        ["search", { text: "ferry plans" }],
        ["get", { ids: [C], body: true }],
        ["query", {}],
      ] as const;
      const answers = await Promise.all(calls.map(([name, args]) => copy.call(name, args)));
      return answers.map((answer) => JSON.stringify(answer).includes("notes/c.md"));
    };
    same(await all(), [true, true, true, true], "while it keeps them");
    // Just turned on: the last sync kept none, so what is missing is said.
    const v2 = await open(record, v.root, { tokenKey: tokenKey(token) });
    v2.daemon.stop();
    const listed = JSON.stringify(await copy.call("query", {}));
    ok(!listed.includes("notes/c.md") && /Some sensitive notes may be missing/.test(listed), listed);
    const v3 = await open(record, v.root, { keepSensitive: true, tokenKey: tokenKey(token) });
    await v3.until(() => v3.read("notes/c.md") !== undefined, "the sensitive note again");
    v3.daemon.stop();
    same(await all(), [true, true, true, true], "and no longer once a sync brings them");
    ok(
      !/may be missing|cloud-only/.test(JSON.stringify(await copy.call("query", {}))),
      "with nothing left to say",
    );
    // Last synced by a version that left no mark of it.
    const state = openState(join(v.root, ".kipi", "state.db"));
    state.keepsNone();
    state.close();
    const upgraded = JSON.stringify(await copy.call("query", {}));
    ok(upgraded.includes("notes/c.md") && /Some sensitive notes may be missing/.test(upgraded), upgraded);
    options.keepSensitive = false;
    unreadable = true;
    equal((await copy.call("query", {})).ok, false, "a copy that can't be read answers nothing");
    unreadable = false;
    same(await all(), [false, false, false, false], "from the next call, in a server already running");

    // Killed as it starts with them off, once their notes are gone.
    options.keepSensitive = true;
    const unsure = async () => {
      const answer = await copy.call("query", {});
      return answer.ok ? /may be missing/.test(JSON.stringify(answer)) : undefined;
    };
    const v4 = await open(record, v.root, { keepSensitive: true, tokenKey: tokenKey(token) });
    await v4.until(async () => (await unsure()) === false, "a sync that keeps them");
    v4.daemon.stop();
    const opening = SyncClient.open.bind(SyncClient);
    SyncClient.open = async (client) => {
      await opening(client);
      throw new Error("killed");
    };
    await open(record, v.root, { tokenKey: tokenKey(token) }).then(
      () => ok(false, "it started"),
      () => {},
    );
    SyncClient.open = opening;
    same([await all(), await unsure()], [[false, false, false, false], true]);
    copy.close();
  },

  async "offline, a scope removed online leaves the copy and its answers at the next sync"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", "secret\n", "sensitive");
    const { id } = record.asConnection(true);
    const token = "brn_e0a1_offline";
    const options = { keepSensitive: true, tokenKey: tokenKey(token) };
    const root = folder("kipi-vault-");
    const before = await open(record, root, options);
    await before.until(() => before.read("notes/c.md") !== undefined, "the sensitive note");
    const text = before.read("notes/b.md")!;
    before.write("notes/old-b.md", text);
    before.daemon.state.setKnown({ path: "notes/old-b.md", noteId: B, text });
    const stranded = "01M6AAAAAAAAAAAAAAAAAAAAA4";
    const strandedText = text.replace(B, stranded);
    before.write("notes/stranded.md", strandedText);
    before.daemon.state.setKnown({ path: "notes/stranded.md", noteId: stranded, text: strandedText });
    before.daemon.state.displace("notes/b.md", "earlier occupant", Date.now(), A);
    before.daemon.state.displace("unmapped.md", "orphan history", Date.now());
    before.daemon.state.displace("", "kept aside", Date.now(), A);
    before.daemon.state.displace("deleted.md", "prior secret", Date.now(), "deleted");
    before.daemon.stop();
    const ask = async <N extends "get" | "describe">(name: N, args: unknown) => {
      const copy = localCopy({ files: true, vault: root, deviceId: "laptop", token, keepSensitive: true });
      const answer = await copy.call(name, args);
      copy.close();
      ok(answer.ok, JSON.stringify(answer));
      return answer.value;
    };
    same((await ask("get", { ids: [C] })).missing, [], "held, with the scope");
    record.restrict(id, { sensitive: false, selection: { notes: [A], types: [], folders: [] } });
    same((await ask("get", { ids: [B] })).missing, [], "disconnected copy still answers at last sync");
    const after = await open(record, root, options);
    await after.until(() => after.read("notes/c.md") === undefined, "the sensitive note to leave");
    equal(after.read("notes/b.md"), undefined);
    equal(after.read("notes/old-b.md"), undefined);
    equal(after.read("notes/stranded.md"), undefined);
    ok(after.daemon.client.withheld(stranded));
    ok(after.daemon.state.displaced("notes/a.md", Date.now(), A).some((v) => v.text === "earlier occupant"));
    same(after.daemon.state.displaced("deleted.md", Date.now()), []);
    same(after.daemon.state.displaced("unmapped.md", Date.now()), []);
    ok(after.daemon.state.displaced("notes/a.md", Date.now(), A).some((v) => v.text === "kept aside"));
    after.daemon.stop();
    const scoped = await ask("get", { ids: [A, B, C] });
    same(scoped.missing, [B, C]);
    ok("syncedAt" in scoped && scoped.syncedAt && "access" in scoped && scoped.access);
    const described = await ask("describe", {});
    ok("you" in described && "sensitive" in described.you);
    equal(described.you.sensitive, false, "the grants as the record last said");
  },

  async "a failed selected snapshot never authorizes the old remote rows for offline MCP"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    const { id } = record.asConnection();
    const token = "brn_e0a1_failed_snapshot";
    const root = folder("kipi-vault-");
    const options = { tokenKey: tokenKey(token) };
    const before = await open(record, root, options);
    await before.until(() => before.daemon.client.state.remote.has(B), "the broad snapshot");
    before.daemon.state.sql.all(
      "CREATE TRIGGER fail_snapshot BEFORE INSERT ON sync_remote BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    before.daemon.stop();
    record.restrict(id, { selection: { notes: [A], folders: [], types: [] } });
    const after = await open(record, root, options);
    await after.until(() => after.daemon.client.withheld(B), "withholding despite failed storage");
    after.daemon.stop();
    const copy = localCopy({ files: true, vault: root, deviceId: "laptop", token, keepSensitive: false });
    const answer = await copy.call("get", { ids: [B] });
    copy.close();
    ok(!answer.ok && answer.error.includes("hasn't synced"), JSON.stringify(answer));
  },

  async "a manifest changed online reaches the offline copy over the open socket, without reconnecting"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.asConnection();
    const token = "brn_e0a1_manifest";
    const v = await open(record, folder("kipi-vault-"), { tokenKey: tokenKey(token) });
    const sockets = record.connections;
    const note = async () => {
      const copy = localCopy({ files: true, vault: v.root, deviceId: "laptop", token, keepSensitive: false });
      const answer = await copy.call("describe", {});
      copy.close();
      ok(answer.ok, JSON.stringify(answer));
      return "types" in answer.value ? answer.value.types?.["Note"] : undefined;
    };
    equal(await note(), undefined, "no manifest yet");
    record.requireTitles();
    await v.until(async () => (await note()) !== undefined, "the new manifest in the copy");
    equal(record.connections, sockets, "the same socket");
    v.daemon.stop();
  },

  async "offline, the local copy answers only for the token it synced with"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.asConnection();
    let clock = Date.UTC(2026, 10, 15, 9);
    const v = await open(record, folder("kipi-vault-"), {
      tokenKey: tokenKey("brn_e0a1_daemon"),
      now: () => clock,
    });
    clock += 60 * 60_000;
    v.daemon.stop();
    const ask = async (token: string, deviceId = "laptop") => {
      const copy = localCopy({ files: true, vault: v.root, deviceId, token, keepSensitive: false });
      const answer = await copy.call("query", {});
      copy.close();
      return answer;
    };
    const mine = await ask("brn_e0a1_daemon");
    ok(mine.ok && typeof mine.value === "object" && mine.value !== null && "syncedAt" in mine.value);
    equal(mine.value.syncedAt, new Date(Date.UTC(2026, 10, 15, 9)).toISOString(), "as of the last sync");
    const other = await ask("brn_e0a1_narrower");
    ok(!other.ok && /hasn't synced as this connection/.test(other.error), JSON.stringify(other));
    const copied = await ask("brn_e0a1_daemon", "another-laptop");
    ok(!copied.ok && /another computer's/.test(copied.error), JSON.stringify(copied));
    const none = localCopy({
      files: true,
      vault: undefined,
      deviceId: "laptop",
      token: "brn_x",
      keepSensitive: false,
    });
    const answer = await none.call("describe", {});
    ok(!answer.ok && /no local copy/.test(answer.error), JSON.stringify(answer));
  },

  async "offline, a note edited offline is found by keyword before its re-embed and by meaning after"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md");
    record.asConnection();
    const token = "brn_e0a1_meaning";
    const model = sky();
    const options = { tokenKey: tokenKey(token), embedder: model };
    const first = await open(record, folder("kipi-vault-"), options);
    await first.daemon.embedded();
    first.daemon.stop();
    first.write(
      "notes/a.md",
      first.read("notes/a.md")!.replace("start", "Studied astrophysics at Northvale."),
    );
    model.hold(/^title: none/);
    const v = await open(record, first.root, options);
    await v.until(
      () => v.daemon.client.state.remote.get(A)?.raw.includes("astrophysics") ?? false,
      "the edit in the record's version",
    );
    const copy = localCopy({
      files: true,
      vault: v.root,
      deviceId: "laptop",
      token,
      keepSensitive: false,
      model: async () => model,
    });
    const before = await searched(copy, "astrophysics");
    same(
      [before.mode, before.hits],
      ["keyword", [["notes/a.md", "words"]]],
      "by its words before the re-embed",
    );
    ok(before.message?.startsWith("Keyword-only"), "and it says so");
    same((await searched(copy, "night sky")).hits, [], "nothing by meaning yet");
    model.release();
    await v.daemon.embedded();
    const after = await searched(copy, "night sky");
    same([after.mode, after.hits[0]], ["hybrid", ["notes/a.md", "meaning"]], "by meaning after");
    equal(after.message, undefined);
    copy.close();
    v.daemon.stop();
  },

  async "offline search without the model, never downloaded or turned off, is keyword-only and says so"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md", "Studied astrophysics at Northvale.\n");
    record.seed(B, "notes/b.md");
    record.asConnection();
    const token = "brn_e0a1_nomodel";
    const v = await open(record, folder("kipi-vault-"), { tokenKey: tokenKey(token), embedder: sky() });
    await v.daemon.embedded();
    v.daemon.stop();
    const keywordOnly = async (model: (() => Promise<Embedder>) | undefined, what: string) => {
      const copy = localCopy({
        files: true,
        vault: v.root,
        deviceId: "laptop",
        token,
        keepSensitive: false,
        ...(model && { model }),
      });
      for (const text of ["astrophysics", "night sky"]) {
        const found = await searched(copy, text);
        equal(found.mode, "keyword", `${text}, ${what}`);
        ok(found.message?.startsWith("Keyword-only"), `${text} says so, ${what}`);
      }
      same(
        (await searched(copy, "astrophysics")).hits,
        [["notes/a.md", "words"]],
        `words still find it, ${what}`,
      );
      copy.close();
    };
    await keywordOnly(
      () => Promise.reject(new ModelMissing("model_q4.onnx isn't downloaded")),
      "never downloaded",
    );
    await keywordOnly(undefined, "turned off for questions");
    const off = await open(record, v.root, { tokenKey: tokenKey(token) });
    off.daemon.stop();
    await keywordOnly(async () => sky(), "turned off");
  },

  async "a device that doesn't keep sensitive notes never embeds one, and forgets their vectors when it stops keeping them"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", "secret transit plans\n", "sensitive");
    record.asConnection(true);
    const root = folder("kipi-vault-");
    const keeps = await open(record, root, { keepSensitive: true, embedder: sky() });
    await keeps.until(() => keeps.read("notes/c.md") !== undefined, "the sensitive note");
    await keeps.daemon.embedded();
    same(vectorNotes(root), [A, B, C].toSorted(), "embedded where it is kept");
    keeps.daemon.stop();
    const model = sky();
    const v = await open(record, root, { embedder: model });
    await v.until(() => v.read("notes/c.md") === undefined, "the sensitive note to leave");
    await v.daemon.embedded();
    same(vectorNotes(root), [A, B].toSorted(), "its vectors left with it");
    ok(!model.seen.some((text) => text.includes("secret")), "and nothing of it reached the model");
    record.classify(A, "sensitive");
    await v.until(() => v.read("notes/a.md") === undefined, "the newly sensitive note to leave");
    await v.daemon.embedded();
    same(vectorNotes(root), [B]);
    v.daemon.stop();
  },

  async "offline, a note the caller can't see doesn't change whether its search ranks by meaning"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md", "Studied astrophysics at Northvale.\n");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", "secret transit plans\n", "sensitive");
    record.asConnection(true);
    const token = "brn_e0a1_scoped";
    const model = sky();
    model.hold(/secret/);
    const v = await open(record, folder("kipi-vault-"), {
      keepSensitive: true,
      tokenKey: tokenKey(token),
      embedder: model,
    });
    await v.until(() => v.read("notes/c.md") !== undefined, "the sensitive note");
    const copy = (background: boolean) =>
      localCopy({
        files: true,
        vault: v.root,
        deviceId: "laptop",
        token,
        keepSensitive: true,
        model: async () => model,
        ...(background && { background }),
      });
    const filer = copy(true);
    const person = copy(false);
    await v.until(
      async () => (await searched(filer, "night sky")).mode === "hybrid",
      "the normal notes' vectors",
    );
    same(
      (await searched(filer, "night sky")).hits[0],
      ["notes/a.md", "meaning"],
      "by meaning, its notes all ready",
    );
    const requests = model.seen.length;
    equal((await searched(person, "night sky")).mode, "keyword", "the sensitive note isn't embedded yet");
    same(
      await asked(person),
      ["keyword", false],
      "ask waits for every vector too, and says it is keyword-only",
    );
    equal(model.seen.length, requests, "the keyword fallback doesn't start question inference");
    model.release();
    await v.daemon.embedded();
    equal((await searched(person, "night sky")).mode, "hybrid");
    same(await asked(person), ["hybrid", true], "and answers by meaning once they are all here");
    const embedded = model.seen.length;
    const refused = await person.call("ask", { mode: "context", question: "night sky", text: "" });
    same([refused.ok, model.seen.length], [false, embedded], "a call that is refused never runs the model");
    filer.close();
    person.close();
    v.daemon.stop();
  },

  async "a hidden duplicate cannot supply vectors for an unembedded note"() {
    const record = new TestRecord();
    const body = "Studied astrophysics at Northvale.\n";
    record.seed(A, "notes/a.md", body);
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", body, "sensitive", "notes/a.md");
    record.asConnection(true);
    const token = "brn_e0a1_duplicate";
    const model = sky();
    const v = await open(record, folder("kipi-vault-"), {
      keepSensitive: true,
      tokenKey: tokenKey(token),
      embedder: model,
    });
    await v.until(() => v.read("notes/c.md") !== undefined, "the sensitive duplicate");
    await v.daemon.embedded();
    v.daemon.stop();
    const { index } = openIndex(join(v.root, ".kipi", "index.db"));
    same(index.embedded(A, LOCAL_MODEL), index.embedded(C, LOCAL_MODEL), "the searchable text is identical");
    index.dropVectors(A);
    index.close();
    const copy = localCopy({
      files: true,
      vault: v.root,
      deviceId: "laptop",
      token,
      keepSensitive: true,
      model: async () => model,
      background: true,
    });
    const found = await searched(copy, "night sky");
    same([found.mode, found.hits], ["keyword", []]);
    copy.close();
  },

  async "an open offline copy keeps answering after index.db is made anew, and takes the new vectors"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md", "Studied astrophysics at Northvale.\n");
    record.seed(B, "notes/b.md");
    record.asConnection();
    const token = "brn_e0a1_repair";
    const model = sky();
    const first = await open(record, folder("kipi-vault-"), {
      tokenKey: tokenKey(token),
      embedder: model,
    });
    await first.daemon.embedded();
    const copy = localCopy({
      files: true,
      vault: first.root,
      deviceId: "laptop",
      token,
      keepSensitive: false,
      model: async () => model,
    });
    equal((await searched(copy, "night sky")).mode, "hybrid");
    first.daemon.stop();
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(join(first.root, ".kipi", `index.db${suffix}`), { force: true });
    const index = join(first.root, ".kipi", "index.db");
    symlinkSync(join(first.root, ".kipi", "state.db"), index);
    const freshCopy = localCopy({
      files: true,
      vault: first.root,
      deviceId: "laptop",
      token,
      keepSensitive: false,
      model: async () => model,
    });
    const fallback = await searched(freshCopy, "astrophysics");
    same([fallback.mode, fallback.hits], ["keyword", [["notes/a.md", "words"]]]);
    freshCopy.close();
    const again = await open(record, first.root, { tokenKey: tokenKey(token), embedder: model });
    await again.daemon.embedded();
    same((await searched(copy, "night sky")).hits[0], ["notes/a.md", "meaning"]);
    copy.close();
    again.daemon.stop();
  },

  async "a model file that fails its hash, or a download cut short, is deleted and search stays keyword-only"() {
    const right = new TextEncoder().encode("the pinned weights");
    const file: ModelFile = {
      name: "weights.bin",
      url: "https://models.invalid/weights.bin",
      sha256: createHash("sha256").update(right).digest("hex"),
      size: right.length,
    };
    const dir = folder("kipi-model-");
    const left = () => readdirSync(dir).toSorted();
    const wrong = new TextEncoder().encode("other weights here");
    equal(wrong.length, right.length, "the same size, so only the hash tells");
    await download(dir, { files: [file], fetch: served(wrong) }).then(
      () => ok(false, "other bytes were taken"),
      (error: unknown) => ok(error instanceof Error && /not the pinned/.test(error.message), String(error)),
    );
    same(left(), [], "nothing kept of other bytes");
    await download(dir, { files: [file], fetch: served(new Uint8Array(right.length + 1)) }).then(
      () => ok(false, "more bytes than pinned were taken"),
      (error: unknown) =>
        ok(error instanceof Error && /exceeds the pinned size/.test(error.message), String(error)),
    );
    same(left(), [], "nothing kept of a download larger than the pin");
    const cut = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(right.subarray(0, 4));
        controller.error(new Error("connection reset"));
      },
    });
    await download(dir, { files: [file], fetch: served(cut) }).then(
      () => ok(false, "a cut download was taken"),
      (error: unknown) => ok(error instanceof Error && /connection reset/.test(error.message), String(error)),
    );
    same(left(), [], "nothing kept of a download cut short");
    await download(dir, { files: [file], fetch: served(right) });
    same(left(), ["weights.bin"]);
    writeFileSync(join(dir, "weights.bin"), wrong);
    const record = new TestRecord();
    record.seed(A, "notes/a.md", "Studied astrophysics at Northvale.\n");
    record.seed(B, "notes/b.md");
    record.asConnection();
    const token = "brn_e0a1_badmodel";
    const v = await open(record, folder("kipi-vault-"), { tokenKey: tokenKey(token), embedder: sky() });
    await v.daemon.embedded();
    const copy = localCopy({
      files: true,
      vault: v.root,
      deviceId: "laptop",
      token,
      keepSensitive: false,
      model: () => openModel(dir, new Uint8Array(), [file]),
    });
    const found = await searched(copy, "night sky");
    same([found.mode, found.hits], ["keyword", []]);
    ok(found.message?.startsWith("Keyword-only"), "and says so");
    same(left(), [], "the file that failed its hash is gone");
    copy.close();
    v.daemon.stop();

    const restored = {
      ...sky(),
      async prepare() {
        await download(dir, { files: [file], fetch: served(right) });
        return true;
      },
    };
    const restarted = await open(record, v.root, { tokenKey: tokenKey(token), embedder: restored });
    await restarted.daemon.embedded();
    same(left(), ["weights.bin"], "the daemon fetches missing weights even with no chunks waiting");
    same(restored.seen, [], "existing vectors are reused");
    restarted.daemon.stop();
  },

  async "the model's threads start from a compiled kipi, as they do from its source"() {
    const cli = join(import.meta.dirname, "..");
    const binary = join(folder("kipi-threads-"), process.platform === "win32" ? "threads.exe" : "threads");
    const flags = ["--compile", "--splitting", "--root", "src"];
    const build = ["build", ...flags, "test/threads.ts", "src/embed-thread.ts"];
    for (const command of [
      [process.execPath, "test/threads.ts"],
      [process.execPath, ...build, "--outfile", binary],
      [binary],
    ]) {
      const ran = Bun.spawnSync(command, { cwd: cli, stderr: "pipe" });
      equal(ran.exitCode, 0, `${command.join(" ")}: ${String(ran.stderr)}`);
      if (command.includes("build")) continue;
      const said = String(ran.stdout);
      ok(said.includes('"threads":2') && said.includes("Failed to load model"), said);
    }
  },

  async "a laptop whose model can't start threads answers on one, and from then on asks for one"() {
    const dir = folder("kipi-model-");
    for (const { name, size } of MODEL_FILES) {
      writeFileSync(join(dir, name), "");
      truncateSync(join(dir, name), size);
    }
    const failures = {
      "it dies": "throw new Error('no worker for a thread')",
      "it says it failed": "return postMessage({ id: data.id, error: 'initWasm() failed' })",
    };
    for (const [how, failure] of Object.entries(failures)) {
      const script = join(dir, `${how.replaceAll(" ", "-")}.ts`);
      writeFileSync(
        script,
        `onmessage = ({ data }) => { if (data.threads > 1) ${failure}; postMessage({ id: data.id, vectors: [[data.threads]] }); };`,
      );
      const model = inWorker(dir, { fetch: false, idleMs: 1_000, threads: 3, script });
      same(await Promise.all([model.embed(["a"]), model.embed(["b"])]), [[[1]], [[1]]], how);
      same(await model.embed(["c"]), [[1]], how);
    }
    const log = join(dir, "started");
    const late = join(dir, "late.ts");
    writeFileSync(
      late,
      `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(log)}, "started ");
      self.onmessage = ({ data }) => { postMessage({ id: data.id, vectors: [[data.threads]] }); if (data.threads > 1) setTimeout(() => { throw new Error("late"); }, 5); };`,
    );
    const leaky = inWorker(dir, { fetch: false, idleMs: 1_000, threads: 3, script: late });
    same(await leaky.embed(["a"]), [[3]]);
    for (let tries = 0; tries < 400 && leaky.threads > 1; tries++) await Bun.sleep(5);
    await Bun.sleep(60);
    equal(readFileSync(log, "utf8"), "started ", "one that fails with nothing to answer isn't replaced");
    same([await leaky.embed(["b"]), leaky.threads], [[[1]], 1]);

    const dead = join(dir, "dead.ts");
    writeFileSync(dead, "onmessage = () => { throw new Error('gone'); };");
    const never = inWorker(dir, { fetch: false, idleMs: 1_000, threads: 3, script: dead });
    await never.embed(["a"]).then(
      () => ok(false, "it answered"),
      (error: unknown) => ok(/worker stopped/.test(String(error)), String(error)),
    );
    same([1, 2, 4, 8, 20].map(threadsFor), [1, 1, 2, 3, 3], "never more than half the hardware threads");
  },

  async "doctor reports when the runtime cannot embed notes"() {
    const config = folder("kipi-config-");
    const v = await vault({
      embedder: { embed: () => Promise.reject(new ModelUnsupported("no SIMD")) },
    });
    await v.daemon.embedded();
    const row = (await doctor(config, v.root)).find((check) => check.text.includes("WebAssembly SIMD"));
    ok(row && !row.ok && row.text.includes("0 of 3 chunks embedded"), JSON.stringify(row));
    v.daemon.stop();
  },

  async "a note moved on disk stays searchable"() {
    const v = await vault();
    mkdirSync(join(v.root, "moved"));
    renameSync(join(v.root, "notes/a.md"), join(v.root, "moved/a.md"));
    await v.until(() => v.daemon.state.known("moved/a.md") !== undefined, "the move");
    equal(v.daemon.paused(), undefined, "a move is one note, not a mass change");
    const { index } = openIndex(join(v.root, ".kipi", "index.db"));
    equal(search(index.sql, PERSON, "start").hits.length, 3);
    index.close();
    equal(v.record.note(A)?.deletedAt, null, "not deleted in the record");
    v.daemon.stop();
  },

  async "the swap leaves each name with the other's file, and an editor's open file follows the displaced one"() {
    const dir = folder("kipi-swap-");
    const a = join(dir, "a");
    const b = join(dir, "b");
    const spare = join(dir, "spare");
    writeFileSync(a, "new");
    writeFileSync(b, "old");
    const editor = openSync(b, "r+");
    equal(exchange(a, b, spare), "done");
    same([readFileSync(a, "utf8"), readFileSync(b, "utf8")], ["old", "new"]);
    equal(existsSync(spare), false, "nothing left at the spare name");
    writeSync(editor, "OLD", 0);
    closeSync(editor);
    same([readFileSync(a, "utf8"), readFileSync(b, "utf8")], ["OLD", "new"]);
    rmSync(b);
    equal(exchange(a, b, spare), "missing");
    equal(readFileSync(a, "utf8"), "OLD", "a missing file moves nothing");
  },

  async "one daemon per vault, reachable even after its vault folder is deleted"() {
    const config = folder("kipi-config-");
    const root = folder("kipi-vault-");
    const unlock = lockVault(config, root);
    throws(() => lockVault(config, root), /Another kipi daemon/);
    rmSync(root, { recursive: true, force: true });
    const taken: Array<string> = [];
    const reached = Promise.withResolvers<void>();
    const stop = watchRequests(config, root, (what) => {
      taken.push(what);
      reached.resolve();
    });
    ok(request(config, root, "repair"), "the request reaches it");
    await reached.promise;
    same(taken, ["repair"]);
    stop();
    ok(request(config, root, "undo"));
    unlock();
    equal(request(config, root, "resume"), false, "no daemon once it stops");
    const next = lockVault(config, root);
    const stale: Array<string> = [];
    watchRequests(config, root, (what) => stale.push(what))();
    same(stale, []);
    next();
  },

  async "the daemon reaches the record over a real socket with its token, and reconnects"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    const sockets = new Set<Bun.ServerWebSocket<unknown>>();
    let token: string | null = null;
    const start = (port: number) =>
      Bun.serve({
        port,
        fetch(incoming, server) {
          token = incoming.headers.get("authorization");
          return server.upgrade(incoming) ? undefined : new Response("not a socket", { status: 400 });
        },
        websocket: {
          open: (socket) => void sockets.add(socket),
          close: (socket) => void sockets.delete(socket),
          message(socket, data) {
            const message = decodeClientMessage(String(data));
            if ("error" in message) return;
            const { replies, push } = serve(
              record.sql,
              message,
              { actor: "laptop", now: Date.now() },
              PERSON,
            );
            for (const reply of replies) socket.send(JSON.stringify(reply));
            if (push) for (const other of sockets) other.send(JSON.stringify(push(PERSON)));
          },
        },
      });
    let server = start(0);
    const port = server.port!;
    const root = folder("kipi-vault-");
    const daemon = await Daemon.start({
      root,
      deviceId: "laptop",
      connect: socketLink(`http://localhost:${port}`, "the token"),
      debounceMs: 20,
      sweepMs: 250,
    });
    const until = async (done: () => boolean, what: string) => {
      for (let events = 0; !done(); events++) {
        if (events > 2_000) throw new Error(`never happened: ${what}`);
        await Promise.race([
          daemon.nextBatch(),
          new Promise<void>((resolve) => {
            const stop = daemon.client.subscribe(() => {
              stop();
              resolve();
            });
          }),
        ]);
      }
    };
    const file = join(root, "notes/a.md");
    await until(
      () => existsSync(file) && readFileSync(file, "utf8") === record.note(A)?.raw,
      "the first sync",
    );
    equal(token, "Bearer the token");

    void server.stop(true);
    await until(() => daemon.client.state.cursor !== null && sockets.size === 0, "the drop");
    server = start(port);
    writeFileSync(file, setField(readFileSync(file, "utf8"), "status", "after the drop"));
    await until(
      () => record.note(A)?.raw.includes("status: after the drop") ?? false,
      "the save over the new socket",
    );
    daemon.stop();
    void server.stop(true);
  },

  async "the record's paths never leave the vault or reach hidden files"() {
    const v = await vault();
    const outside = folder("kipi-outside-");
    symlinkSync(outside, join(v.root, "linked"));
    const escape = `escape-${crypto.randomUUID()}.md`;
    feed(
      v,
      fed("01M6EVIL00000000000000000A", `../${escape}`),
      fed("01M6EVIL00000000000000000B", `linked/${escape}`),
      fed("01M6EVIL00000000000000000E", "notes/nul\u0000.md"),
      fed("01M6EVIL00000000000000000C", ".kipi/state.md"),
      fed("01M6EVIL00000000000000000D", "notes/fine.md"),
    );
    equal(existsSync(join(v.root, "..", escape)), false);
    equal(existsSync(join(outside, escape)), false);
    equal(existsSync(join(v.root, ".kipi", "state.md")), false);
    ok(v.read("notes/fine.md")?.includes("hostile"), "a plain path is still written");
    v.daemon.stop();
  },

  async "a note withheld from this connection leaves the device, history and all, even while paused"() {
    const record = new TestRecord({ sensitive: false });
    record.seed(A, "notes/a.md", "CANARY-7Q3X\n");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md");
    const v = await open(record, folder("kipi-vault-"), { graceMs: 20 });
    v.daemon.state.displace("notes/a.md", "an older CANARY-7Q3X", Date.now(), A);
    v.daemon.state.setPause({ reason: "a test pause", at: Date.now() });
    record.classify(A, "sensitive");
    await v.until(() => v.read("notes/a.md") === undefined, "the file to go");
    ok(v.daemon.client.withheld(A));
    const kept = v.daemon.state.displaced("notes/a.md", Date.now(), A).map((version) => version.text);
    ok(!kept.some((text) => text.includes("an older")), JSON.stringify(kept));
    ok(kept.length <= 1, JSON.stringify(kept));
    const { index } = openIndex(join(v.root, ".kipi", "index.db"));
    same(search(index.sql, PERSON, "CANARY-7Q3X").hits, [], "out of the local index");
    index.close();
    await v.daemon.resume();
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.daemon.state.asides().length === 0, "the brief watch to end");
    same(restore(v.root, "notes/a.md", Date.now()), [], "no versions left");
    same(v.daemon.state.displaced("notes/a.md", Date.now(), A), []);
    v.daemon.stop();
  },

  async "a grade note from before grades were sensitive leaves a device that doesn't keep sensitive notes"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    const raw = `---\nid: ${C}\ntype: Education\ntitle: BSc\ninstitution: Northvale University\ndegree: BSc\ncgpa: 3.82\n---\n`;
    record.stale(C, "facts/education/bsc.md", raw, "normal");
    const v = await open(record, folder("kipi-vault-"));
    await v.until(() => v.read("facts/education/bsc.md") === raw, "the old normal note on disk");
    record.migrateGrades();
    await v.until(() => v.read("facts/education/bsc.md") === undefined, "the grade note to leave");
    equal(record.note(C)?.class, "sensitive");
    ok(synced(v, A) && synced(v, B), "the rest stays");
    v.daemon.stop();
  },

  async "offline, a grade note synced before grades were sensitive is held back as sensitive"() {
    const each = [false, true].flatMap((scoped) =>
      [false, true].map((keepSensitive) => ({ scoped, keepSensitive })),
    );
    for (const { scoped, keepSensitive } of each) {
      const record = new TestRecord();
      record.seed(A, "notes/a.md");
      record.seed(B, "notes/b.md");
      const raw = `---\nid: ${C}\ntype: Education\ntitle: BSc\ninstitution: Northvale University\ndegree: BSc\ncgpa: 3.82\n---\n`;
      record.stale(C, "facts/education/bsc.md", raw, "normal");
      const question = "01M6AAAAAAAAAAAAAAAAAAAAA4";
      record.stale(
        question,
        "questions/bsc.md",
        `---\nid: ${question}\ntype: Question\ntitle: Which scale?\nabout: ../facts/education/bsc.md\nfield: scale\nwas: 4\nstatus: open\n---\n`,
        "normal",
      );
      record.asConnection(scoped);
      const token = "brn_e0a1_offline";
      const root = folder("kipi-vault-");
      const v = await open(record, root, { tokenKey: tokenKey(token), keepSensitive });
      await v.until(() => v.read("facts/education/bsc.md") === raw, "the old normal note on disk");
      v.daemon.stop();
      const path = join(root, ".kipi", "index.db");
      const { index } = openIndex(path);
      restoreBeforeGrades(index.sql);
      index.close();
      const again = openIndex(path).index;
      same(
        again.sql.all("SELECT count(*) AS n FROM revisions"),
        [{ n: 0 }],
        "no revisions in the laptop index",
      );
      again.close();
      const state = openState(join(root, ".kipi", "state.db"));
      state.keepsNone(); // a version that old left no mark
      state.close();
      const copy = localCopy({ files: true, vault: root, deviceId: "laptop", token, keepSensitive });
      const answer = await copy.call("get", { ids: [C, question] });
      copy.close();
      ok(answer.ok, JSON.stringify(answer));
      const said = /cloud-only|may be missing/.exec(JSON.stringify(answer))?.[0];
      equal(said, scoped ? (keepSensitive ? "may be missing" : "cloud-only") : undefined);
      record.migrateGrades();
      const classified = [A, B, C, question].filter((id) => record.note(id)?.class === "sensitive");
      same(classified, [C, question]);
      same(
        answer.value.missing,
        scoped && keepSensitive ? [] : classified,
        `scoped: ${scoped}, keepSensitive: ${keepSensitive}`,
      );
    }
  },

  async "a note that becomes sensitive leaves the device: file, index and displaced versions"() {
    const v = await vault({ graceMs: 20 });
    const raw = v.read("notes/a.md")!;
    v.daemon.state.displace("notes/a.md", "an older version", Date.now());
    mkdirSync(join(v.root, ".kipi", "displaced"), { recursive: true });
    writeFileSync(join(v.root, ".kipi", "displaced", `1-0000abcd-${A}`), "kept aside");
    v.daemon.state.displace("notes/a.md", "kept aside", Date.now(), A, `1-0000abcd-${A}`);
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
    equal(v.read("notes/a.md"), undefined, "the file is gone");
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.daemon.state.asides().length === 0, "the brief watch to end");
    same(restore(v.root, "notes/a.md", Date.now()), [], "no displaced versions left");
    equal(existsSync(join(v.root, ".kipi", "displaced", `1-0000abcd-${A}`)), false, "the kept file is gone");
    const { index } = openIndex(join(v.root, ".kipi", "index.db"));
    equal(search(index.sql, PERSON, "start").hits.length, 2, "only B and C are searchable");
    index.close();
    v.daemon.stop();
  },

  async "a web edit reaches the file, and the daemon's own write is not sent back"() {
    const v = await vault();
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => v.read("notes/a.md")?.includes("status: from the site") ?? false,
      "the file to change",
    );
    await v.until(() => synced(v, A), "the echo to settle");
    equal(revisions(v, A).length, 2);
    v.daemon.stop();
  },

  async "a save reaches the record"() {
    const v = await vault();
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "saved"));
    await v.until(() => v.record.note(B)?.raw.includes("status: saved") ?? false, "the save to land");
    await v.until(() => synced(v, B), "settled");
    v.daemon.stop();
  },

  async "a new file gets an id and is created; a file that doesn't parse waits until fixed"() {
    const v = await vault();
    v.write("notes/new.md", "---\ntype: Note\ntitle: New\n---\nhello\n");
    await v.until(() => /\nid: 01/.test(v.read("notes/new.md") ?? ""), "an id in the file");
    const id = /\nid: (\w+)/.exec(v.read("notes/new.md")!)![1]!;
    await v.until(() => v.record.note(id)?.path === "notes/new.md", "the note to be created");
    v.write("notes/broken.md", "---\ntitle: [\n---\n");
    await v.until(() => v.daemon.held.has("notes/broken.md"), "the broken file to be held");
    v.write("notes/broken.md", "---\ntype: Note\ntitle: Fixed\n---\n");
    await v.until(
      () => !v.daemon.held.has("notes/broken.md") && v.daemon.state.known("notes/broken.md") !== undefined,
      "the fix",
    );
    v.daemon.stop();
  },

  async "no swap call: an existing file is never replaced, and saves still sync"() {
    const v = await vault({ disk: { exchange: () => "unsupported" } });
    const before = v.read("notes/a.md");
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "remote"));
    await v.until(() => v.record.note(A)?.raw.includes("status: remote") ?? false, "the remote edit");
    await v.until(
      () => v.daemon.client.state.remote.get(A)?.raw.includes("status: remote") ?? false,
      "it to arrive",
    );
    equal(v.read("notes/a.md"), before, "the file stays as it was");
    v.write("notes/a.md", setField(before!, "title", "local"));
    await v.until(() => v.record.note(A)?.raw.includes("title: local") ?? false, "the local save");
    ok(v.record.note(A)?.raw.includes("status: remote"), "merged with the remote edit");
    v.daemon.stop();
  },

  async "versions a write displaced are kept for 7 days, and restore brings one back"() {
    let armed = false;
    const local = { text: "" };
    const v = await vault({
      disk: {
        step: (step, path) => {
          if (!armed || step !== "temp" || path !== "notes/a.md") return;
          armed = false;
          writeFileSync(join(v.root, path), local.text);
        },
      },
    });
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    local.text = `${v.read("notes/a.md")}kept line\n`;
    armed = true;
    site.edit(A, setField(site.working(A)!, "status", "remote"));
    await v.until(() => synced(v, A) && (v.read("notes/a.md")?.includes("kept line") ?? false), "the merge");
    const now = Date.now();
    const listed = restore(v.root, "notes/a.md", now);
    ok(listed.length >= 1, "a displaced version is listed");
    same(restore(v.root, "notes/a.md", now + DISPLACED_MS + 1), [], "gone after 7 days");
    const oldest = listed.length;
    restore(v.root, "notes/a.md", now, oldest);
    await v.until(() => synced(v, A), "the restored version to sync");
    v.daemon.stop();
  },

  async "deleting the vault folder pauses instead of syncing deletes, and repair brings it back"() {
    const v = await vault();
    rmSync(v.root, { recursive: true, force: true });
    await v.until(() => v.daemon.paused() !== undefined, "the pause");
    equal(v.record.liveCount(), 3, "nothing was deleted in the record");
    await v.daemon.repair();
    await v.until(() => synced(v, A) && synced(v, B) && synced(v, C), "the files to come back");
    equal(v.record.liveCount(), 3);
    v.daemon.stop();
  },

  async "a mass change pauses; resume --undo puts the record's versions back, resume syncs them"() {
    const v = await vault({}, undefined, 4);
    const gone = ["notes/a.md", "notes/b.md", "notes/c.md", "notes/x0.md", "notes/x1.md"];
    for (const path of gone) rmSync(join(v.root, path));
    v.write("notes/new.md", "---\ntype: Note\ntitle: New\n---\nmade in the same change\n");
    await v.until(() => v.daemon.paused() !== undefined, "the pause");
    equal(v.record.liveCount(), 7);
    await v.daemon.resume({ undo: true });
    await v.until(() => v.record.byPath("notes/new.md") !== undefined, "the new file to sync after the undo");
    await v.until(
      () => gone.every((path) => v.read(path) !== undefined) && synced(v, A),
      "the files to come back",
    );
    for (const path of gone) rmSync(join(v.root, path));
    await v.until(() => v.daemon.paused() !== undefined, "the second pause");
    await v.daemon.resume();
    await v.until(() => v.record.liveCount() === 3, "the deletes to sync");
    v.daemon.stop();
  },

  async "a corrupt index.db is rebuilt from the files"() {
    const v = await vault();
    v.daemon.stop();
    writeFileSync(join(v.root, ".kipi", "index.db"), "not a database");
    rmSync(join(v.root, ".kipi", "index.db-wal"), { force: true });
    rmSync(join(v.root, ".kipi", "index.db-shm"), { force: true });
    const again = await open(v.record, v.root);
    const { index } = openIndex(join(v.root, ".kipi", "index.db"));
    equal(search(index.sql, PERSON, "start").hits.length, 3);
    index.close();
    again.daemon.stop();
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(join(v.root, ".kipi", `index.db${suffix}`), { force: true });
    const third = await open(v.record, v.root);
    const rebuilt = openIndex(join(v.root, ".kipi", "index.db")).index;
    equal(search(rebuilt.sql, PERSON, "start").hits.length, 3);
    rebuilt.close();
    third.daemon.stop();
  },

  async "an index built with older chunking is rebuilt from the files"() {
    const v = await vault();
    v.daemon.stop();
    const path = join(v.root, ".kipi", "index.db");
    const edited = openIndex(path).index;
    edited.put({
      id: A,
      path: "notes/a.md",
      raw: setField(v.read("notes/a.md")!, "status", "changed"),
      class: "normal",
    });
    edited.close();
    const opened = openIndex(path);
    equal(opened.fresh, false, "an ordinary edit does not invalidate the chunk schema");
    const stale = opened.index;
    stale.sql.all("UPDATE meta SET value = 'chunks-0' WHERE key = 'chunks_version'");
    for (const id of stale.sql.all<{ id: string }>("SELECT id FROM notes").map((row) => row.id))
      putChunks(stale.sql, id, 0, []);
    equal(search(stale.sql, PERSON, "start").hits.length, 0);
    stale.close();
    const again = await open(v.record, v.root);
    const { index } = openIndex(join(v.root, ".kipi", "index.db"));
    equal(search(index.sql, PERSON, "start").hits.length, 3);
    index.close();
    again.daemon.stop();
  },

  async "a vault copied to another machine never replays the copied queue or kept files"() {
    const v = await vault();
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => (v.read("notes/a.md")?.includes("status: from the site") ?? false) && synced(v, A),
      "the web edit",
    );
    ok(readdirSync(join(v.root, ".kipi", "displaced")).length > 0, "a kept file is there");
    const oldId = v.daemon.client.state.clientId;
    v.daemon.stop();
    const copy = await open(v.record, v.root, { deviceId: "another laptop" });
    ok(copy.daemon.client.state.clientId !== oldId, "a new client id");
    equal(revisions(copy, A).length, 2, "nothing replayed");
    same(readdirSync(join(v.root, ".kipi", "displaced")), [], "the other machine's kept files are gone");
    copy.daemon.stop();
  },
};

for (const [name, save] of Object.entries(SAVES)) {
  for (const step of STEPS) {
    cases[`an editor saving ${name} at "${step}" loses nothing`] = async () => {
      let armed = false;
      const local = { text: "" };
      const v = await vault({
        disk: {
          step: (at, path) => {
            if (!armed || at !== step || path !== "notes/a.md") return;
            armed = false;
            save(join(v.root, path), local.text);
          },
        },
      });
      const site = v.record.client();
      await v.until(() => site.working(A) !== undefined, "the site to load");
      local.text = `${v.read("notes/a.md")}line from the editor\n`;
      armed = true;
      site.edit(A, setField(site.working(A)!, "status", "from the site"));
      await v.until(
        () => !armed && synced(v, A) && (v.record.note(A)?.raw.includes("line from the editor") ?? false),
        "the editor's save to reach the record",
      );
      ok(
        revisions(v, A).some((raw) => raw.includes("status: from the site")),
        "the web edit is kept",
      );
      if (step === "temp")
        ok(v.record.note(A)?.raw.includes("status: from the site"), "displaced, so merged");
      v.daemon.stop();
    };
  }
}

cases["a third save racing the second's way back onto disk is the one that syncs"] = async () => {
  let saves = 0;
  const v = await vault({
    disk: {
      step: (at, path) => {
        if (at !== "temp" || path !== "notes/new.md" || saves >= 2) return;
        saves++;
        writeFileSync(join(v.root, path), `---\ntype: Note\ntitle: New\n---\nsave ${saves + 1}\n`);
      },
    },
  });
  v.write("notes/new.md", "---\ntype: Note\ntitle: New\n---\nsave 1\n");
  await v.until(() => v.record.byPath("notes/new.md")?.raw.includes("save 3") ?? false, "the newest save");
  v.daemon.stop();
};

for (const [name, save] of Object.entries(SAVES)) {
  cases[`a save racing the id written into a new file (${name}) is kept`] = async () => {
    let armed = false;
    const v = await vault({
      disk: {
        step: (at, path) => {
          if (!armed || at !== "temp" || path !== "notes/new.md") return;
          armed = false;
          save(join(v.root, path), "---\ntype: Note\ntitle: New\n---\nsecond save\n");
        },
      },
    });
    armed = true;
    v.write("notes/new.md", "---\ntype: Note\ntitle: New\n---\nfirst save\n");
    await v.until(
      () => (v.record.byPath("notes/new.md")?.raw.includes("second save") ?? false) && !armed,
      "the second save to be created",
    );
    v.daemon.stop();
  };
  for (const step of ["swapped", "read"] as const) {
    cases[`an editor saving ${name} while a web delete removes the file at "${step}" brings the note back`] =
      async () => {
        let armed = false;
        const local = { text: "" };
        const v = await vault({
          disk: {
            step: (at, path) => {
              if (!armed || at !== step || path !== "notes/a.md") return;
              armed = false;
              save(join(v.root, path), local.text);
            },
          },
        });
        const site = v.record.client();
        await v.until(() => site.working(A) !== undefined, "the site to load");
        local.text = `${v.read("notes/a.md")}line from the editor\n`;
        armed = true;
        site.delete(A);
        await v.until(
          () =>
            !armed &&
            v.record.note(A)?.deletedAt === null &&
            (v.record.note(A)?.raw.includes("line from the editor") ?? false),
          "the save to bring the note back",
        );
        v.daemon.stop();
      };
  }
}

cases["a remote case-only rename lands on disk and later remote edits still apply"] = async () => {
  const v = await vault();
  const site = v.record.client();
  await v.until(() => site.working(A) !== undefined, "the site to load");
  site.move(A, "notes/A.md");
  await v.until(() => v.daemon.state.pathOf(A) === "notes/A.md", "case-only move to land on disk");
  site.edit(A, setField(site.working(A)!, "status", "after-case-rename"));
  await v.until(
    () => v.read("notes/A.md")?.includes("after-case-rename") ?? false,
    "later edit after case-only rename",
  );
  v.daemon.stop();
};

cases["a stop leaves no journal, so the next start puts nothing back"] = async () => {
  const v = await vault();
  await v.until(() => v.read("INDEX.md") !== undefined, "the folder's guide");
  v.daemon.stop();
  equal(v.read(".kipi/writing"), undefined);
};

cases["a journal something else wrote moves nothing but notes, and a broken one stops no start"] =
  async () => {
    const v = await vault();
    v.daemon.stop();
    mkdirSync(join(v.root, ".obsidian"));
    const script = "notes/.~kipi-deadbeef-x.js";
    for (const path of [script, ".obsidian/.~kipi-deadbeef-main.js", "outside.md"])
      v.write(path, "planted\n");
    const a = "notes/a.md";
    const lines = [
      { id: "0123456789abcdef" },
      { op: "remove", path: "notes/x.js", moved: script, aside: null },
      { op: "remove", path: ".obsidian/main.js", moved: ".obsidian/.~kipi-deadbeef-main.js", aside: null },
      { op: "rename", path: "../planted.md", to: "notes/a.md", spare: "../.~kipi-deadbeef-planted.md" },
      { op: "remove", path: "notes/planted.md", moved: "outside.md", aside: null },
      { op: "place", path: a, was: null, now: "0".repeat(64), made: a, staged: a, spare: a, aside: null },
    ];
    const linked = "notes/.~kipi-deadbeef-linked.md";
    symlinkSync(join(v.root, "outside.md"), join(v.root, linked));
    lines.push({ op: "remove", path: "notes/linked.md", moved: linked, aside: null });
    v.write(".kipi/writing", `${lines.map((line) => JSON.stringify(line)).join("\n")}\n{"op":"pla`);
    const again = await open(v.record, v.root);
    for (const path of [
      "notes/x.js",
      ".obsidian/main.js",
      "../planted.md",
      "notes/planted.md",
      "notes/linked.md",
    ])
      equal(again.read(path), undefined, path);
    equal(again.read("notes/a.md"), v.record.note(A)?.raw);
    again.daemon.stop();
    rmSync(join(v.root, ".kipi/writing"), { force: true });
    mkdirSync(join(v.root, ".kipi/writing/full"), { recursive: true });
    const third = await open(v.record, v.root);
    third.write("notes/after.md", "---\ntype: Note\ntitle: After\n---\n");
    await third.until(() => v.record.byPath("notes/after.md") !== undefined, "a new note all the same");
    third.daemon.stop();
  };

cases["hearing of a file's old name after a case-only rename doesn't rename it back"] = async () => {
  let heard: ((event: string, name: string) => void) | undefined;
  const v = await vault({
    watch: (_root, _options, changed) => {
      heard = changed;
      return { close() {}, on() {} };
    },
  });
  v.record.move(A, "notes/A.md");
  await v.until(() => v.daemon.state.pathOf(A) === "notes/A.md", "the rename");
  heard?.("rename", "notes/a.md");
  heard?.("rename", "notes/A.md");
  await v.daemon.nextBatch();
  same(v.daemon.client.state.pending, [], "nothing is sent");
  await Bun.sleep(300); // a look over the folder finds the old name gone too
  equal(v.record.note(A)?.path, "notes/A.md");
  v.daemon.stop();
};

cases["remote classify with keepSensitive updates index.db privacy family"] = async () => {
  const v = await vault({ keepSensitive: true });
  const raw = v.read("notes/a.md")!;
  feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
  const { index } = openIndex(join(v.root, ".kipi", "index.db"));
  try {
    equal(index.classOf(A), "sensitive");
    same(
      search(index.sql, { sensitive: false }, "start")
        .hits.map((h) => ("noteId" in h ? h.noteId : ""))
        .includes(A),
      false,
    );
    same(
      search(index.sql, { sensitive: true }, "start")
        .hits.map((h) => ("noteId" in h ? h.noteId : ""))
        .includes(A),
      true,
    );
  } finally {
    index.close();
  }
  v.daemon.stop();
};

const GUIDES = ["AGENTS.md", "CLAUDE.md", "INDEX.md", "CONTEXT.md"];

cases["the folder's guide for agents maps its notes, and never syncs"] = async () => {
  const v = await vault();
  await v.until(() => v.read("INDEX.md")?.includes(C) ?? false, "the map");
  const index = v.read("INDEX.md")!;
  for (const id of [A, B, C])
    ok(index.includes(`| notes/${id === A ? "a" : id === B ? "b" : "c"}.md | ${id}`));
  const agents = v.read("AGENTS.md")!;
  ok(agents.split("\n").length < 60, agents);
  ok(!agents.includes("notes/a.md"), "AGENTS.md routes and holds no note");
  equal(v.read("CLAUDE.md")?.trimEnd().split("\n").length, 1);
  ok(v.read("CLAUDE.md")?.startsWith("@AGENTS.md "));

  const site = v.record.client();
  await v.until(() => site.working(A) !== undefined, "the site to load");
  site.edit(A, setField(site.working(A)!, "title", "Renamed on the site"));
  await v.until(() => v.read("INDEX.md")?.includes("Renamed on the site") ?? false, "the map to follow");
  writeFileSync(join(v.root, "notes", "copied.md"), v.read("INDEX.md")!);
  await v.daemon.resume();
  await v.until(() => synced(v, A), "settled");
  equal(v.record.liveCount(), 3);
  same([...v.daemon.held.keys()], []);
  for (const name of GUIDES) equal(v.daemon.state.known(name), undefined);
  v.daemon.stop();

  const again = await open(v.record, v.root);
  equal(v.record.liveCount(), 3);
  again.daemon.stop();
};

cases["each folder with notes has its own guide, a person's own stays, and an emptied folder keeps none"] =
  async () => {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "applications/tum/c.md");
    record.seed("01M6AAAAAAAAAAAAAAAAAAAAD2", "facts/d.md");
    const root = folder("kipi-vault-");
    const v = await open(record, root);
    await v.until(() => v.read("applications/CONTEXT.md") !== undefined, "the folder's guide");
    ok(
      v.read("CONTEXT.md")?.includes("`applications/CONTEXT.md`"),
      "the top one says which folder a job is in",
    );
    ok(v.read("facts/CONTEXT.md")?.includes("## Inputs"));
    equal(v.read("letters/CONTEXT.md"), undefined, "no folder is made for a guide");
    ok(!existsSync(join(root, "letters")));

    writeFileSync(join(root, "facts", "CONTEXT.md"), "# How I keep my facts\n");
    await v.until(() => record.byPath("facts/CONTEXT.md") !== undefined, "the person's own to sync");
    const site = record.client();
    await v.until(() => site.working(C) !== undefined, "the site to load");
    site.delete(C);
    await v.until(
      () => v.read("applications/CONTEXT.md") === undefined,
      "the guide of an empty folder to go",
    );
    ok(v.read("facts/CONTEXT.md")?.endsWith("# How I keep my facts\n"));
    same(
      (await doctor(folder("kipi-config-"), root)).flatMap(({ text }) =>
        text.includes("your own") ? [text.split(" ")[0]] : [],
      ),
      ["facts/CONTEXT.md"],
    );
    v.daemon.stop();
  };

cases["a person's own file keeps its name from the guide, syncs as a note, and doctor says so"] =
  async () => {
    const root = folder("kipi-vault-");
    const mine = "# How I keep this folder\n";
    writeFileSync(join(root, "agents.md"), mine);
    const v = await vault({}, root);
    await v.until(() => v.record.byPath("agents.md") !== undefined, "the person's file to sync");
    await v.until(() => v.read("INDEX.md")?.includes(C) ?? false, "the map");
    ok(v.read("agents.md")?.endsWith(mine));
    same(
      readdirSync(root)
        .filter((name) => name.endsWith(".md"))
        .toSorted(),
      ["CONTEXT.md", "INDEX.md", "agents.md"],
      "no pointer to a file Kipi didn't write",
    );
    const said = (await doctor(folder("kipi-config-"), root)).filter((check) =>
      check.text.includes("your own"),
    );
    same(
      said.map(({ ok: fine, text }) => [fine, text.split(" ")[0]]),
      [[true, "agents.md"]],
    );

    writeFileSync(join(root, "INDEX.md"), v.read("INDEX.md")!.split("\n").slice(2).join("\n"));
    await v.until(() => v.record.byPath("INDEX.md") !== undefined, "the map the person took over to sync");
    ok(v.record.byPath("INDEX.md")?.raw.includes("# Notes in this folder"));
    v.daemon.stop();
  };

cases["a note the record has at a guide's name takes the file"] = async () => {
  const v = await vault();
  await v.until(() => v.read("INDEX.md")?.includes(C) ?? false, "the map");
  const site = v.record.client();
  await v.until(() => site.working(A) !== undefined, "the site to load");
  const id = "01M6AAAAAAAAAAAAAAAAAAAAD1";
  site.create(id, "INDEX.md", `---\nid: ${id}\ntype: Note\ntitle: Mine\n---\nmy own index\n`, "normal");
  await v.until(() => v.read("INDEX.md")?.includes("my own index") ?? false, "the note on disk");
  await v.daemon.resume();
  v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "later"));
  await v.until(() => v.record.note(B)?.raw.includes("status: later") ?? false, "a later batch");
  v.daemon.stop();
  ok(v.read("INDEX.md")?.includes("my own index"));
  equal(v.daemon.held.size, 0);
};

cases["the guide names a sensitive note only on a device that keeps them, even while paused"] = async () => {
  const record = new TestRecord();
  record.seed(A, "notes/a.md", "start\n", "normal", "CANARY-7Q3X");
  record.seed(B, "notes/b.md");
  const raw = `---\nid: ${C}\ntype: Education\ntitle: BSc\ninstitution: Northvale\ndegree: BSc\ncgpa: 3.82\n---\n`;
  record.stale(C, "facts/education/bsc.md", raw, "normal");
  const v = await open(record, folder("kipi-vault-"));
  await v.until(
    () => v.read("facts/education/bsc.md") === raw,
    "the grade note from before grades were sensitive",
  );
  await v.until(() => v.read("INDEX.md")?.includes("CANARY-7Q3X") ?? false, "the map");
  const told = () => GUIDES.map((name) => v.read(name)).join("\n");
  ok(!told().includes("Northvale") && !told().includes(C), "grades are held back before the record says so");
  v.daemon.state.setPause({ reason: "a test pause", at: Date.now() });
  record.classify(A, "sensitive");
  await v.until(() => !told().includes("CANARY-7Q3X"), "the note to leave the map");
  ok(!told().includes(A));
  v.daemon.state.setPause(undefined);
  v.daemon.stop();

  const keeps = await Daemon.start({
    root: v.root,
    deviceId: "laptop",
    connect: record.connect,
    debounceMs: 20,
    keepSensitive: true,
  });
  const kept: Vault = { ...v, daemon: keeps };
  for (let i = 0; i < 2_000 && !told().includes("CANARY-7Q3X"); i++)
    await Promise.race([keeps.nextBatch(), record.nextEvent()]);
  ok(told().includes("CANARY-7Q3X"), "a device that keeps sensitive notes maps them");
  ok(kept.read("INDEX.md")?.includes(C));
  keeps.stop();

  const stopped = await Daemon.start({
    root: v.root,
    deviceId: "laptop",
    connect: () => ({ send: () => {}, close: () => {} }),
    debounceMs: 20,
  });
  stopped.stop();
  ok(!told().includes("CANARY-7Q3X") && !told().includes(C), "and forgets them once it stops keeping them");
};

cases["a save, a delete and a new file the system never reports sync all the same"] = async () => {
  const deaf = { close() {}, on() {} };
  const v = await vault({ watch: () => deaf });
  v.write("notes/a.md", `${v.read("notes/a.md")}saved unheard\n`);
  rmSync(join(v.root, "notes/b.md"));
  v.write("notes/new.md", "---\ntype: Note\ntitle: New\n---\n");
  const ahead = new Date(Date.now() + 60 * 60_000); // from a machine whose clock runs ahead
  utimesSync(join(v.root, "notes/new.md"), ahead, ahead);
  await v.until(
    () =>
      (v.record.note(A)?.raw.includes("saved unheard") ?? false) &&
      v.record.note(B)?.deletedAt !== null &&
      v.record.sql.all("SELECT 1 FROM notes WHERE path = 'notes/new.md'").length > 0,
    "all three in the record",
  );
  equal(v.daemon.late, 3, "each counted once");
  const slow = "---\ntype: Note\ntitle: Slow\n---\n";
  for (let written = 0; written < 6; written++) {
    v.write("notes/slow.md", `${slow}${"more\n".repeat(written)}`);
    await Bun.sleep(100);
    equal(v.read("notes/slow.md")?.includes("id: "), false, "a file still being written is left alone");
  }
  await v.until(
    () => v.record.byPath("notes/slow.md")?.raw.endsWith("more\n".repeat(5)) ?? false,
    "it whole",
  );
  equal(v.daemon.late, 4);
  await Bun.sleep(600);
  equal(v.daemon.late, 4, "and none again while nothing changes");
  v.daemon.stop();
};

cases["notes the daemon wrote just before it was killed don't count toward a mass change"] = async () => {
  const v = await vault({}, undefined, 9);
  const written = "01M6AAAAAAAAAAAAAAAAAAAAD1";
  // The file is in place, and the write that says so never lands, as when the daemon is killed between the two.
  v.daemon.state.setKnown = () => {
    throw new Error("killed");
  };
  const site = v.record.client();
  await v.until(() => site.working(A) !== undefined, "the site to load");
  site.edit(A, setField(site.working(A)!, "status", "from the site"));
  site.create(written, "notes/written.md", `---\nid: ${written}\ntype: Note\ntitle: New\n---\n`, "normal");
  await v.until(
    () =>
      v.read("notes/written.md") !== undefined && (v.read("notes/a.md")?.includes("from the site") ?? false),
    "both files",
  );
  v.daemon.stop();
  const mine = ["one", "two", "three", "four"].map((name) => `notes/${name}.md`);
  for (const path of mine) v.write(path, `---\ntype: Note\ntitle: ${path}\n---\nmine\n`);
  const again = await open(v.record, v.root);
  await again.until(
    () => again.daemon.paused() !== undefined || mine.every((path) => again.read(path)?.includes("id: ")),
    "the four notes to sync",
  );
  equal(again.daemon.paused(), undefined, "four changes are under the limit");
  same([revisions(again, written).length, revisions(again, A).length], [1, 2], "its own writes are no edits");
  again.daemon.stop();
};

Object.assign(cases, fileCases(folder));

export { cases };

/**
 * Cases Windows can't set up, because it refuses the step that makes them: chmod can't make a file unreadable
 * there, and a folder holding a running daemon's open files can't be renamed or deleted.
 */
export const NOT_ON_WINDOWS = new Set([
  "a displaced file the daemon can't read stays for the next start",
  "a kept file that can't be read yet is kept until it can",
  "withholding keeps an unreadable kept file until its late save can be sent",
  "a .kipi folder swapped for a symlink while running never leads kept files out",
  "repair refuses a .kipi folder swapped for a symlink",
  "a vault folder deleted while a batch waits pauses instead of crashing",
  "a vault folder deleted and made again pauses instead of syncing deletes",
  "deleting the vault folder pauses instead of syncing deletes, and repair brings it back",
  "files: deleting the folder deletes nothing in the record, and repair downloads them again",
]);

export async function runCase(name: string): Promise<CaseResult> {
  try {
    await cases[name]!();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  }
}
