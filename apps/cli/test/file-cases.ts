import { deepStrictEqual as same, equal, ok, rejects, throws } from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { getFile, setBilling } from "@kipi/base";
import type { Connection } from "@kipi/base";
import { type } from "arktype";

import { closeOffline, doctor, forgetDocuments, stillToEmbed } from "../src/commands.ts";
import { configDir, readConfig, saveConfig } from "../src/config.ts";
import { Daemon } from "../src/daemon.ts";
import type { DaemonOptions } from "../src/daemon.ts";
import { walkVault } from "../src/disk.ts";
import { fileCloud, Refused } from "../src/file-cloud.ts";
import type { FileCloud } from "../src/file-cloud.ts";
import type { FileSync } from "../src/file-sync.ts";
import { fileTexts } from "../src/file-texts.ts";
import { openIndex } from "../src/index-db.ts";
import { localCopy, tokenKey } from "../src/offline.ts";
import { TestRecord } from "./record.ts";

const NOTE = "01M6AAAAAAAAAAAAAAAAAAAAF1";
const TRANSCRIPT = "Northvale University\nCGPA 3.82 on a scale of 4\n";
const LETTER = "Nadia Karim joined our lab in 2025.\n";
const STATEMENT = "Monthly statement\nIBAN: DE89 3704 0044 0532 0130 00\n";

const refusing = () => Response.json({ files: [], refused: "Upload files on the site." });

interface Laptop {
  readonly root: string;
  readonly config: string;
  readonly record: TestRecord;
  readonly daemon: Daemon;
  readonly sync: FileSync;
  readonly connection: Connection;
  /** Every file in the folder that isn't a note, hidden ones included. */
  files(): Array<string>;
  read(path: string): string | undefined;
  write(path: string, text: string): void;
  until(done: () => boolean, what: string): Promise<void>;
  /** A pass with nothing left to settle, so what hasn't happened by now won't. */
  quiet(): Promise<void>;
  says(text: string): Promise<boolean>;
  again(options?: Options): Promise<Laptop>;
}

interface Options extends Partial<DaemonOptions> {
  readonly cloud?: (cloud: FileCloud) => FileCloud;
  readonly off?: () => boolean;
  readonly maxCopyBytes?: number;
  readonly settleMs?: number;
  readonly retryMs?: number;
}

/** Makes deleting from a table fail as a full disk does. */
const full = (table: string, when = "1") =>
  `CREATE TRIGGER full BEFORE DELETE ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`;
const TOKEN = "brn_e0a1_files";
const PAGES = ["Nadia joined our lab in 2025.", "Hobbies: weekend birdwatching and chess."];
const textsOf = (v: Laptop) =>
  fileTexts(v.daemon.state.sql)
    .files()
    .map(({ id }) => id);
const vectorsOf = (v: Laptop) => {
  const { index } = openIndex(join(v.root, ".kipi", "index.db"));
  try {
    return index.vectorNotes();
  } finally {
    index.close();
  }
};
/** A model that knows one word. */
const byWord = {
  embed: async (texts: ReadonlyArray<string>) =>
    texts.map((text) => (text.includes("birdwatching") ? [1, 0.1] : [0.1, 1])),
};
const offlineCopy = (v: Laptop, keepSensitive = true, files = true) =>
  localCopy({
    vault: v.root,
    deviceId: "laptop",
    token: TOKEN,
    keepSensitive,
    files,
    model: async () => byWord,
  });
const UNREACHABLE: FileCloud = {
  list: () => Promise.reject(new Error("offline.")),
  open: () => Promise.reject(new Error("offline.")),
  text: () => Promise.reject(new Error("offline.")),
  save: () => Promise.reject(new Error("offline.")),
};
/** What someone reading the laptop's databases byte by byte would see. */
const onDisk = (v: Laptop) =>
  ["state.db", "state.db-wal", "index.db", "index.db-wal"]
    .map((name) => join(v.root, ".kipi", name))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path, "latin1"))
    .join("");
const Said = type({
  "mode?": "string",
  "hits?": type({ "file?": "string", "page?": "number", "note?": { id: "string" } }).array(),
});
async function said(copy: ReturnType<typeof localCopy>, name: string, args: object) {
  const answer = await copy.call(name, args);
  ok(answer.ok, JSON.stringify(answer));
  return Said.assert(answer.value);
}

/** The documents a search finds. */
const documents = async (copy: ReturnType<typeof localCopy>, text: string) => {
  const { hits = [] } = await said(copy, "search", { text });
  return [...new Set(hits.flatMap(({ file }) => file ?? []))];
};

const pathOf = (record: TestRecord, id: string) => getFile(record.sql, id)?.path ?? "";
const inRecord = (record: TestRecord) =>
  record.sql.all<{ class: string }>("SELECT class FROM files WHERE deletedBy IS NULL ORDER BY rowid");

/** What no cleared upload is today, and the contract allows: a file, and its note, the person made normal. */
const loosen = (record: TestRecord, { id, sidecar }: { readonly id: string; readonly sidecar: string }) => {
  record.sql.all("UPDATE files SET class = 'normal' WHERE sha256 = ?", id);
  record.sql.all("UPDATE notes SET class = 'normal' WHERE id = ?", sidecar);
};

