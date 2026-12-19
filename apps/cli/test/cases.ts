// The daemon on a real filesystem, run by Bun (daemon.test.ts starts test/bun.ts). Each case gets its own
// vault folder; editors' save patterns are interleaved at every step of the daemon's swap.
import { deepStrictEqual as same, equal, ok, throws } from "node:assert/strict";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  writeSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Readable } from "node:stream";

import {
  callTool,
  chunkNote,
  mutate,
  PERSON,
  putChunks,
  search,
  SCHEMA_VERSION,
  serve,
} from "@brainiac/base";
import { decodeClientMessage, patch } from "@brainiac/core";
import type { NoteState } from "@brainiac/core";

import { doctor, lockVault, request, restore, watchRequests } from "../src/commands.ts";
import { Daemon } from "../src/daemon.ts";
import type { DaemonOptions } from "../src/daemon.ts";
import type { Step } from "../src/disk.ts";
import { embedInBackground } from "../src/embeddings.ts";
import { openIndex } from "../src/index-db.ts";
import { socketLink } from "../src/link.ts";
import { serveStdio } from "../src/mcp.ts";
import { download, LOCAL_MODEL, ModelMissing, ModelUnsupported, openModel } from "../src/model.ts";
import type { Embedder, ModelFile } from "../src/model.ts";
import { localCopy, tokenKey } from "../src/offline.ts";
import { DISPLACED_MS, openState } from "../src/state.ts";
import { exchange } from "../src/swap.ts";
import { TestRecord } from "./record.ts";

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
  /** Waits, on each synced batch or delivered message, until `done` holds. */
  until(done: () => boolean | Promise<boolean>, what: string): Promise<void>;
}

/** Every folder a case made, removed after the run. */
export const folders: Array<string> = [];

/** A new empty folder under the OS temp folder, with symlinks resolved (macOS's /var is one). */
function folder(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  folders.push(path);
  return path;
}

/** A record with notes A, B and C, and a daemon that has written them into a new vault folder. */
async function vault(options: Partial<DaemonOptions> = {}, root?: string, extra = 0): Promise<Vault> {
  const record = new TestRecord();
  record.seed(A, "notes/a.md");
  record.seed(B, "notes/b.md");
  record.seed(C, "notes/c.md");
  for (let i = 0; i < extra; i++) record.seed(`01M6AAAAAAAAAAAAAAAAAAAAB${i}`, `notes/x${i}.md`);
  return open(record, root ?? folder("brainiac-vault-"), options);
}