export function fileCases(folder: (prefix: string) => string): Record<string, () => Promise<void>> {
  async function open(
    record: TestRecord,
    connection: Connection,
    options: Options = {},
    root = folder("kipi-files-"),
  ): Promise<Laptop> {
    const { cloud = (own: FileCloud) => own, off, maxCopyBytes, settleMs = 0, retryMs, ...rest } = options;
    const daemon = await Daemon.start({
      root,
      deviceId: "laptop",
      connect: record.connect,
      debounceMs: 5,
      sweepMs: 250,
      files: {
        cloud: cloud(record.cloud(options.keepSensitive)),
        settleMs,
        ...(retryMs !== undefined && { retryMs }),
        ...(off && { enabled: () => !off() }),
        ...(maxCopyBytes !== undefined && { maxCopyBytes }),
      },
      ...rest,
    });
    const sync = daemon.files;
    ok(sync);
    const config = folder("kipi-config-");
    const until: Laptop["until"] = async (done, what) => {
      for (let events = 0; !done(); events++) {
        if (events > 2_000) throw new Error(`never happened: ${what}`);
        await Promise.race([daemon.nextBatch(), record.nextEvent(), sync.nextPass()]);
      }
    };
    const opened: Laptop = {
      root,
      config,
      record,
      daemon,
      sync,
      connection,
      files: () =>
        walkVault(root)
          .filter((path) => !path.endsWith(".md"))
          .toSorted(),
      read: (path) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined),
      write: (path, text) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
      },
      until,
      async quiet() {
        for (let pass = 0; pass < 4; pass++) {
          const passed = sync.nextPass();
          sync.wake(true);
          await passed;
        }
      },
      says: async (text) => (await doctor(config, root)).some((check) => check.text.includes(text)),
      again: (next) => open(record, connection, { ...options, ...next }, root),
    };
    await until(() => opened.read("notes/a.md") !== undefined, "the first sync");
    await opened.quiet();
    return opened;
  }

  async function laptop(
    { sensitive = true, keepSensitive = true, ...options }: Options & { readonly sensitive?: boolean } = {},
    before: (record: TestRecord, root: string) => void = () => {},
  ): Promise<Laptop> {
    const record = new TestRecord();
    record.seed(NOTE, "notes/a.md");
    const connection = record.asConnection(sensitive);
    const root = folder("kipi-files-");
    before(record, root);
    return open(record, connection, { keepSensitive, ...options }, root);
  }

  return {
    async "files: a vault document or an unconfirmed file reaches no laptop, and a sensitive one only with the grant and the device's setting"() {
      for (const sensitive of [false, true])
        for (const keepSensitive of [false, true]) {
          let expected: Array<string> = [];
          const v = await laptop({ sensitive, keepSensitive }, (record) => {
            const passportLike = record.upload(STATEMENT, "transcript");
            const unconfirmed = record.upload("Not said what it is yet.\n");
            const transcript = record.upload(TRANSCRIPT, "transcript");
            const letter = record.upload(LETTER, "letter");
            loosen(record, letter);
            loosen(record, { ...passportLike, id: "none" });
            loosen(record, { ...unconfirmed, id: "none" });
            expected = [letter, ...(sensitive && keepSensitive ? [transcript] : [])]
              .map(({ id }) => pathOf(record, id))
              .toSorted();
          });
          same(v.files(), expected, `sensitive ${sensitive}, kept ${keepSensitive}`);
          equal(v.record.opens.length, expected.length, "nothing else was even asked for");
          for (const path of expected) ok([LETTER, TRANSCRIPT].includes(v.read(path) ?? ""));
          v.daemon.stop();
        }
    },

    async "files: the folder's guide for agents is never uploaded, and names no file or note this laptop may not keep"() {
      for (const keepSensitive of [false, true]) {
        const v = await laptop({ keepSensitive });
        const vaulted = v.record.upload(STATEMENT, "transcript");
        const unconfirmed = v.record.upload("Not said what it is yet.\n");
        const transcript = v.record.upload(TRANSCRIPT, "transcript");
        const letter = v.record.upload(LETTER, "letter");
        const uploads = [vaulted, unconfirmed, transcript, letter];
        const site = v.record.client();
        await v.until(() => site.working(NOTE) !== undefined, "the site to load");
        const last = "01M6AAAAAAAAAAAAAAAAAAAAF2";
        site.create(last, "notes/last.md", `---\nid: ${last}\ntype: Note\ntitle: Last\n---\n`, "normal");
        const guide = () =>
          ["AGENTS.md", "CLAUDE.md", "INDEX.md", "CONTEXT.md"].map((name) => v.read(name) ?? "").join("\n");
        const named = () => uploads.filter(({ sidecar }) => guide().includes(sidecar));
        await v.until(() => guide().includes("notes/last.md"), "the map");
        await v.until(() => v.files().length === (keepSensitive ? 2 : 0), "the files");
        same(named(), keepSensitive ? uploads : [], "a sidecar is named only where the laptop keeps it");
        for (const { id } of uploads) ok(!guide().includes(pathOf(v.record, id)), "a file never is");

        const map = v.read("INDEX.md") ?? "";
        v.write("documents/INDEX (copy).md", map);
        v.write("documents/index.txt", map);
        await v.quiet();
        v.daemon.stop();
        const again = await v.again();
        same(
          [again.record.saves, again.sync.paused()],
          [[], undefined],
          "nor do they count as files waiting",
        );
        for (const name of ["INDEX", "AGENTS", "index.txt"])
          ok(!(await again.says(name)), `doctor lists ${name} as a file`);
        rmSync(join(again.root, "documents/index.txt"));

        again.record.delete(letter.sidecar);
        await again.until(
          () => !guide().includes(letter.sidecar) && again.files().length === (keepSensitive ? 1 : 0),
          "a deleted note to leave the map and its file the folder",
        );
        again.daemon.stop();
      }
    },

    async "files: a selected connection gets a file only through its selected Document note"() {
      const record = new TestRecord();
      record.seed(NOTE, "notes/a.md");
      const [included, left] = [record.upload(TRANSCRIPT, "transcript"), record.upload(LETTER, "letter")];
      const connection = record.asConnection(true);
      record.restrict(connection.id, {
        selection: { notes: [NOTE, included.sidecar], folders: [], types: [] },
      });
      const v = await open(record, connection, { keepSensitive: true });
      same(v.files(), [pathOf(record, included.id)]);
      v.write("mine.pdf", "a new scan");
      await v.quiet();
      same(record.saves, [], "a selected laptop never sends a file");
      ok(await v.says("Upload files on the site."));
      v.daemon.stop();
      record.restrict(connection.id, { selection: { notes: [NOTE], folders: [], types: [] } });
      const again = await v.again();
      same(again.files(), ["mine.pdf"], "the file goes with its note, the person's own stays");
      equal(getFile(record.sql, left.id)?.deletedBy, null);
      again.daemon.stop();
    },

    async "files: one reclassified, or whose note goes, leaves the folder live, and one the person changed stays"() {
      const v = await laptop();
      const [transcript, letter, essay] = [TRANSCRIPT, LETTER, "Essay\n"].map((text) =>
        v.record.upload(text, "other"),
      );
      ok(transcript && letter && essay);
      const [at, beside, edited] = [transcript, letter, essay].map(({ id }) => pathOf(v.record, id));
      ok(at && beside && edited);
      await v.until(() => v.files().length === 3, "the files");
      v.daemon.state.setPause({ reason: "a test pause", at: 0 });
      writeFileSync(join(v.root, edited), "Essay, with my notes on it\n");
      v.record.confirm(transcript.id, "passport");
      v.record.confirm(essay.id, "passport");
      v.record.delete(letter.sidecar);
      await v.until(() => v.files().length === 1, "the files to go, though notes are paused");
      equal(v.read(edited), "Essay, with my notes on it\n");
      same(readdirSync(join(v.root, ".kipi", "incoming")), [], "no copy is left behind");
      v.daemon.stop();
    },

    async "files: access removed takes them off at the next sync, also with file sync off and one moved meanwhile"() {
      let off = false;
      const v = await laptop({ off: () => off });
      const [a, b] = [v.record.upload(TRANSCRIPT, "transcript"), v.record.upload(LETTER, "letter")];
      await v.until(() => v.files().length === 2, "the files");
      v.daemon.stop();
      mkdirSync(join(v.root, "elsewhere"));
      renameSync(join(v.root, pathOf(v.record, a.id)), join(v.root, "elsewhere", "transcript.txt"));
      v.record.restrict(v.connection.id, { sensitive: false });
      off = true;
      const again = await v.again();
      same(again.files(), []);
      equal(getFile(v.record.sql, b.id)?.deletedBy, null, "the record keeps them");
      again.daemon.stop();
    },

    async "files: a laptop that stops keeping sensitive notes drops their files at its next start, online or not"() {
      const v = await laptop();
      const [transcript, letter] = [
        v.record.upload(TRANSCRIPT, "transcript"),
        v.record.upload(LETTER, "letter"),
      ];
      v.write("mine.txt", "a new scan\n");
      await v.until(() => v.files().length === 3 && v.record.saves.length === 1, "the files");
      const placed = v.sync.store.held().find(({ id }) => id === transcript.id);
      ok(placed);
      v.sync.store.hold({ ...placed, place: null, gone: true }); // as a crash right after placing it leaves it
      v.daemon.stop();
      loosen(v.record, letter);
      const offline: FileCloud = {
        list: () => Promise.reject(new Error("offline.")),
        open: () => Promise.reject(new Error("offline.")),
        text: () => Promise.reject(new Error("offline.")),
        save: () => Promise.reject(new Error("offline.")),
      };
      const away = await v.again({ keepSensitive: false, cloud: () => offline });
      same(away.files(), ["mine.txt"], "only the person's own file stays");
      away.daemon.stop();
      const back = await away.again({ cloud: (own) => own });
      await back.until(() => back.files().length === 2, "the normal file to come back");
      same(back.files(), [pathOf(v.record, letter.id), "mine.txt"].toSorted());
      equal(getFile(v.record.sql, transcript.id)?.deletedBy, null, "the record keeps them");
      back.daemon.stop();
    },

    async "files: offline, a document on this laptop is found by its text, with its page, and read by its note"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN), embedder: byWord });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      await v.daemon.embedded();
      v.daemon.stop();
      const copy = offlineCopy(v);
      const search = await said(copy, "search", { text: "birdwatching" });
      const [hit] = search.hits ?? [];
      same([hit?.file, hit?.page, hit?.note?.id], [letter.id, 2, letter.sidecar]);
      equal(search.mode, "hybrid", "its pages are embedded here too");
      const ask = JSON.stringify(await said(copy, "ask", { mode: "context", question: "birdwatching" }));
      ok(ask.includes("weekend birdwatching") && ask.includes("this laptop's copy"), ask);
      const got = JSON.stringify(await said(copy, "get", { ids: [letter.sidecar] }));
      ok(got.includes("weekend birdwatching") && got.includes('"page":2'), got);
      copy.close();
    },

    async "files: a document's text comes only with the document, whoever asks"() {
      for (const sensitive of [false, true])
        for (const keepSensitive of [false, true]) {
          const v = await laptop({ sensitive, keepSensitive, tokenKey: tokenKey(TOKEN) });
          const [vaulted, unconfirmed, transcript, letter] = [
            v.record.upload(STATEMENT, "transcript"),
            v.record.upload("Not said what it is yet.\n"),
            v.record.upload(TRANSCRIPT, "transcript"),
            v.record.upload(LETTER, "letter"),
          ];
          loosen(v.record, letter);
          for (const { id } of [vaulted, unconfirmed, transcript, letter]) v.record.reads(id, PAGES);
          const allowed = [letter, ...(sensitive && keepSensitive ? [transcript] : [])].map(({ id }) => id);
          const what = `sensitive ${sensitive}, kept ${keepSensitive}`;
          await v.until(() => textsOf(v).length === allowed.length, `the texts, ${what}`);
          await v.quiet();
          same(textsOf(v), allowed.toSorted(), what);
          same(v.record.texts.toSorted(), allowed.toSorted(), "nothing else was even asked for");
          const { signal } = new AbortController();
          for (const { id } of [vaulted, unconfirmed, ...(sensitive && keepSensitive ? [] : [transcript])])
            equal(await v.record.cloud(keepSensitive).text(id, signal), undefined, "nor given");
          v.daemon.stop();
        }
    },

    async "files: a document's text leaves with it, from offline answers, the database and the vectors"() {
      const ways: Record<string, (v: Laptop, file: { id: string; sidecar: string }) => void> = {
        "called a passport": (v, { id }) => v.record.confirm(id, "passport"),
        "its note deleted": (v, { sidecar }) => v.record.delete(sidecar),
        "deleted here": (v, { id }) => rmSync(join(v.root, pathOf(v.record, id))),
      };
      for (const [way, leave] of Object.entries(ways)) {
        const v = await laptop({ tokenKey: tokenKey(TOKEN), embedder: byWord });
        const letter = v.record.upload(LETTER, "letter");
        v.record.reads(letter.id, PAGES);
        await v.until(() => textsOf(v).length === 1, "its text");
        await v.daemon.embedded();
        ok(vectorsOf(v).includes(`file:${letter.id}`), way);
        leave(v, letter);
        await v.until(() => textsOf(v).length === 0, `its text to go: ${way}`);
        await v.daemon.embedded();
        ok(!vectorsOf(v).includes(`file:${letter.id}`), `its vectors, ${way}`);
        ok(!onDisk(v).includes("birdwatching"), `nor in what the databases have let go of, ${way}`);
        v.daemon.stop();
        const copy = offlineCopy(v);
        same(await documents(copy, "birdwatching"), [], way);
        copy.close();
      }
    },

    async "files: a document deleted here takes its text with it while the record is out of reach, or notes are paused"() {
      for (const how of ["out of reach", "paused"]) {
        let away = false;
        const v = await laptop({
          tokenKey: tokenKey(TOKEN),
          embedder: byWord,
          cloud: (own) => ({ ...own, list: (signal) => (away ? UNREACHABLE : own).list(signal) }),
        });
        const letter = v.record.upload(LETTER, "letter");
        v.record.reads(letter.id, PAGES);
        await v.until(() => textsOf(v).length === 1, "its text");
        await v.daemon.embedded();
        if (how === "paused") v.daemon.state.setPause({ reason: "a test pause", at: Date.now() });
        else away = true;
        rmSync(join(v.root, pathOf(v.record, letter.id)));
        await v.quiet();
        same(textsOf(v), [], how);
        await v.daemon.embedded();
        ok(!vectorsOf(v).includes(`file:${letter.id}`), `its vectors, ${how}`);
        v.daemon.stop();
      }
    },

    async "files: a document replaced by one nobody can read takes its text with it, and a signed-out daemon can too"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN), embedder: byWord });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      v.daemon.stop();
      const signedOut = await Daemon.start({
        root: v.root,
        deviceId: "laptop",
        connect: () => ({ send: () => {}, close: () => {} }),
        keepSensitive: true,
        embedder: byWord,
      });
      equal(fileTexts(signedOut.state.sql).files().length, 1, "it stays while its document does");
      renameSync(join(v.root, pathOf(v.record, letter.id)), join(v.root, "aside.txt"));
      while (fileTexts(signedOut.state.sql).files().length > 0) await signedOut.nextBatch();
      await signedOut.embedded();
      same([fileTexts(signedOut.state.sql).files(), onDisk(v).includes("birdwatching")], [[], false]);
      signedOut.stop();
      renameSync(join(v.root, "aside.txt"), join(v.root, pathOf(v.record, letter.id)));
      const again = await v.again();
      await again.until(() => textsOf(again).length === 1, "its text again");
      if (process.platform !== "win32") {
        const full = join(v.root, pathOf(v.record, letter.id));
        writeFileSync(full, "x".repeat(LETTER.length));
        utimesSync(full, 1, 1);
        chmodSync(full, 0);
        await again.quiet();
        same(textsOf(again), []);
        chmodSync(full, 0o600);
      }
      again.daemon.stop();
    },

    async "files: a file nobody can read never keeps another document's text here"() {
      if (process.platform === "win32") return; // no mode there keeps a file from its owner
      const v = await laptop({ tokenKey: tokenKey(TOKEN) });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      v.write("locked.txt", "x".repeat(LETTER.length)); // as long as the document, so it could be it
      chmodSync(join(v.root, "locked.txt"), 0);
      rmSync(join(v.root, pathOf(v.record, letter.id)));
      await v.quiet();
      same(textsOf(v), []);
      const asked = v.record.texts.length;
      v.record.reads(letter.id, ["Read again: birdwatching."]);
      await v.quiet();
      same(
        [textsOf(v), v.record.texts.length],
        [[], asked],
        "nor comes again for a document that isn't there",
      );
      ok(
        v.sync.store.held().some(({ id }) => id === letter.id),
        "it may be the one that can't be read",
      );
      chmodSync(join(v.root, "locked.txt"), 0o600);
      writeFileSync(join(v.root, "locked.txt"), LETTER);
      await v.until(() => textsOf(v).length === 1, "its text, once it proves to be the document");
      v.daemon.stop();
    },

    async "files: kipi files off never works through a .kipi folder that is a link"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN) });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      v.daemon.stop();
      const away = join(folder("kipi-away-"), "meta");
      renameSync(join(v.root, ".kipi"), away);
      symlinkSync(away, join(v.root, ".kipi"), "junction");
      throws(() => closeOffline(v.root), /symlink/);
      throws(() => forgetDocuments(v.config, v.root), /symlink/);
      ok(existsSync(join(away, "documents-open")), "nothing there was touched");
    },

    async "files: a file that never stops growing never keeps a deleted document's text here"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN), settleMs: 1 });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      rmSync(join(v.root, pathOf(v.record, letter.id)));
      for (let size = 1; textsOf(v).length > 0; size++) {
        v.write("growing.txt", "x".repeat(LETTER.length + size));
        v.sync.wake();
        await v.sync.nextPass();
      }
      v.daemon.stop();
    },

    async "files: a document deleted while nothing ran takes its text with it at the next start, out of reach or not"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN) });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      v.daemon.stop();
      rmSync(join(v.root, pathOf(v.record, letter.id)));
      const daemon = await Daemon.start({
        root: v.root,
        deviceId: "laptop",
        connect: () => ({ send: () => {}, close: () => {} }),
        keepSensitive: true,
        files: { cloud: UNREACHABLE, settleMs: 0 },
      });
      await daemon.files?.nextPass();
      same(fileTexts(daemon.state.sql).files(), []);
      daemon.stop();
    },

    async "files: a full disk that holds on to a document's text never holds on to the document"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN) });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      const { sql } = v.daemon.state;
      sql.all(
        "CREATE TRIGGER full BEFORE DELETE ON file_texts BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END",
      );
      v.record.confirm(letter.id, "passport");
      await v.until(() => v.files().length === 0, "the document to go");
      const copy = offlineCopy(v);
      same(await documents(copy, "birdwatching"), [], "nor is its text found meanwhile");
      copy.close();
      await v.quiet();
      ok(await v.says("text couldn't be taken away: database or disk is full"));
      sql.all("DROP TRIGGER full");
      await v.quiet();
      same(textsOf(v), [], "and the text once there is room");
      v.daemon.stop();
    },

    async "files: a full disk never holds up withdrawals, a start, or the vectors of a text that did go"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN), embedder: byWord });
      const [letter, ...others] = [LETTER, TRANSCRIPT, "Another letter.\n"].map((text) =>
        v.record.upload(text, "letter"),
      );
      ok(letter);
      for (const { id } of [letter, ...others]) v.record.reads(id, PAGES);
      v.write("mine.txt", "a new scan\n");
      await v.until(() => textsOf(v).length === 3 && v.record.saves.length === 1, "the texts");
      await v.daemon.embedded();
      v.daemon.state.sql.all(full("seen_files"));
      rmSync(join(v.root, "mine.txt"));
      v.record.confirm(letter.id, "passport");
      await v.until(() => v.read(pathOf(v.record, letter.id)) === undefined, "the passport to go");
      v.daemon.state.sql.all("DROP TRIGGER full");
      await v.until(() => textsOf(v).length === 2, "its text to go too");

      const last = textsOf(v).at(-1);
      v.daemon.state.sql.all(full("file_texts", `OLD.id = '${last}'`));
      v.daemon.stop();
      const off = await v.again({ off: () => true });
      ok(off.read("notes/a.md") !== undefined, "notes sync all the same");
      equal(textsOf(off).length, 2, "all of them go, or none");
      off.daemon.state.sql.all("DROP TRIGGER full");
      await off.quiet();
      await off.daemon.embedded();
      same([textsOf(off), vectorsOf(off).filter((owner) => owner.startsWith("file:"))], [[], []]);
      off.daemon.stop();
    },

    async "files: a document deleted out of reach takes its text though another file is still being written"() {
      let away = false;
      const v = await laptop({
        tokenKey: tokenKey(TOKEN),
        cloud: (own) => ({ ...own, list: (signal) => (away ? UNREACHABLE : own).list(signal) }),
      });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      away = true;
      rmSync(join(v.root, pathOf(v.record, letter.id)));
      v.write("new.pdf", "still being written");
      v.write("emptied.pdf", "started");
      truncateSync(join(v.root, "emptied.pdf"), 0);
      const copy = offlineCopy(v);
      same(await documents(copy, "birdwatching"), [], "not found, whatever the daemon has got to");
      copy.close();
      await v.quiet();
      same(textsOf(v), []);
      v.daemon.stop();
    },

    async "files: a document replaced, emptied or out of the way while nothing runs is never quoted, and breaks no other answer"() {
      const ways: Record<string, (full: string) => void> = {
        "as long as it was": (full) => {
          writeFileSync(full, "x".repeat(LETTER.length));
          utimesSync(full, 1, 1);
        },
        empty: (full) => writeFileSync(full, ""),
        "its folder a link out of here": (full) => {
          const away = join(folder("kipi-away-"), "files");
          renameSync(dirname(full), away);
          symlinkSync(away, dirname(full), "junction");
        },
        "a link to nothing": (full) => {
          rmSync(full);
          symlinkSync("nowhere", full);
        },
        "its folder a file": (full) => {
          rmSync(dirname(full), { recursive: true });
          writeFileSync(dirname(full), "a file now");
        },
      };
      for (const [way, change] of Object.entries(ways)) {
        const v = await laptop({ tokenKey: tokenKey(TOKEN), embedder: byWord });
        const letter = v.record.upload(LETTER, "letter");
        v.record.reads(letter.id, PAGES);
        await v.until(() => textsOf(v).length === 1, "its text");
        await v.daemon.embedded();
        v.daemon.stop();
        const copy = offlineCopy(v);
        same(await documents(copy, "birdwatching"), [letter.id], way);
        change(join(v.root, pathOf(v.record, letter.id)));
        same(await documents(copy, "birdwatching"), [], way);
        const notes = await said(copy, "get", { ids: [NOTE] });
        ok(notes, "notes answer all the same");
        copy.close();
        const again = await v.again();
        await again.quiet();
        same(textsOf(again), [], `and its text goes, ${way}`);
        await again.daemon.embedded();
        ok(!vectorsOf(again).includes(`file:${letter.id}`), `with its vectors, ${way}`);
        again.daemon.stop();
      }
    },

    async "files: the person's own upload, called a passport on a full disk, stays theirs and is no longer searched"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN) });
      v.write("letter.txt", LETTER);
      await v.until(() => v.record.saves.length === 1, "the upload");
      const [held] = v.sync.store.held();
      ok(held);
      v.record.confirm(held.id, "letter");
      v.record.reads(held.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      const copy = offlineCopy(v);
      same(await documents(copy, "birdwatching"), [held.id]);
      const { sql } = v.daemon.state;
      sql.all(full("file_texts"));
      v.record.confirm(held.id, "passport");
      await v.quiet();
      equal(v.read("letter.txt"), LETTER, "their own file stays");
      same(await documents(copy, "birdwatching"), [], "though its text couldn't be deleted");
      sql.all("DROP TRIGGER full");
      await v.quiet();
      same(textsOf(v), []);
      copy.close();
      v.daemon.stop();
    },

    async "files: a document still being embedded is found by its words, and never costs the notes their meaning"() {
      const gate = Promise.withResolvers<void>();
      const batches: Array<number> = [];
      const v = await laptop({
        tokenKey: tokenKey(TOKEN),
        embedder: {
          async embed(texts) {
            const pages = texts.filter((text) => text.includes("birdwatching")).length;
            if (pages > 0) {
              batches.push(texts.length);
              if (batches.length === 2) await gate.promise;
            }
            return byWord.embed(texts);
          },
        },
      });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(
        letter.id,
        Array.from({ length: 10 }, (_, i) => `Page ${i}: weekend birdwatching.`),
      );
      await v.until(() => batches.length === 2, "the second batch to start");
      const copy = offlineCopy(v);
      equal((await said(copy, "search", { text: "start" })).mode, "hybrid", "notes keep their meaning");
      same(await documents(copy, "birdwatching"), [letter.id], "the document has its words");
      v.record.seed("01M6AAAAAAAAAAAAAAAAAAAAF3", "notes/later.md", "one more birdwatching note\n");
      v.record.site({ op: "move", noteId: NOTE, baseRev: 1, path: "notes/moved.md" });
      await v.until(() => v.read("notes/later.md") !== undefined, "a note made meanwhile");
      gate.resolve();
      await v.daemon.embedded();
      same(batches, [4, 4, 1, 2], "a few pages at a time, and the note before the pages left");
      copy.close();
      v.daemon.stop();
    },

    async "files: a document moved here while the record is out of reach is found again once it settles, well before the retry"() {
      let away = false;
      const v = await laptop({
        tokenKey: tokenKey(TOKEN),
        cloud: (own) => ({ ...own, list: (signal) => (away ? UNREACHABLE : own).list(signal) }),
      });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      away = true;
      const copy = offlineCopy(v);
      renameSync(join(v.root, pathOf(v.record, letter.id)), join(v.root, "moved.txt"));
      await v.until(() => v.sync.store.held()[0]?.path === "moved.txt", "the move to be seen");
      same(await documents(copy, "birdwatching"), [letter.id]);
      copy.close();
      v.daemon.stop();
    },

    async "files: a file that never settles never puts off asking the record again, with a text here or without"() {
      for (const read of [true, false]) {
        let away = false;
        const v = await laptop({
          settleMs: 1,
          retryMs: 20,
          // Nothing tells the daemon of a change, so only file sync's own timers are left to ask the record.
          sweepMs: 60_000,
          watch: () => ({ close: () => {}, on: () => {} }),
          cloud: (own) => ({ ...own, list: (signal) => (away ? UNREACHABLE : own).list(signal) }),
        });
        const letter = v.record.upload(LETTER, "letter");
        if (read) v.record.reads(letter.id, PAGES);
        await v.until(() => v.files().length === 1 && textsOf(v).length === (read ? 1 : 0), "the document");
        let size = 0;
        const grow = () => v.write("growing.txt", "x".repeat(++size));
        grow();
        v.sync.wake();
        await v.sync.nextPass();
        away = true;
        v.record.confirm(letter.id, "passport");
        // The record's notices come and go while it can't be asked, so only the retry is left to ask it.
        for (let pass = 0; pass < 4; pass++) {
          grow();
          await v.sync.nextPass();
        }
        away = false;
        while (v.read(pathOf(v.record, letter.id)) !== undefined) {
          grow();
          await v.sync.nextPass();
        }
        same(textsOf(v), []);
        v.daemon.stop();
      }
    },

    async "files: kipi doctor counts a document's pages, and says keyword-only only while a note waits"() {
      const gate = Promise.withResolvers<boolean>();
      const v = await laptop({
        tokenKey: tokenKey(TOKEN),
        embedder: { ...byWord, prepare: () => gate.promise },
      });
      const letter = v.record.upload(LETTER, "letter");
      const all = v.record.liveCount() + PAGES.length;
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      ok(await v.says(`0 of ${all} chunks embedded`));
      gate.resolve(true);
      await v.daemon.embedded();
      ok(await v.says(`${all} of ${all} chunks embedded`));
      v.daemon.stop();
      ok(stillToEmbed(true, 5).includes("keyword-only"));
      ok(!stillToEmbed(false, 2).includes("keyword-only") && stillToEmbed(false, 2) !== "");
      equal(stillToEmbed(false, 0), "");
    },

    async "files: kipi files off with no daemon closes documents until one has synced, though files are on again"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN), embedder: byWord });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      await v.daemon.embedded();
      v.daemon.stop();
      const home = folder("kipi-home-");
      const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, XDG_CONFIG_HOME: home };
      const config = configDir(env, process.platform, home);
      saveConfig(config, { deviceId: "laptop", vault: v.root, server: "https://kipi.test", token: TOKEN });
      for (const turn of ["off", "on"]) {
        const run = Bun.spawnSync([process.execPath, "src/main.ts", "files", turn], {
          cwd: join(import.meta.dirname, ".."),
          env,
        });
        equal(run.exitCode, 0, run.stderr.toString());
        equal(readConfig(config)?.files, turn === "off" ? false : undefined, "in this home, no other");
        ok(!onDisk(v).includes("birdwatching"), "the text is off this laptop at once");
        ok(!vectorsOf(v).includes(`file:${letter.id}`), "and its vectors");
      }
      const copy = offlineCopy(v);
      same(await documents(copy, "birdwatching"), []);
      const again = await v.again();
      await again.quiet();
      same(await documents(copy, "birdwatching"), [letter.id], "back once the record has said so");
      copy.close();
      again.daemon.stop();
    },

    async "files: turning files or sensitive notes off takes the texts away, before the record can be reached"() {
      for (const keepSensitive of [true, false]) {
        const v = await laptop({ tokenKey: tokenKey(TOKEN) });
        const letter = v.record.upload(LETTER, "letter");
        v.record.reads(letter.id, PAGES);
        await v.until(() => textsOf(v).length === 1, "its text");
        v.daemon.stop();
        const away = offlineCopy(v, keepSensitive);
        const noFiles = offlineCopy(v, true, false);
        same(await documents(noFiles, "birdwatching"), [], "files off, before the daemon runs again");
        noFiles.close();
        same(await documents(away, "birdwatching"), keepSensitive ? [letter.id] : []);
        away.close();
        const again = await v.again({
          keepSensitive,
          cloud: () => UNREACHABLE,
          off: () => keepSensitive,
        });
        same(textsOf(again), [], keepSensitive ? "files off" : "sensitive off");
        ok(!onDisk(again).includes("birdwatching"), "nor in what the database has let go of");
        again.daemon.stop();
      }
    },

    async "files: a new reading of a document replaces the old one, and a restart asks for nothing again"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN) });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      v.daemon.stop();
      const again = await v.again();
      equal(v.record.texts.length, 1, "the text was here already");
      const before = fileTexts(again.daemon.state.sql).file(letter.id)?.text.reading;
      v.record.reads(letter.id, ["Now it says orienteering."]);
      await again.until(() => {
        const now = fileTexts(again.daemon.state.sql).file(letter.id)?.text.reading;
        return now !== undefined && now !== before;
      }, "the new reading");
      again.daemon.stop();
      const copy = offlineCopy(again);
      same(await documents(copy, "birdwatching"), [], "the old text is gone");
      same(await documents(copy, "orienteering"), [letter.id], "once");
      copy.close();
    },

    async "files: a text that fails, or changes on its way, is left out whole and tried again"() {
      let answer: "fails" | "older" | "right" = "fails";
      const v = await laptop({
        tokenKey: tokenKey(TOKEN),
        cloud: (own) => ({
          ...own,
          async text(id, signal) {
            if (answer === "fails") throw new Error("the connection closed.");
            const got = await own.text(id, signal);
            return got && answer === "older" ? { ...got, reading: "an older one" } : got;
          },
        }),
      });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => v.files().length === 1, "the document itself");
      await v.quiet();
      ok(await v.says("couldn't be downloaded for offline search"));
      answer = "older";
      await v.quiet();
      same(textsOf(v), [], "nor one the list didn't promise");
      answer = "right";
      await v.quiet();
      same(textsOf(v), [letter.id]);
      ok(!(await v.says("couldn't be downloaded")));
      v.daemon.stop();
    },

    async "files: offline, a document isn't found once its note has left the copy, or where sensitive ones aren't kept"() {
      const v = await laptop({ tokenKey: tokenKey(TOKEN) });
      const letter = v.record.upload(LETTER, "letter");
      v.record.reads(letter.id, PAGES);
      await v.until(() => textsOf(v).length === 1, "its text");
      // The person may make a document's note normal. The document is as sensitive as it was.
      v.daemon.state.sql.all("UPDATE sync_remote SET class = 'normal' WHERE noteId = ?", letter.sidecar);
      for (const keeps of [true, false]) {
        const loosened = offlineCopy(v, keeps);
        same(await documents(loosened, "birdwatching"), keeps ? [letter.id] : [], `kept ${keeps}`);
        loosened.close();
      }
      v.daemon.state.sql.all("DELETE FROM sync_remote WHERE noteId = ?", letter.sidecar);
      const copy = offlineCopy(v);
      same(await documents(copy, "birdwatching"), []);
      copy.close();
      v.daemon.stop();
    },

    async "files: one saved in the folder is uploaded once, unclassified, and stays the person's own"() {
      const v = await laptop();
      v.write("documents/statement.txt", STATEMENT);
      await v.until(() => v.record.saves.length === 1, "the upload");
      await v.quiet();
      same(v.record.saves, ["statement.txt"]);
      same(inRecord(v.record), [{ class: "vault" }], "the checks hold it as on the site");
      const [proposals] = v.record.sql.all<{ n: number }>("SELECT count(*) AS n FROM proposals");
      equal(proposals?.n, 0, "a save in the folder isn't an agent's proposal");
      v.write("documents/copy of it.txt", STATEMENT);
      renameSync(join(v.root, "documents/statement.txt"), join(v.root, "documents/renamed.txt"));
      await v.quiet();
      v.daemon.stop();
      const again = await v.again();
      same(again.files(), ["documents/copy of it.txt", "documents/renamed.txt"]);
      same(v.record.saves, ["statement.txt"], "a rename, a copy and a restart send nothing again");
      again.daemon.stop();
    },

    async "files: an upload whose answer was lost is sent again and stays one file"() {
      let lose = true;
      const v = await laptop({
        cloud: (own) => ({
          ...own,
          save: async (file, signal) => {
            const saved = await own.save(file, signal);
            if (!lose) return saved;
            lose = false;
            throw new Error("connection reset.");
          },
        }),
      });
      v.write("letter.txt", LETTER);
      await v.until(() => !lose, "the lost answer");
      ok(await v.says("letter.txt: not synced: it couldn't be uploaded: connection reset."));
      await v.quiet();
      same([v.record.saves.length, inRecord(v.record).length], [2, 1]);
      ok(!(await v.says("letter.txt")));
      v.daemon.stop();
    },

    async "files: one the person confirms after uploading it from here isn't downloaded beside the original"() {
      const v = await laptop();
      v.write("transcript.txt", TRANSCRIPT);
      await v.until(() => inRecord(v.record).length === 1, "the upload");
      const [file] = v.record.sql.all<{ sha256: string }>("SELECT sha256 FROM files");
      ok(file);
      v.record.confirm(file.sha256, "transcript");
      await v.quiet();
      same([v.files(), v.record.opens], [["transcript.txt"], []]);
      v.record.confirm(file.sha256, "passport");
      await v.quiet();
      equal(v.read("transcript.txt"), TRANSCRIPT, "never removed for turning out to be a vault document");
      const [note] = v.record.sql.all<{ id: string }>("SELECT id FROM notes WHERE type = 'Document'");
      ok(note);
      v.record.delete(note.id);
      await v.quiet();
      same(
        [v.read("transcript.txt"), v.record.saves.length],
        [TRANSCRIPT, 1],
        "nor sent back once deleted there",
      );
      v.daemon.stop();
    },

    async "files: an edit is a new upload, a delete here deletes nothing there, and neither comes back unasked"() {
      const v = await laptop();
      const [a, b] = [v.record.upload(TRANSCRIPT, "transcript"), v.record.upload(LETTER, "letter")];
      const [at, beside] = [pathOf(v.record, a.id), pathOf(v.record, b.id)];
      await v.until(() => v.files().length === 2, "the files");
      writeFileSync(join(v.root, at), `${TRANSCRIPT}Corrected.\n`);
      rmSync(join(v.root, beside));
      await v.until(() => inRecord(v.record).length === 3, "the edit to upload");
      await v.quiet();
      same(
        inRecord(v.record).map((file) => file.class),
        ["sensitive", "sensitive", "unclassified"],
      );
      v.daemon.stop();
      const again = await v.again();
      same(again.files(), [at], "not downloaded again on a restart");
      ok(await again.says("Still in your record, though deleted or changed here: 2 files."));
      again.sync.fetchAgain();
      await again.until(() => again.read(beside) === LETTER, "the deleted file to come back");
      await again.quiet();
      equal(again.read(at), `${TRANSCRIPT}Corrected.\n`, "never written over the person's edit");
      ok(await again.says("something else here has this name"));
      again.daemon.stop();
    },

    async "files: a file follows its note's move, and one the person moved stays where they put it"() {
      const v = await laptop();
      const [a, b] = [v.record.upload(TRANSCRIPT, "transcript"), v.record.upload(LETTER, "letter")];
      await v.until(() => v.files().length === 2, "the files");
      mkdirSync(join(v.root, "mine"));
      renameSync(join(v.root, pathOf(v.record, b.id)), join(v.root, "mine/letter.txt"));
      await v.quiet();
      v.record.move(a.sidecar, "documents/transcript.md");
      v.record.move(b.sidecar, "documents/letter.md");
      await v.until(() => v.read(pathOf(v.record, a.id)) === TRANSCRIPT, "the file to follow");
      await v.quiet();
      same(v.files(), [pathOf(v.record, a.id), "mine/letter.txt"].toSorted());
      ok(pathOf(v.record, a.id).startsWith("documents/files/"));
      same([v.record.saves, v.record.opens.length], [[], 2]);
      v.daemon.stop();
    },

    async "files: a corrupted download is refused and tried again"() {
      let corrupt = true;
      const v = await laptop({
        cloud: (own) => ({
          ...own,
          open: async (id, signal) => {
            const got = await own.open(id, signal);
            return got && corrupt
              ? { ...got, bytes: got.bytes.map((byte, i) => (i === 3 ? byte ^ 1 : byte)) }
              : got;
          },
        }),
      });
      const { id } = v.record.upload(TRANSCRIPT, "transcript");
      await v.until(() => v.record.opens.length > 0, "the download");
      await v.quiet();
      same(v.files(), []);
      ok(await v.says("didn't match its checksum"));
      corrupt = false;
      await v.quiet();
      equal(v.read(pathOf(v.record, id)), TRANSCRIPT);
      ok(!(await v.says("checksum")));
      v.daemon.stop();
    },

    async "files: an interruption leaves no partial file, and the next start finishes"() {
      const started = Promise.withResolvers<void>();
      const v = await laptop({
        cloud: (own) => ({
          ...own,
          open: (_id, signal) =>
            new Promise((_, reject) => {
              signal.addEventListener("abort", () => reject(new Error("cut")));
              started.resolve();
            }),
        }),
      });
      const { id } = v.record.upload(TRANSCRIPT, "transcript");
      await started.promise;
      v.daemon.stop();
      same(v.files(), []);
      writeFileSync(join(v.root, ".kipi", "incoming", "0123456789abcdef"), TRANSCRIPT.slice(0, 9));
      let steps = 0;
      const crashing = await v.again({
        cloud: (own) => own,
        disk: {
          step: (step) => {
            if (step === "temp" && steps++ === 0) throw new Error("the disk is full.");
          },
        },
      });
      same(readdirSync(join(v.root, ".kipi", "incoming")), [], "what a crash left is cleared");
      await crashing.quiet();
      equal(crashing.read(pathOf(v.record, id)), TRANSCRIPT);
      crashing.daemon.stop();
    },

    async "files: a crash right after placing one never leaves it taken for the person's own"() {
      const v = await laptop();
      const { id } = v.record.upload(TRANSCRIPT, "transcript");
      await v.until(() => v.files().length === 1, "the file");
      await v.quiet();
      v.daemon.stop();
      const again = await v.again({ off: () => true });
      const [placed] = again.sync.store.held();
      ok(placed);
      again.sync.store.hold({ ...placed, place: null, gone: true });
      again.daemon.stop();
      v.record.confirm(id, "passport");
      const later = await v.again();
      same([later.files(), v.record.saves], [[], []]);
      later.daemon.stop();
    },

    async "files: a name something else here has is never written over, and the same bytes there are taken as it"() {
      let same1 = "";
      let other = "";
      const v = await laptop({}, (record, root) => {
        same1 = pathOf(record, record.upload(TRANSCRIPT, "transcript").id);
        other = pathOf(record, record.upload(LETTER, "letter").id);
        mkdirSync(dirname(join(root, other)), { recursive: true });
        writeFileSync(join(root, same1), TRANSCRIPT);
        writeFileSync(join(root, other), LETTER.replace("Nadia", "NADIA"));
      });
      equal(v.read(other), LETTER.replace("Nadia", "NADIA"));
      ok(await v.says(`${other}: not synced: something else here has this name`));
      equal(v.record.opens.length, 2, "compared once, not on every pass");
      ok(await v.says("Files paused: 1 file in this folder from before file sync"));
      v.daemon.stop();
    },

    async "files: ones here before the first sync wait for the person, who can upload them or keep them here"() {
      for (const undo of [false, true]) {
        const v = await laptop({}, (_, root) => {
          for (const name of ["a.txt", "b.txt"]) writeFileSync(join(root, name), `${name}\n`);
        });
        same(v.record.saves, []);
        ok(await v.says("Files paused: 2 files in this folder from before file sync"));
        await v.daemon.resume({ undo });
        await v.quiet();
        same(new Set<string>(v.record.saves), new Set(undo ? [] : ["a.txt", "b.txt"]));
        equal(v.sync.paused(), undefined);
        renameSync(join(v.root, "a.txt"), join(v.root, "c.txt"));
        writeFileSync(join(v.root, "b.txt"), "b, edited\n");
        v.write("new.txt", "new\n");
        await v.until(() => v.record.saves.includes("new.txt"), "a new file to go up on its own");
        await v.quiet();
        equal(v.record.saves.length, undo ? 1 : 4, "a kept file stays kept, renamed or edited");
        equal(await v.says("2 files kept on this laptop only"), undo);
        v.daemon.stop();
      }
    },

    async "files: many at once pause uploads alone"() {
      const v = await laptop();
      for (let i = 0; i < 6; i++) v.write(`scans/${i}.txt`, `scan ${i}\n`);
      await v.until(() => v.sync.paused() !== undefined, "the pause");
      same(v.record.saves, []);
      equal(v.daemon.paused(), undefined, "notes keep syncing");
      const { id } = v.record.upload(TRANSCRIPT, "transcript");
      await v.until(() => v.read(pathOf(v.record, id)) === TRANSCRIPT, "downloads keep coming");
      await v.daemon.resume();
      await v.until(() => v.record.saves.length === 6, "the uploads");
      v.daemon.stop();
    },

    async "files: temporary, hidden, empty, oversized and still-growing files and symlinks stay here, and doctor says why"() {
      const outside = join(folder("kipi-outside-"), "secret.txt");
      writeFileSync(outside, "not yours\n");
      const v = await laptop();
      const names = [
        ".DS_Store",
        "~$cv.docx",
        "movie.mp4.part",
        "x.pdf.download/x.pdf",
        "old.txt~",
        ".git/config",
      ];
      for (const name of names) v.write(name, "x\n");
      v.write("empty.pdf", "");
      v.write("big.bin", "x");
      truncateSync(join(v.root, "big.bin"), 25 * 1024 * 1024 + 1);
      v.write("okf-base.yaml", "types: {}\n");
      symlinkSync(outside, join(v.root, "link.txt"));
      symlinkSync(dirname(outside), join(v.root, "linked"));
      let size = 0;
      v.write("growing.txt", "");
      for (let pass = 0; pass < 6; pass++) {
        size += 1;
        writeFileSync(join(v.root, "growing.txt"), "x".repeat(size));
        const passed = v.sync.nextPass();
        v.sync.wake();
        await passed;
      }
      ok(size === 6 && !v.record.saves.includes("growing.txt"), "not sent while it grows");
      await v.until(() => v.record.saves.length > 0, "it to go once it stops");
      await v.quiet();
      same(v.record.saves, ["growing.txt"]);
      for (const text of [
        "empty.pdf: not uploaded: it's empty.",
        "big.bin: not uploaded: it's larger than the 25 MB a file can be.",
        "okf-base.yaml: not uploaded: your record keeps its own copy of this.",
        "link.txt: not uploaded: symlinks and special files aren't followed.",
        "linked: not uploaded: symlinks and special files aren't followed.",
        "5 files skipped: hidden or temporary.",
      ])
        ok(await v.says(text), text);
      v.daemon.stop();
      v.write("waiting.txt", "saved while the daemon was off\n");
      ok(await v.says("1 file waiting to upload: waiting.txt."));
    },

    async "files: a file the record refuses is reported and not sent again until the person asks"() {
      const v = await laptop();
      setBilling(v.record.sql, true);
      v.record.sql.all("UPDATE files SET bytes = bytes");
      v.record.upload(LETTER, "letter");
      v.record.sql.all("UPDATE files SET bytes = ?", 200 * 1024 * 1024);
      v.write("mine.txt", "one more\n");
      await v.until(() => v.record.saves.length === 1, "the upload");
      await v.quiet();
      equal(v.record.saves.length, 1);
      ok(await v.says("mine.txt: not synced: Your free plan holds 200 MB of files"));
      setBilling(v.record.sql, false);
      await v.daemon.resume();
      await v.quiet();
      same([v.record.saves.length, inRecord(v.record).length], [2, 2]);
      v.daemon.stop();
    },

    async "files: switched off, nothing goes either way; past the size a laptop keeps, the rest stays in the record"() {
      let off = true;
      const v = await laptop({ off: () => off, maxCopyBytes: TRANSCRIPT.length + 1 });
      v.record.upload(LETTER, "letter");
      const { id } = v.record.upload(TRANSCRIPT, "transcript");
      v.write("mine.txt", "mine\n");
      await v.quiet();
      same([v.files(), v.record.saves], [["mine.txt"], []]);
      off = false;
      await v.quiet();
      same(v.files(), ["mine.txt", pathOf(v.record, id)].toSorted(), "the newest first");
      ok(await v.says("a laptop keeps"));
      v.daemon.stop();
    },

    async "files: deleting the folder deletes nothing in the record, and repair downloads them again"() {
      const v = await laptop();
      const { id } = v.record.upload(TRANSCRIPT, "transcript");
      await v.until(() => v.files().length === 1, "the file");
      rmSync(v.root, { recursive: true, force: true });
      v.sync.wake();
      ok(v.daemon.paused());
      await v.daemon.repair();
      await v.until(() => v.read(pathOf(v.record, id)) === TRANSCRIPT, "the file to come back");
      equal(getFile(v.record.sql, id)?.deletedBy, null);
      v.daemon.stop();
    },

    async "files: the client sends its token and the device's setting, follows no redirect and reads a refusal"() {
      const id = "a".repeat(64);
      const asked: Array<string> = [];
      let answer: () => Response | Promise<Response> = refusing;
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          const url = new URL(request.url);
          const { headers } = request;
          asked.push(
            [
              request.method,
              url.pathname + url.search,
              headers.get("authorization"),
              headers.get("x-file-name"),
            ].join(" "),
          );
          return answer();
        },
      });
      const { signal } = new AbortController();
      const cloud = fileCloud(`http://localhost:${server.port}`, "brn_1_x", true);
      same(await cloud.list(signal), { files: [], refused: "Upload files on the site." });
      answer = () => new Response("gone", { status: 404 });
      equal(await cloud.open(id, signal), undefined);
      await rejects(cloud.list(signal), /doesn't sync files yet/);
      answer = () => Response.json({ error: "That file is empty." }, { status: 400 });
      await rejects(cloud.save({ bytes: new Uint8Array(1), name: "Résumé.pdf" }, signal), Refused);
      answer = () => Response.redirect("https://elsewhere.invalid/");
      await rejects(cloud.list(signal));
      answer = () => Response.json({ files: [{ id: "../x", path: "a", bytes: 1, class: "normal" }] });
      await rejects(cloud.list(signal));
      same(asked.slice(0, 2), [
        "GET /cli/files?sensitive=1 Bearer brn_1_x ",
        `GET /cli/files/${id}?sensitive=1 Bearer brn_1_x `,
      ]);
      equal(asked[3], "POST /cli/files?sensitive=1 Bearer brn_1_x R%C3%A9sum%C3%A9.pdf");
      await rejects(fileCloud("http://kipi.example", "brn_1_x", false).list(signal), /isn't https/);
      await server.stop(true);
    },
  };
}