async function open(record: TestRecord, root: string, options: Partial<DaemonOptions> = {}): Promise<Vault> {
  const daemon = await Daemon.start({
    root,
    deviceId: "laptop",
    connect: record.connect,
    debounceMs: 20,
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

/** The note's file is the record's text, and nothing waits to be sent. */
const synced = (v: Vault, id: string, path = `notes/${id === A ? "a" : id === B ? "b" : "c"}.md`) =>
  v.read(path) === v.record.note(id)?.raw && v.daemon.client.state.pending.length === 0;

/** Every revision of the note, oldest first. */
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

/** A note in the change feed, at `path`, as the record would send it. */
const fed = (noteId: string, path: string): NoteState => ({
  noteId,
  seq: 1,
  deleted: false,
  rev: 1,
  path,
  raw: `---\nid: ${noteId}\n---\nhostile\n`,
  class: "normal",
});

/** A change feed message as a buggy or hostile server might send it, straight to the daemon's client. */
function feed(v: Vault, ...items: Array<NoteState>): void {
  const cursor = v.daemon.client.state.cursor ?? 0;
  v.daemon.client.receive({ type: "changes", from: cursor, to: cursor + 1, items });
}

/**
 * A stand-in for the laptop's model, behind the same seam (`Embedder`): a text about the night sky is near any other,
 * and everything else is elsewhere. `hold` keeps it from answering (texts matching `only`, or any) until the test
 * lets it, and `seen` is every text it was given.
 */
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

/** The notes index.db holds any vector of. */
function vectorNotes(root: string): Array<string> {
  const { index } = openIndex(join(root, ".brainiac", "index.db"));
  try {
    return index.vectorNotes().toSorted();
  } finally {
    index.close();
  }
}

/** A download that answers with `body`, whatever was asked. */
const served = (body: Uint8Array | ReadableStream<Uint8Array>) => () => Promise.resolve(new Response(body));

/** The offline copy's search for `text`: its mode, message, and each hit's path and what it holds. */
async function searched(copy: ReturnType<typeof localCopy>, text: string) {
  const answer = await copy.call("search", { text });
  ok(answer.ok, JSON.stringify(answer));
  const value = answer.value as {
    mode: string;
    message?: string;
    hits: Array<{ path: string; matched: string }>;
  };
  return { mode: value.mode, message: value.message, hits: value.hits.map((h) => [h.path, h.matched]) };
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
          // It opened the file before the swap, and writes after the daemon read what the swap displaced.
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
    // Approved while the laptop is off: its next hello says so, and it sends the edit again on its own.
    v.daemon.stop();
    v.record.approveWaiting();
    const again = await open(v.record, v.root);
    await again.until(
      () => v.record.note(A)?.raw.includes("Checked, then changed") === true && synced(again, A),
      "the approved edit to land",
    );
    equal(again.daemon.client.state.blocked.has(A), false);
    same(v.record.waiting(), []);
    // Approved while it's on: the record tells the open socket.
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
    const outside = folder("brainiac-outside-");
    const secret = join(outside, "secret.md");
    writeFileSync(secret, "not yours");
    // state.db sits in the vault, so anyone who can write the vault can write this row.
    v.daemon.state.displace("notes/a.md", v.read("notes/a.md")!, Date.now(), A, secret);
    v.daemon.stop();
    const again = await open(v.record, v.root);
    equal(readFileSync(secret, "utf8"), "not yours", "never deleted");
    ok(!v.record.note(A)?.raw.includes("not yours"), "never read into the record");
    again.daemon.stop();
  },

  async "paths planted in state.db never lead the daemon out of the vault"() {
    const v = await vault();
    const outside = folder("brainiac-outside-");
    writeFileSync(join(outside, "secret.md"), "---\nid: 01M6AAAAAAAAAAAAAAAAAAAAA1\n---\nnot yours\n");
    // A row that claims note A's file is outside the vault, and a displaced folder that leads out of it.
    v.daemon.state.setKnown({ path: `../${outside.split("/").at(-1)}/secret.md`, noteId: A, text: "x" });
    v.daemon.stop();
    const again = await open(v.record, v.root);
    rmSync(join(v.root, ".brainiac", "displaced"), { recursive: true, force: true });
    symlinkSync(outside, join(v.root, ".brainiac", "displaced"));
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
    mkdirSync(join(v.root, ".brainiac", "displaced"), { recursive: true });
    const orphan = join(v.root, ".brainiac", "displaced", `1-0000abcd-${A}`);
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
    chmodSync(join(v.root, "locked"), 0o555); // the id can't go in: no temp file in a read-only folder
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

    const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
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
      queue.touch([B]); // Preparation blocks before the ordinary indexing loop.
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
    const outside = folder("brainiac-outside-");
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
    const outside = folder("brainiac-outside-");
    writeFileSync(join(outside, "note.md"), "---\ntype: Note\ntitle: Outside\n---\nnot yours\n");
    symlinkSync(outside, join(v.root, "linked"));
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a batch"));
    await v.until(() => v.record.note(B)?.raw.includes("status: a batch") ?? false, "the batch");
    v.daemon.stop();
    const again = await open(v.record, v.root); // the startup scan walks the folder too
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
    await v.daemon.nextBatch(); // the grace check has passed by now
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
    const config = folder("brainiac-config-");
    const root = folder("brainiac-vault-");
    const alias = join(folder("brainiac-alias-"), "vault");
    symlinkSync(root, alias);
    const unlock = lockVault(config, root);
    throws(() => lockVault(config, alias), /Another brainiac daemon/);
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
    // Deleted here, edited on the web: by the merge rules the note stays and the delete waits for the person.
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
    const config = folder("brainiac-config-");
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
    // A save at its new place is a save to the same note.
    v.write("filed/a.md", v.read("filed/a.md")!.replace("start", "saved after the move"));
    await v.until(() => v.record.note(A)?.raw.includes("saved after the move") ?? false, "the save");
    equal(v.record.note(A)?.path, "filed/a.md");
    // Moved on disk by the person: the record moves it too, so a later move in the record moves the file again.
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
    const v = await open(record, folder("brainiac-vault-"));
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
    // Renamed and edited at once, with the link rewritten by the editor too (as Obsidian does): one note, one
    // link, and no conflict between the record's rewrite and the editor's.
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
    record.asConnection(); // without the sensitive scope
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "private/c.md", "about [A](../notes/a.md)\n", "sensitive");
    const v = await open(record, folder("brainiac-vault-"));
    renameSync(join(v.root, "notes/a.md"), join(v.root, "notes/z.md"));
    await v.until(
      () => v.daemon.client.state.blocked.get(A)?.some((b) => b.change.kind === "move") ?? false,
      "the refusal",
    );
    // A note it can't see links to it: the move would rewrite that note, so only the person can move it.
    equal(v.record.note(A)?.path, "notes/a.md");
    ok(v.record.note(C)!.raw.includes("(../notes/a.md)"), "the hidden note is untouched");
    // The refused move holds no text: the record's edits still reach the file where the person put it.
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(() => v.read("notes/z.md")?.includes("from the site") ?? false, "the edit on disk");
    equal(v.read("notes/a.md"), undefined);
    // Put back where the record has it: the move lands as a no-op and the refusal clears.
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
    // The person saves the very text the site just gave the note, which the record has moved; the move arrives
    // before the watcher takes the save, so it waits for it.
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
          if (at === "temp") fd = openSync(join(v.root, path), "w"); // truncated, not yet written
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
    const outside = folder("brainiac-outside-");
    writeFileSync(join(outside, ".~brainiac-deadbeef-x.md"), "not yours");
    symlinkSync(outside, join(v.root, "linked"));
    const again = await open(v.record, v.root);
    equal(readFileSync(join(outside, ".~brainiac-deadbeef-x.md"), "utf8"), "not yours", "untouched");
    again.daemon.stop();
  },

  async "a kept file with no record is recovered on a repair too"() {
    const v = await vault();
    v.daemon.stop();
    mkdirSync(join(v.root, ".brainiac", "displaced"), { recursive: true });
    writeFileSync(
      join(v.root, ".brainiac", "displaced", `1-0000abcd-${A}`),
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
    // The editor has the original open; it writes its own buffer into that file after the restore.
    const fd = openSync(join(v.root, "notes/a.md"), "r+");
    restore(v.root, "notes/a.md", Date.now(), 1);
    const late = `${original}written into the old file\n`;
    ftruncateSync(fd, 0);
    writeSync(fd, late, 0);
    fsyncSync(fd);
    closeSync(fd);
    // restore runs in its own process; the daemon checks kept files on its next batch.
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    // Both reach the record, in either order, and merge: the restored field and the editor's line.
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
    v.write("notes/a.md", raw); // the editor still had it open, unchanged
    await v.until(() => v.read("notes/a.md") === undefined, "the file to go again");
    v.daemon.stop();
  },

  async "state.db must not be a symlink; a symlinked index.db is just rebuilt"() {
    const v = await vault();
    v.daemon.stop();
    const outside = folder("brainiac-outside-");
    renameSync(join(v.root, ".brainiac", "index.db"), join(outside, "index.db"));
    symlinkSync(join(outside, "index.db"), join(v.root, ".brainiac", "index.db"));
    const again = await open(v.record, v.root);
    again.daemon.stop();
    ok(!lstatSync(join(v.root, ".brainiac", "index.db")).isSymbolicLink(), "rebuilt in place");
    renameSync(join(v.root, ".brainiac", "state.db"), join(outside, "state.db"));
    symlinkSync(join(outside, "state.db"), join(v.root, ".brainiac", "state.db"));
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
    v.write("notes/a.md", original); // the person presses undo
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
    // A version already past its watch: plain history, with no kept file to go with it.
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

  async "a .brainiac folder swapped for a symlink while running never leads kept files out"() {
    const v = await vault();
    const outside = folder("brainiac-outside-");
    renameSync(join(v.root, ".brainiac"), join(outside, "moved-meta")); // the open state.db goes with it
    symlinkSync(outside, join(v.root, ".brainiac"));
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
          writeFileSync(join(v.root, path), ""); // the person emptied the file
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
    clock += 11 * 60_000; // past the watch
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.daemon.held.has("notes/a.md"), "the empty save to be held");
    ok(
      v.daemon.state.displaced("notes/a.md", clock).some((d) => d.text === ""),
      "the empty version is kept",
    );
    v.daemon.stop();
  },

  async "moving a folder of notes is no mass change"() {
    const v = await vault({}, undefined, 4); // 7 notes, all in notes/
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
            ftruncateSync(fd, 0); // emptied, through the file it had open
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
    rmSync(join(v.root, ".brainiac", "displaced"), { recursive: true, force: true });
    writeFileSync(join(v.root, ".brainiac", "displaced"), "not a folder");
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    arm = true;
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => !arm && (v.read("notes/a.md")?.includes("status: from the site") ?? false),
      "the web edit",
    );
    v.daemon.stop();
    const again = await open(v.record, v.root); // the leftover beside the note is recovered on start
    await again.until(() => v.record.note(A)?.raw.includes("written as it went") ?? false, "the save");
    again.daemon.stop();
  },

  async "a vault folder deleted while a batch waits pauses instead of crashing"() {
    const v = await vault();
    mkdirSync(join(v.root, "new folder")); // a folder event, queued for the next batch
    rmSync(v.root, { recursive: true, force: true });
    await v.daemon.nextBatch();
    equal(v.record.liveCount(), 3, "nothing deleted in the record");
    ok(v.daemon.paused()?.includes("gone"));
    v.daemon.stop();
  },

  async "a vault folder deleted and made again pauses instead of syncing deletes"() {
    const v = await vault();
    rmSync(v.root, { recursive: true, force: true });
    mkdirSync(v.root); // faster than a batch: the folder exists, but it isn't the vault's any more
    await v.daemon.nextBatch().catch(() => {});
    equal(v.record.liveCount(), 3, "nothing deleted in the record");
    ok(v.daemon.paused()?.includes("gone"));
    v.daemon.stop();
  },

  async "a displaced file left beside the note is no save on the next start"() {
    const v = await vault();
    rmSync(join(v.root, ".brainiac", "displaced"), { recursive: true, force: true });
    writeFileSync(join(v.root, ".brainiac", "displaced"), "not a folder");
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
    chmodSync(join(v.root, "notes/a.md"), 0o000); // the swap still works; reading what it displaced doesn't
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    const written = () => {
      try {
        return v.read("notes/a.md")?.includes("status: from the site") ?? false;
      } catch {
        return false; // still the unreadable one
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
    // A crash after the kept file's row committed but before it was removed: its text is in the history.
    mkdirSync(join(v.root, ".brainiac", "displaced"), { recursive: true });
    for (const name of readdirSync(join(v.root, ".brainiac", "displaced"))) {
      rmSync(join(v.root, ".brainiac", "displaced", name));
    }
    writeFileSync(join(v.root, ".brainiac", "displaced", `1-0000abcd-${A}`), older);
    const again = await open(v.record, v.root);
    ok(v.record.note(A)?.raw.includes("status: from the site"), "the web edit stays");
    again.daemon.stop();
  },

  async "an empty leftover is kept as a version and held"() {
    const v = await vault();
    v.daemon.stop();
    writeFileSync(join(v.root, "notes", ".~brainiac-deadbeef-a.md"), "");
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
    writeFileSync(join(v.root, "notes", ".~brainiac-deadbeef-a.md"), raw); // an earlier write's leftover
    feed(v, { noteId: A, seq: 99, deleted: false, rev: 9, path: "notes/a.md", raw, class: "sensitive" });
    same(
      readdirSync(join(v.root, "notes")).filter((name) => name.includes("a.md")),
      [],
      "nothing of it left",
    );
    v.daemon.stop();
  },

  async "repair refuses a .brainiac folder swapped for a symlink"() {
    const v = await vault();
    const outside = folder("brainiac-outside-");
    writeFileSync(join(outside, "index.db"), "outside");
    renameSync(join(v.root, ".brainiac"), join(outside, "moved-meta"));
    symlinkSync(outside, join(v.root, ".brainiac"));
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
    const [name] = readdirSync(join(v.root, ".brainiac", "displaced"));
    chmodSync(join(v.root, ".brainiac", "displaced", name!), 0o000);
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a batch"));
    await v.until(() => v.record.note(B)?.raw.includes("status: a batch") ?? false, "the batch");
    ok(existsSync(join(v.root, ".brainiac", "displaced", name!)), "still kept");
    chmodSync(join(v.root, ".brainiac", "displaced", name!), 0o644);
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
    const [name] = readdirSync(join(v.root, ".brainiac", "displaced"));
    writeFileSync(join(v.root, ".brainiac", "displaced", name!), "a late save on the other machine\n");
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
    rmSync(join(v.root, ".brainiac", "displaced"), { recursive: true, force: true });
    writeFileSync(join(v.root, ".brainiac", "displaced"), "not a folder");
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
    v.write("notes/a.md", `${raw}saved just before\n`); // the batch hasn't taken it yet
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
    // And it syncs from then on: the index it rebuilt is writable, so a save lands.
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
    const [name] = readdirSync(join(v.root, ".brainiac", "displaced"));
    const kept = join(v.root, ".brainiac", "displaced", name!);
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
    const leftover = join(v.root, "notes", ".~brainiac-deadbeef-a.md");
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
    const v = await open(record, folder("brainiac-vault-"));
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
    const again = await open(v.record, v.root); // the first sync it waits for is that write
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
    const outside = folder("brainiac-outside-");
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
    v.write("notes/new.md", `${first}second\n`); // the editor's buffer from before the id
    await v.until(() => v.record.note(id)?.raw.includes("second") ?? false, "the save");
    equal(v.daemon.client.state.blocked.has(id), false);
    await v.until(() => v.read("notes/new.md")?.includes(`id: ${id}`) ?? false, "the id back in the file");
    v.daemon.stop();
  },

  // Online, `brainiac mcp serve` forwards every call to the record, so a laptop's answers are the cloud's. Offline
  // only the local copy can answer: keyword-only, over the notes this device holds. A laptop that doesn't keep
  // sensitive notes answers as the record answers a reader without the sensitive scope; one that keeps them, as
  // it answers the person.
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
        // Indexed as the jobs consumer would, without vectors: the local copy has none to compare.
        const note = record.note(id);
        ok(note);
        putChunks(record.sql, id, note.rev, chunkNote(note));
      }
      const v = await open(record, folder("brainiac-vault-"), { keepSensitive });
      if (keepSensitive)
        await v.until(() => v.read("notes/c.md") === record.note(C)?.raw, "the sensitive note");
      equal(v.read("notes/c.md") !== undefined, keepSensitive, "only a device that keeps them holds one");
      const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
      const reader = keepSensitive ? PERSON : { sensitive: false };
      for (const q of questions) {
        same(
          search(index.sql, PERSON, q),
          search(record.sql, reader, q),
          `${q}, keepSensitive: ${keepSensitive}`,
        );
      }
      // Not vacuous: every answer says it is keyword-only, the sensitive note and its edge are there only on the
      // device that keeps it, and the graph hop runs on the local copy too.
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

  // Offline, `brainiac mcp serve` answers reads from the local copy as the connection last synced: the record's
  // own answers for the notes the device holds, marked offline. Writes refuse there and change nothing.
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
      // A second revision, so a rev the copy hands out is the record's, not a placeholder.
      const a = record.note(A)!;
      mutate(
        record.sql,
        { op: "put", noteId: A, baseRev: a.rev, raw: setField(a.raw, "status", "done") },
        { actor: "site", now: 2 },
      );
      // A manifest, which the copy must carry for describe's types and the questions: B and C now lack a title.
      record.requireTitles();
      // Indexed as the jobs consumer would, without vectors, so online search is keyword-only like offline.
      for (const [id] of notes) {
        const note = record.note(id)!;
        putChunks(record.sql, id, note.rev, chunkNote(note));
      }
      const connection = record.asConnection(scope);
      const token = "brn_e0a1_offline";
      const v = await open(record, folder("brainiac-vault-"), {
        keepSensitive,
        tokenKey: tokenKey(token),
      });
      if (keepSensitive && scope)
        await v.until(() => v.read("notes/c.md") === record.note(C)?.raw, "the sensitive note");
      v.daemon.stop(); // the laptop goes offline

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
        // A read the copy can't answer is refused the same way.
        ["ask", { mode: "context", question: "Which school?" }],
        ["get", { secrets: ["portal.tum"] }],
        // Photos stay in the cloud: a laptop copy never holds one to hand over.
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
      ];
      const lines: Array<string> = [];
      const copy = localCopy({ vault: v.root, deviceId: "laptop", token, keepSensitive, now: () => now });
      // Nothing listens on port 1: every message finds the record unreachable.
      await serveStdio({
        server: "http://127.0.0.1:1",
        token,
        input: Readable.from(requests.map((r) => `${JSON.stringify(r)}\n`)),
        write: (line) => lines.push(line),
        offline: (name, args) => copy.call(name, args),
      });
      copy.close();
      const answers = new Map(lines.map((line) => JSON.parse(line)).map((m) => [m.id, m]));
      equal(answers.get(0)?.result?.serverInfo?.name, "brainiac", `initialize answers offline, ${what}`);
      same(
        answers.get(1)?.result?.tools?.map((t: { name: string }) => t.name),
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
        ],
      );
      const syncedAt = Number(new Date(JSON.parse(answers.get(2).result.content[0].text).syncedAt));
      ok(syncedAt > 0 && syncedAt <= Date.now(), "the time of the last sync");
      const ctx = { actor: `connection:${connection.id}`, connection, now };
      // A device that doesn't keep sensitive notes searches as the record answers a reader without the scope.
      const held = { ...ctx, connection: { ...connection, sensitive: scope && keepSensitive } };
      for (const [i, [name, args]] of calls.entries()) {
        const online = callTool(record.sql, name, args, name === "search" ? held : ctx);
        if (!online.ok || typeof online.value !== "object" || online.value === null)
          throw new Error(JSON.stringify(online));
        if ("type" in args && args.type === "Question")
          ok(JSON.stringify(online.value).includes(B), "not vacuous: B's missing title is a question");
        const expected: Record<string, unknown> = {
          ...online.value,
          offline: true,
          syncedAt: new Date(syncedAt).toISOString(),
        };
        // Proposals stay in the record, so offline doesn't count them.
        if (name === "describe") expected["openProposals"] = null;
        // What the connection may see but this device doesn't keep is named, and stays out of the answer.
        if (scope && !keepSensitive) {
          expected["cloudOnly"] =
            "Sensitive notes are cloud-only on this laptop, so they aren't in this answer. They are once the record is back online.";
          // the answers differ by exactly the notes the device doesn't hold, checked below
          if (name !== "search") continue;
        }
        same(
          JSON.parse(answers.get(i + 2).result.content[0].text),
          expected,
          `${name} ${JSON.stringify(args)}, ${what}`,
        );
      }
      const got = JSON.parse(answers.get(6).result.content[0].text);
      same(got.missing, scope && keepSensitive ? [] : [C], `the sensitive note offline, ${what}`);
      equal(got.notes.find((n: { id: string }) => n.id === A)?.rev, record.note(A)!.rev, "the record's rev");
      if (scope && !keepSensitive) ok(got.cloudOnly, "says sensitive notes are cloud-only here");
      // Not vacuous: keyword-only, and the sensitive note is a hit only on the device that holds it.
      const found = JSON.parse(answers.get(calls.length).result.content[0].text); // search "body"
      same(
        [found.mode, found.hits.map((h: { id: string }) => h.id).toSorted()],
        ["keyword", scope && keepSensitive ? [A, B, C] : [A, B]],
        `search offline, ${what}`,
      );
      for (const [i, [name]] of refused.entries()) {
        const answer = answers.get(calls.length + 2 + i);
        const text: string = answer.result.content[0].text;
        equal(answer.result.isError, true, `${name} refuses offline, ${what}`);
        ok(/can't be reached/.test(text), text);
        // A read is refused as a read, never told it "changed nothing".
        equal(/changed nothing/.test(text), name !== "ask" && name !== "photos" && name !== "get", text);
      }
      // Nothing changed or queued: the record, the file, and the sync client's pending changes.
      equal(record.note(A)?.raw.includes("offline edit"), false);
      equal(record.liveCount(), 3, "no note made");
      equal(v.read("notes/a.md"), record.note(A)?.raw);
      const state = openState(join(v.root, ".brainiac", "state.db"));
      same(
        JSON.parse(state.sql.all<{ saved: string }>("SELECT saved FROM sync_client")[0]!.saved).pending,
        [],
      );
      state.close();
    }
  },

  // The record closes a connection's sockets when its grants change, so the next sync brings the new ones.
  async "offline, a scope removed online leaves the copy and its answers at the next sync"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", "secret\n", "sensitive");
    const { id } = record.asConnection(true);
    const token = "brn_e0a1_offline";
    const options = { keepSensitive: true, tokenKey: tokenKey(token) };
    const root = folder("brainiac-vault-");
    const before = await open(record, root, options);
    await before.until(() => before.read("notes/c.md") !== undefined, "the sensitive note");
    // A save racing a move can leave two tracked paths for one note.
    const text = before.read("notes/b.md")!;
    before.write("notes/old-b.md", text);
    before.daemon.state.setKnown({ path: "notes/old-b.md", noteId: B, text });
    // A crash after storing the snapshot can leave a tracked file absent from remote and history.
    const stranded = "01M6AAAAAAAAAAAAAAAAAAAAA4";
    const strandedText = text.replace(B, stranded);
    before.write("notes/stranded.md", strandedText);
    before.daemon.state.setKnown({ path: "notes/stranded.md", noteId: stranded, text: strandedText });
    before.daemon.state.displace("notes/b.md", "earlier occupant", Date.now(), A);
    before.daemon.state.displace("unmapped.md", "orphan history", Date.now());
    before.daemon.state.displace("", "kept aside", Date.now(), A);
    before.daemon.state.displace("deleted.md", "prior secret", Date.now(), "deleted");
    before.daemon.stop();
    const ask = async (name: string, args: unknown) => {
      const copy = localCopy({ vault: root, deviceId: "laptop", token, keepSensitive: true });
      const answer = await copy.call(name, args);
      copy.close();
      ok(answer.ok, JSON.stringify(answer));
      return answer.value as Record<string, unknown> & {
        you: { sensitive: boolean };
        missing: Array<string>;
      };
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
    ok(scoped["syncedAt"] && scoped["access"]);
    equal((await ask("describe", {})).you.sensitive, false, "the grants as the record last said");
  },

  async "a failed selected snapshot never authorizes the old remote rows for offline MCP"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    const { id } = record.asConnection();
    const token = "brn_e0a1_failed_snapshot";
    const root = folder("brainiac-vault-");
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
    const copy = localCopy({ vault: root, deviceId: "laptop", token, keepSensitive: false });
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
    const v = await open(record, folder("brainiac-vault-"), { tokenKey: tokenKey(token) });
    const sockets = record.connections;
    const note = async () => {
      const copy = localCopy({ vault: v.root, deviceId: "laptop", token, keepSensitive: false });
      const answer = await copy.call("describe", {});
      copy.close();
      ok(answer.ok, JSON.stringify(answer));
      return (answer.value as { types: Record<string, unknown> }).types["Note"];
    };
    equal(await note(), undefined, "no manifest yet");
    // An organize run online adds a type: the copy answers with it once the next welcome lands.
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
    const v = await open(record, folder("brainiac-vault-"), {
      tokenKey: tokenKey("brn_e0a1_daemon"),
      now: () => clock,
    });
    clock += 60 * 60_000; // an hour on, with nothing received: stopping must not make the copy look fresher
    v.daemon.stop();
    const ask = async (token: string, deviceId = "laptop") => {
      const copy = localCopy({ vault: v.root, deviceId, token, keepSensitive: false });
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
    const none = localCopy({ vault: undefined, deviceId: "laptop", token: "brn_x", keepSensitive: false });
    const answer = await none.call("describe", {});
    ok(!answer.ok && /no local copy/.test(answer.error), JSON.stringify(answer));
  },

  // Offline, the copy ranks by meaning once the daemon has embedded every chunk of it with the laptop's model. An
  // edit made offline reaches the copy when it syncs, found by its words until its new text is embedded, and then by
  // meaning too; the search never waits for the model.
  async "offline, a note edited offline is found by keyword before its re-embed and by meaning after"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md");
    record.asConnection();
    const token = "brn_e0a1_meaning";
    const model = sky();
    const options = { tokenKey: tokenKey(token), embedder: model };
    const first = await open(record, folder("brainiac-vault-"), options);
    await first.daemon.embedded();
    first.daemon.stop(); // the laptop goes offline, and the person edits a note
    first.write(
      "notes/a.md",
      first.read("notes/a.md")!.replace("start", "Studied astrophysics at Northvale."),
    );
    model.hold(/^title: none/); // the note's re-embed waits; questions don't
    const v = await open(record, first.root, options); // back online: the edit syncs, its re-embed waits
    await v.until(
      () => v.daemon.client.state.remote.get(A)?.raw.includes("astrophysics") ?? false,
      "the edit in the record's version",
    );
    const copy = localCopy({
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
    const v = await open(record, folder("brainiac-vault-"), { tokenKey: tokenKey(token), embedder: sky() });
    await v.daemon.embedded();
    v.daemon.stop();
    const keywordOnly = async (model: (() => Promise<Embedder>) | undefined, what: string) => {
      const copy = localCopy({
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
    // Every chunk has a vector, but this computer can't embed the question.
    await keywordOnly(
      () => Promise.reject(new ModelMissing("model_q4.onnx isn't downloaded")),
      "never downloaded",
    );
    await keywordOnly(undefined, "turned off for questions");
    // Turned off for the daemon too: it forgets the vectors it made.
    const off = await open(record, v.root, { tokenKey: tokenKey(token) });
    off.daemon.stop();
    await keywordOnly(async () => sky(), "turned off");
  },

  // Contract §5: a device that doesn't keep sensitive notes never holds anything made from one, a vector included,
  // though its sync client has the note in memory (it withholds it from the disk).
  async "a device that doesn't keep sensitive notes never embeds one, and forgets their vectors when it stops keeping them"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", "secret transit plans\n", "sensitive");
    record.asConnection(true); // the connection may read sensitive notes; the device doesn't keep them
    const root = folder("brainiac-vault-");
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
    // While it runs: the record turns a kept note sensitive.
    record.classify(A, "sensitive");
    await v.until(() => v.read("notes/a.md") === undefined, "the newly sensitive note to leave");
    await v.daemon.embedded();
    same(vectorNotes(root), [B]);
    v.daemon.stop();
  },

  // Which notes a search covers is the caller's: a note it can't see, embedded or not, never changes its answer.
  async "offline, a note the caller can't see doesn't change whether its search ranks by meaning"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md", "Studied astrophysics at Northvale.\n");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md", "secret transit plans\n", "sensitive");
    record.asConnection(true);
    const token = "brn_e0a1_scoped";
    const model = sky();
    model.hold(/secret/);
    const v = await open(record, folder("brainiac-vault-"), {
      keepSensitive: true,
      tokenKey: tokenKey(token),
      embedder: model,
    });
    await v.until(() => v.read("notes/c.md") !== undefined, "the sensitive note");
    const copy = (background: boolean) =>
      localCopy({
        vault: v.root,
        deviceId: "laptop",
        token,
        keepSensitive: true,
        model: async () => model,
        ...(background && { background }),
      });
    const filer = copy(true); // the daemon's filer: narrowed to normal notes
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
    equal(model.seen.length, requests, "the keyword fallback doesn't start question inference");
    model.release();
    await v.daemon.embedded();
    equal((await searched(person, "night sky")).mode, "hybrid");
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
    const v = await open(record, folder("brainiac-vault-"), {
      keepSensitive: true,
      tokenKey: tokenKey(token),
      embedder: model,
    });
    await v.until(() => v.read("notes/c.md") !== undefined, "the sensitive duplicate");
    await v.daemon.embedded();
    v.daemon.stop();
    const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
    same(index.embedded(A, LOCAL_MODEL), index.embedded(C, LOCAL_MODEL), "the searchable text is identical");
    index.dropVectors(A);
    index.close();
    const copy = localCopy({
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

  // `brainiac repair` makes index.db anew under a `brainiac mcp serve` that has the copy open.
  async "an open offline copy keeps answering after index.db is made anew, and takes the new vectors"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md", "Studied astrophysics at Northvale.\n");
    record.seed(B, "notes/b.md");
    record.asConnection();
    const token = "brn_e0a1_repair";
    const model = sky();
    const first = await open(record, folder("brainiac-vault-"), {
      tokenKey: tokenKey(token),
      embedder: model,
    });
    await first.daemon.embedded();
    const copy = localCopy({
      vault: first.root,
      deviceId: "laptop",
      token,
      keepSensitive: false,
      model: async () => model,
    });
    equal((await searched(copy, "night sky")).mode, "hybrid");
    first.daemon.stop();
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(join(first.root, ".brainiac", `index.db${suffix}`), { force: true });
    const index = join(first.root, ".brainiac", "index.db");
    symlinkSync(join(first.root, ".brainiac", "state.db"), index);
    const freshCopy = localCopy({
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
    const dir = folder("brainiac-model-");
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
    // Changed on disk after it was checked: found when it is opened, and deleted.
    writeFileSync(join(dir, "weights.bin"), wrong);
    const record = new TestRecord();
    record.seed(A, "notes/a.md", "Studied astrophysics at Northvale.\n");
    record.seed(B, "notes/b.md");
    record.asConnection();
    const token = "brn_e0a1_badmodel";
    const v = await open(record, folder("brainiac-vault-"), { tokenKey: tokenKey(token), embedder: sky() });
    await v.daemon.embedded();
    const copy = localCopy({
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

  async "doctor reports when the runtime cannot embed notes"() {
    const config = folder("brainiac-config-");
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
    const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
    equal(search(index.sql, PERSON, "start").hits.length, 3);
    index.close();
    equal(v.record.note(A)?.deletedAt, null, "not deleted in the record");
    v.daemon.stop();
  },

  async "the swap leaves each name with the other's file, and an editor's open file follows the displaced one"() {
    const dir = folder("brainiac-swap-");
    const [a, b, spare] = ["a", "b", "spare"].map((name) => join(dir, name)) as [string, string, string];
    writeFileSync(a, "new");
    writeFileSync(b, "old");
    const editor = openSync(b, "r+");
    equal(exchange(a, b, spare), "done");
    same([readFileSync(a, "utf8"), readFileSync(b, "utf8")], ["old", "new"]);
    equal(existsSync(spare), false, "nothing left at the spare name");
    // The editor's late write lands in the displaced file, never over the new one.
    writeSync(editor, "OLD", 0);
    closeSync(editor);
    same([readFileSync(a, "utf8"), readFileSync(b, "utf8")], ["OLD", "new"]);
    rmSync(b);
    equal(exchange(a, b, spare), "missing");
    equal(readFileSync(a, "utf8"), "OLD", "a missing file moves nothing");
  },

  async "one daemon per vault, reachable even after its vault folder is deleted"() {
    const config = folder("brainiac-config-");
    const root = folder("brainiac-vault-");
    const unlock = lockVault(config, root);
    throws(() => lockVault(config, root), /Another brainiac daemon/);
    rmSync(root, { recursive: true, force: true });
    // This process stands in for the daemon.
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
    // A request the daemon died before taking is never acted on by the next one.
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
    const root = folder("brainiac-vault-");
    const daemon = await Daemon.start({
      root,
      deviceId: "laptop",
      connect: socketLink(`http://localhost:${port}`, "the token"),
      debounceMs: 20,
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

    void server.stop(true); // the network drops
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
    const outside = folder("brainiac-outside-");
    symlinkSync(outside, join(v.root, "linked"));
    // Unique per run: a write that escaped must not be mistaken for one from an earlier run.
    const escape = `escape-${crypto.randomUUID()}.md`;
    feed(
      v,
      fed("01M6EVIL00000000000000000A", `../${escape}`),
      fed("01M6EVIL00000000000000000B", `linked/${escape}`),
      fed("01M6EVIL00000000000000000E", "notes/nul\u0000.md"),
      fed("01M6EVIL00000000000000000C", ".brainiac/state.md"),
      fed("01M6EVIL00000000000000000D", "notes/fine.md"),
    );
    equal(existsSync(join(v.root, "..", escape)), false);
    equal(existsSync(join(outside, escape)), false);
    equal(existsSync(join(v.root, ".brainiac", "state.md")), false);
    ok(v.read("notes/fine.md")?.includes("hostile"), "a plain path is still written");
    v.daemon.stop();
  },

  // Through the record's own projected feed, as a connection without the sensitive scope gets it: the note
  // comes as withheld, with no class to go on, and still leaves with its history, even while paused.
  async "a note withheld from this connection leaves the device, history and all, even while paused"() {
    const record = new TestRecord({ sensitive: false });
    record.seed(A, "notes/a.md", "CANARY-7Q3X\n");
    record.seed(B, "notes/b.md");
    record.seed(C, "notes/c.md");
    const v = await open(record, folder("brainiac-vault-"), { graceMs: 20 });
    v.daemon.state.displace("notes/a.md", "an older CANARY-7Q3X", Date.now(), A);
    v.daemon.state.setPause({ reason: "a test pause", at: Date.now() });
    record.classify(A, "sensitive");
    await v.until(() => v.read("notes/a.md") === undefined, "the file to go");
    ok(v.daemon.client.withheld(A));
    // Its history is gone at once; only the file just removed is watched briefly for an editor still writing.
    const kept = v.daemon.state.displaced("notes/a.md", Date.now(), A).map((version) => version.text);
    ok(!kept.some((text) => text.includes("an older")), JSON.stringify(kept));
    ok(kept.length <= 1, JSON.stringify(kept));
    const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
    same(search(index.sql, PERSON, "CANARY-7Q3X").hits, [], "out of the local index");
    index.close();
    await v.daemon.resume();
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.daemon.state.asides().length === 0, "the brief watch to end");
    same(restore(v.root, "notes/a.md", Date.now()), [], "no versions left");
    same(v.daemon.state.displaced("notes/a.md", Date.now(), A), []);
    v.daemon.stop();
  },

  // Contract §5: grades are sensitive. A record from before that held its Education note as normal, so a laptop
  // that doesn't keep sensitive notes has it on disk until the record's migration reclassifies it.
  async "a grade note from before grades were sensitive leaves a device that doesn't keep sensitive notes"() {
    const record = new TestRecord();
    record.seed(A, "notes/a.md");
    record.seed(B, "notes/b.md");
    const raw = `---\nid: ${C}\ntype: Education\ntitle: BSc\ninstitution: Northvale University\ndegree: BSc\ncgpa: 3.82\n---\n`;
    record.stale(C, "facts/education/bsc.md", raw, "normal");
    const v = await open(record, folder("brainiac-vault-"));
    await v.until(() => v.read("facts/education/bsc.md") === raw, "the old normal note on disk");
    record.migrateGrades();
    await v.until(() => v.read("facts/education/bsc.md") === undefined, "the grade note to leave");
    equal(record.note(C)?.class, "sensitive");
    ok(synced(v, A) && synced(v, B), "the rest stays");
    v.daemon.stop();
  },

  // Offline, before the record is migrated: the copy already reads the cached grade note as sensitive, so neither a
  // connection without the scope nor a laptop that keeps no sensitive notes answers with it, and the laptop index
  // migrates its schema only, never writing record revisions of its own.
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
      // And a question about it that holds no grade itself: it goes with its note, as the record's migration does.
      const question = "01M6AAAAAAAAAAAAAAAAAAAAA4";
      record.stale(
        question,
        "questions/bsc.md",
        `---\nid: ${question}\ntype: Question\ntitle: Which scale?\nabout: ../facts/education/bsc.md\nfield: scale\nwas: 4\nstatus: open\n---\n`,
        "normal",
      );
      record.asConnection(scoped);
      const token = "brn_e0a1_offline";
      const root = folder("brainiac-vault-");
      const v = await open(record, root, { tokenKey: tokenKey(token), keepSensitive });
      await v.until(() => v.read("facts/education/bsc.md") === raw, "the old normal note on disk");
      v.daemon.stop();
      const path = join(root, ".brainiac", "index.db");
      const { index } = openIndex(path);
      index.sql.all("ALTER TABLE files DROP COLUMN pageImages");
      index.sql.all("ALTER TABLE audit DROP COLUMN searched");
      index.sql.all("DROP TABLE last_searches");
      index.sql.all("ALTER TABLE approvals DROP COLUMN requesters");
      index.sql.all("ALTER TABLE connections DROP COLUMN directReads");
      index.sql.all("DROP INDEX audit_created");
      index.sql.all("ALTER TABLE audit DROP COLUMN createdNote");
      index.sql.all("ALTER TABLE audit DROP COLUMN successSeq");
      index.sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 8));
      index.close();
      const again = openIndex(path).index;
      same(
        again.sql.all("SELECT count(*) AS n FROM revisions"),
        [{ n: 0 }],
        "no revisions in the laptop index",
      );
      again.close();
      const copy = localCopy({ vault: root, deviceId: "laptop", token, keepSensitive });
      const answer = await copy.call("get", { ids: [C, question] });
      copy.close();
      ok(answer.ok, JSON.stringify(answer));
      // Only a connection with the scope, on a laptop that keeps sensitive notes, gets them.
      same(
        (answer.value as { missing: Array<string> }).missing,
        scoped && keepSensitive ? [] : [C, question],
        `scoped: ${scoped}, keepSensitive: ${keepSensitive}`,
      );
    }
  },

  async "a note that becomes sensitive leaves the device: file, index and displaced versions"() {
    const v = await vault({ graceMs: 20 });
    const raw = v.read("notes/a.md")!;
    v.daemon.state.displace("notes/a.md", "an older version", Date.now());
    // A version still kept aside for late writes goes with it.
    mkdirSync(join(v.root, ".brainiac", "displaced"), { recursive: true });
    writeFileSync(join(v.root, ".brainiac", "displaced", `1-0000abcd-${A}`), "kept aside");
    v.daemon.state.displace("notes/a.md", "kept aside", Date.now(), A, `1-0000abcd-${A}`);
    feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
    equal(v.read("notes/a.md"), undefined, "the file is gone");
    // The file it just removed is watched briefly for an editor still writing; then nothing is left.
    v.write("notes/b.md", setField(v.read("notes/b.md")!, "status", "a later batch"));
    await v.until(() => v.daemon.state.asides().length === 0, "the brief watch to end");
    same(restore(v.root, "notes/a.md", Date.now()), [], "no displaced versions left");
    equal(
      existsSync(join(v.root, ".brainiac", "displaced", `1-0000abcd-${A}`)),
      false,
      "the kept file is gone",
    );
    const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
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
    // Seed and the site's edit: the write coming back from disk changed nothing.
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
    const v = await vault({}, undefined, 4); // 7 notes, so 5 deleted at once is a mass change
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
    await v.until(() => v.record.liveCount() === 3, "the deletes to sync"); // x2, x3 and the new note
    v.daemon.stop();
  },

  async "a corrupt index.db is rebuilt from the files"() {
    const v = await vault();
    v.daemon.stop();
    writeFileSync(join(v.root, ".brainiac", "index.db"), "not a database");
    rmSync(join(v.root, ".brainiac", "index.db-wal"), { force: true });
    rmSync(join(v.root, ".brainiac", "index.db-shm"), { force: true });
    const again = await open(v.record, v.root);
    // The index is private to the daemon; read it the way local search will.
    const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
    equal(search(index.sql, PERSON, "start").hits.length, 3);
    index.close();
    again.daemon.stop();
    // Deleted outright, it is rebuilt the same way.
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(join(v.root, ".brainiac", `index.db${suffix}`), { force: true });
    const third = await open(v.record, v.root);
    const rebuilt = openIndex(join(v.root, ".brainiac", "index.db")).index;
    equal(search(rebuilt.sql, PERSON, "start").hits.length, 3);
    rebuilt.close();
    third.daemon.stop();
  },

  async "an index built with older chunking is rebuilt from the files"() {
    const v = await vault();
    v.daemon.stop();
    const opened = openIndex(join(v.root, ".brainiac", "index.db"));
    // A normal restart after edits must not look stale (`putChunks` uses its own meta key).
    equal(opened.fresh, false);
    const stale = opened.index;
    // As an older release left it: other chunks, under another index version.
    stale.sql.all("UPDATE meta SET value = 'chunks-0' WHERE key = 'chunks_version'");
    for (const id of stale.sql.all<{ id: string }>("SELECT id FROM notes").map((row) => row.id))
      putChunks(stale.sql, id, 0, []);
    equal(search(stale.sql, PERSON, "start").hits.length, 0);
    stale.close();
    const again = await open(v.record, v.root);
    const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
    equal(search(index.sql, PERSON, "start").hits.length, 3);
    index.close();
    again.daemon.stop();
  },

  async "a vault copied to another machine never replays the copied queue or kept files"() {
    const v = await vault();
    // A sync write leaves a kept file behind for a while: the copy carries it.
    const site = v.record.client();
    await v.until(() => site.working(A) !== undefined, "the site to load");
    site.edit(A, setField(site.working(A)!, "status", "from the site"));
    await v.until(
      () => (v.read("notes/a.md")?.includes("status: from the site") ?? false) && synced(v, A),
      "the web edit",
    );
    ok(readdirSync(join(v.root, ".brainiac", "displaced")).length > 0, "a kept file is there");
    const oldId = v.daemon.client.state.clientId;
    v.daemon.stop();
    const copy = await open(v.record, v.root, { deviceId: "another laptop" });
    ok(copy.daemon.client.state.clientId !== oldId, "a new client id");
    equal(revisions(copy, A).length, 2, "nothing replayed");
    same(readdirSync(join(v.root, ".brainiac", "displaced")), [], "the other machine's kept files are gone");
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
      // The editor has the file as it was before the web edit, plus a line of its own.
      local.text = `${v.read("notes/a.md")}line from the editor\n`;
      armed = true;
      site.edit(A, setField(site.working(A)!, "status", "from the site"));
      await v.until(
        () => !armed && synced(v, A) && (v.record.note(A)?.raw.includes("line from the editor") ?? false),
        "the editor's save to reach the record",
      );
      // Both edits are in the record's history; an editor saving a stale buffer may undo the other on purpose.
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

cases["remote classify with keepSensitive updates index.db privacy family"] = async () => {
  const v = await vault({ keepSensitive: true });
  const raw = v.read("notes/a.md")!;
  feed(v, { noteId: A, seq: 9, deleted: false, rev: 2, path: "notes/a.md", raw, class: "sensitive" });
  const { index } = openIndex(join(v.root, ".brainiac", "index.db"));
  try {
    equal(index.classOf(A), "sensitive");
    // No longer matches non-sensitive searches, matches sensitive searches.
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

export { cases };

/**
 * Cases Windows can't set up, because it refuses the step that makes them: chmod can't make a file unreadable
 * there, and a folder holding a running daemon's open files can't be renamed or deleted. The daemon's handling
 * of what those steps lead to is proved on macOS and Linux.
 */
export const NOT_ON_WINDOWS = new Set([
  "a displaced file the daemon can't read stays for the next start",
  "a kept file that can't be read yet is kept until it can",
  "withholding keeps an unreadable kept file until its late save can be sent",
  "a .brainiac folder swapped for a symlink while running never leads kept files out",
  "repair refuses a .brainiac folder swapped for a symlink",
  "a vault folder deleted while a batch waits pauses instead of crashing",
  "a vault folder deleted and made again pauses instead of syncing deletes",
  "deleting the vault folder pauses instead of syncing deletes, and repair brings it back",
]);

export async function runCase(name: string): Promise<CaseResult> {
  try {
    await cases[name]!();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  }
}
