import { constants, lstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";

import { MANIFEST, MAX_UPLOAD_BYTES } from "@kipi/base";
import type { LaptopFile, ReadFile, Sql } from "@kipi/base";

import {
  clearIncoming,
  holds,
  inVault,
  moveFile,
  placeFile,
  removeFile,
  sha256Of,
  walkVault,
} from "./disk.ts";
import type { Disk } from "./disk.ts";
import { codeOf } from "./errors.ts";
import { Refused } from "./file-cloud.ts";
import type { FileCloud, Listed } from "./file-cloud.ts";
import { fileStore } from "./file-store.ts";
import type { FileStore, HeldFile, Issue, SeenFile } from "./file-store.ts";
import {
  closeDocuments,
  fileTexts,
  isRead,
  isTaken,
  openDocuments,
  plainFile,
  searchable,
} from "./file-texts.ts";
import { isGuide } from "./folder-guide.ts";
import { isMarkdown, isMassChange, isTemporary, unplaceable } from "./guards.ts";

const SETTLE_MS = 5_000;
const RETRY_MS = [60_000, 30 * 60_000] as const;
const DOWNLOADS_AT_ONCE = 3;
const UPLOADS_AT_ONCE = 2;
const MAX_COPY_BYTES = 2 * 1024 ** 3;

const MB = 1024 * 1024;

/** In place of a digest: a file Kipi wrote for agents (folder-guide.ts), renamed. It is never the person's to upload. */
const GUIDE = "guide";
const GUIDE_BYTES = 512;

export interface FileSyncOptions {
  readonly cloud: FileCloud;
  /** The person's switch, read again on each pass. */
  readonly enabled?: () => boolean;
  readonly settleMs?: number;
  /** How long after the first failure to ask again. */
  readonly retryMs?: number;
  readonly maxCopyBytes?: number;
}

interface Host {
  readonly disk: Disk;
  readonly keepsSensitive: boolean;
  /** The state database now: a repair of a deleted folder opens a new one. */
  sql(): Sql;
  isGone(): boolean;
  isPaused(): boolean;
  notes(): number;
  /** The texts of these files came, changed or went. */
  textsChanged(ids: ReadonlyArray<string>): void;
}

type Judged =
  | { readonly kind: "file"; readonly size: number; readonly mtimeMs: number }
  | { readonly kind: "quiet" }
  | { readonly kind: "skip"; readonly why: string; readonly fix: boolean };

const skip = (why: string, fix: boolean): Judged => ({ kind: "skip", why, fix });

/** Whether a file in the folder is one to upload, from its name and size alone. A symlink is never followed. */
function judge(disk: Disk, path: string): Judged {
  if (isMarkdown(path) || isTemporary(path)) return { kind: "quiet" };
  if (path === MANIFEST) return skip("your record keeps its own copy of this", false);
  if (!inVault(disk, path)) return skip("its name or folder can't be in a record", true);
  let stat;
  try {
    stat = lstatSync(join(disk.root, path));
  } catch {
    return { kind: "quiet" };
  }
  if (!stat.isFile()) return skip("symlinks and special files aren't followed", true);
  if (stat.size === 0) return skip("it's empty", false);
  if (stat.size > MAX_UPLOAD_BYTES)
    return skip(`it's larger than the ${MAX_UPLOAD_BYTES / MB} MB a file can be`, true);
  return { kind: "file", size: stat.size, mtimeMs: stat.mtimeMs };
}

/** The file's bytes, or nothing when it went, became something else or changed while it was read. */
async function readStill(
  disk: Disk,
  path: string,
): Promise<{ bytes: Uint8Array; mtimeMs: number } | undefined> {
  if (!inVault(disk, path)) return undefined;
  // Windows has neither flag, which counts as 0 here: there the check of what was opened is what holds.
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let file;
  try {
    file = await open(join(disk.root, path), flags);
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ELOOP") return undefined;
    throw error;
  }
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > MAX_UPLOAD_BYTES) return undefined;
    const bytes = new Uint8Array(await file.readFile());
    const after = await file.stat();
    const still = before.size === after.size && before.mtimeMs === after.mtimeMs;
    return still && bytes.length === after.size ? { bytes, mtimeMs: after.mtimeMs } : undefined;
  } finally {
    await file.close();
  }
}

async function eachOf<T>(items: ReadonlyArray<T>, atOnce: number, work: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (const item of queue) await work(item);
    }),
  );
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

class Stopped extends Error {}

interface Found {
  readonly path: string;
  readonly sha256: string;
}

export class FileSync {
  readonly #host: Host;
  readonly #options: FileSyncOptions;
  readonly #abort = new AbortController();
  #running = false;
  #again = false;
  #local = false;
  #retryAt = 0;
  #reached = true;
  #listed: Listed | undefined;
  #stale = true;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #retryMs: number = RETRY_MS[0];
  #sql: Sql | undefined;
  #store: FileStore | undefined;
  #issues = new Map<string, Issue>();
  #failed = false;
  /** Those of `#settling` that couldn't be read. One may be a file moved here, but nothing can say so yet. */
  readonly #unreadable = new Set<string>();
  readonly #settling = new Map<string, { size: number; mtimeMs: number; since: number }>();
  /** What the record refused, so the same bytes aren't sent again until something could have changed. */
  readonly #refused = new Map<string, { sha256: string; why: string }>();
  readonly #digests = new Map<string, string>();
  readonly #passes = new Set<() => void>();

  constructor(host: Host, options: FileSyncOptions) {
    this.#host = host;
    this.#options = options;
    this.#retryMs = options.retryMs ?? RETRY_MS[0];
    clearIncoming(host.disk);
  }

  get store(): FileStore {
    const sql = this.#host.sql();
    if (!this.#store || this.#sql !== sql) {
      this.#sql = sql;
      this.#store = fileStore(sql);
    }
    return this.#store;
  }

  /** `recordChanged` asks the record again what this laptop may keep. A save in the folder doesn't need to. */
  wake(recordChanged = false): void {
    this.#wake(recordChanged, false);
  }

  /** A `local` pass looks at the folder alone, for one that has settled while the record is out of reach. */
  #wake(recordChanged: boolean, local: boolean): void {
    if (this.#abort.signal.aborted) return;
    if (recordChanged) this.#stale = true;
    this.#local = local && (!this.#again || this.#local);
    this.#again = true;
    if (!this.#running) void this.#run();
  }

  nextPass(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        this.#passes.delete(done);
        resolve();
      };
      this.#passes.add(done);
    });
  }

  stop(): void {
    this.#abort.abort(new Stopped());
    clearTimeout(this.#timer);
  }

  paused(): string | undefined {
    return this.store.note("pause");
  }

  /** The person's answer to a pause: upload what waited, or with `undo` leave it on this laptop. */
  resume(undo = false): void {
    if (this.paused() !== undefined) {
      this.store.answer(undo ? "keep" : "upload");
      this.store.setNote("pause", undefined);
      this.store.setNote("started", "1");
    }
    this.#refused.clear();
    this.wake();
  }

  fetchAgain(): void {
    this.store.dropGone();
    this.wake(true);
  }

  recheck(): void {
    this.store.forgetHashes();
    this.#refused.clear();
    this.wake(true);
  }

  async #run(): Promise<void> {
    this.#running = true;
    await Promise.resolve();
    while (this.#again && !this.#isOver()) {
      this.#again = false;
      clearTimeout(this.#timer);
      this.#timer = undefined;
      const local = this.#local;
      let threw = false;
      try {
        await this.#pass(local);
      } catch (error) {
        if (this.#isOver()) break;
        threw = this.#failed = this.#stale = true;
        try {
          this.store.setNote("error", messageOf(error));
        } catch {
          console.error("kipi: files couldn't sync:", error);
        }
      }
      for (const done of this.#passes) done();
      // A record that just went out of reach is asked again soon, however long a file here has been failing.
      if (threw && this.#reached) this.#retryMs = this.#options.retryMs ?? RETRY_MS[0];
      if (!local) this.#reached = !threw;
      if (this.#failed && !local) {
        this.#retryAt = performance.now() + this.#retryMs;
        this.#retryMs = Math.min(this.#retryMs * 2, RETRY_MS[1]);
      } else if (!local) this.#retryMs = this.#options.retryMs ?? RETRY_MS[0];
      const settle = this.#settling.size > 0 ? (this.#options.settleMs ?? SETTLE_MS) : undefined;
      const retry = Math.max(0, this.#retryAt - performance.now());
      // Out of reach, only the folder is looked at before the retry, which nothing in the folder ever puts off.
      if (threw || local) {
        const looks =
          settle !== undefined && settle < retry && fileTexts(this.#host.sql()).files().length > 0;
        this.#later(looks ? settle : retry, looks);
      } else if (settle !== undefined) this.#later(settle);
      else if (this.#failed) this.#later(retry);
    }
    this.#running = false;
  }

  #isOver = () => this.#abort.signal.aborted || this.#host.isGone();

  #later(ms: number, local = false): void {
    if (this.#abort.signal.aborted) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#wake(false, local), ms);
  }

  /** After every wait: the daemon may have stopped, or the folder gone, meanwhile. */
  #check(): void {
    if (this.#isOver()) throw new Stopped();
  }

  #issue(path: string, why: string, failed: boolean): void {
    this.#issues.set(path, { path, why, failed });
  }

  #fail(path: string, error: unknown, what: string): void {
    this.#check();
    this.#failed = true;
    this.#issue(path, `${what}: ${messageOf(error)} Kipi tries again.`, true);
  }

  async #pass(local: boolean): Promise<void> {
    if (this.#host.isGone()) return;
    this.#failed = false;
    this.#issues = new Map();
    const on = this.#options.enabled?.() ?? true;
    let scanned: Array<Found> | undefined;
    if (!on) this.#dropTexts(() => true);
    else if (fileTexts(this.#host.sql()).files().length > 0) {
      // Before asking the record, which may be out of reach: a document deleted here takes its text with it now.
      try {
        scanned = await this.#scan();
        const here = this.#here();
        this.#dropTexts(
          (file) => !here.has(file.id) || (file.class === "sensitive" && !this.#host.keepsSensitive),
        );
      } catch (error) {
        this.#fail("Offline search", error, "deleted documents couldn't be looked for");
      }
    }
    if (local) return;
    if (!on && !this.store.held().some((file) => !file.own)) {
      this.store.setIssues([]);
      this.store.setNote("error", undefined);
      return;
    }
    this.#finishPlacing();
    const listed = await this.#list();
    const lost = this.#withdraw(listed);
    if (on) this.#keepTexts(listed.files);
    if (on || lost) {
      const found = lost || !scanned ? await this.#scan() : scanned;
      if (lost) this.#withdraw(listed, this.#settling.size === 0);
      if (on && !this.#host.isPaused()) {
        this.#follow(listed);
        await this.#download(listed.files);
        this.#keepTexts(listed.files);
        await this.#downloadTexts(listed.files);
        await this.#upload(found, listed);
      }
    }
    this.store.setIssues(this.#issues.values());
    this.store.setNote("error", undefined);
    this.store.setNote("refused", listed.refused);
  }

  /** A crash between placing a file and recording it leaves its row in flight, so it is never taken for the person's. */
  #finishPlacing(): void {
    for (const file of this.store.held()) {
      if (file.own || file.place !== null) continue;
      if (holds(this.#host.disk, file.path, file))
        this.store.hold({ ...file, place: file.path, gone: false });
      else this.store.drop(file.id);
    }
  }

  async #list(): Promise<Listed> {
    if (this.#listed && !this.#stale) return this.#listed;
    this.#stale = false;
    const { files, ...rest } = await this.#options.cloud.list(this.#abort.signal);
    this.#check();
    const mine = files.filter((file) => file.class === "normal" || this.#host.keepsSensitive);
    this.#listed = { ...rest, files: mine };
    return this.#listed;
  }

  /** Removes the copies this laptop may no longer keep. True when one wasn't where it was left. */
  #withdraw({ files }: Listed, scanned = false): boolean {
    const allowed = new Set(files.map((file) => file.id));
    let lost = false;
    for (const file of this.store.held()) {
      if (file.own || allowed.has(file.id)) continue;
      if (file.gone) {
        this.store.drop(file.id);
        continue;
      }
      try {
        const outcome = removeFile(this.#host.disk, file.path, file);
        if (outcome === "missing" && !scanned) lost = true;
        else this.store.drop(file.id);
      } catch (error) {
        this.#fail(file.path, error, "this laptop may no longer keep it, and it couldn't be removed");
      }
    }
    return lost;
  }

  async #scan(): Promise<Array<Found>> {
    const { disk } = this.#host;
    const walked = walkVault(disk.root);
    const here = new Set(walked);
    const seen = new Map(this.store.seen().map((file) => [file.path, file]));
    const known = new Set(this.store.held().flatMap((file) => (file.gone ? [] : [file.path])));
    for (const path of seen.keys()) if (!here.has(path)) this.store.unsee(path);
    for (const path of this.#settling.keys()) if (!here.has(path)) this.#settling.delete(path);
    for (const path of this.#unreadable) if (!here.has(path)) this.#unreadable.delete(path);
    const found: Array<Found> = [];
    for (const path of walked) {
      const judged = judge(disk, path);
      if (judged.kind === "skip" && !known.has(path)) this.#issue(path, judged.why, false);
      if (judged.kind !== "file") {
        this.#settling.delete(path); // as when it was emptied while it was still being written
        continue;
      }
      const sha256 = await this.#hash(path, judged, seen.get(path));
      if (sha256 !== undefined) found.push({ path, sha256 });
    }
    this.#check();
    return this.#match(found, here);
  }

  async #hash(
    path: string,
    { size, mtimeMs }: { readonly size: number; readonly mtimeMs: number },
    cached: SeenFile | undefined,
  ): Promise<string | undefined> {
    if (cached?.size === size && cached.mtimeMs === mtimeMs)
      return cached.sha256 === GUIDE ? undefined : cached.sha256;
    const now = performance.now();
    const settling = this.#settling.get(path);
    if (settling?.size !== size || settling.mtimeMs !== mtimeMs) {
      this.#settling.set(path, { size, mtimeMs, since: now });
      return undefined;
    }
    if (now - settling.since < (this.#options.settleMs ?? SETTLE_MS)) return undefined;
    let read;
    try {
      read = await readStill(this.#host.disk, path);
    } catch (error) {
      this.#unreadable.add(path);
      this.#fail(path, error, "it couldn't be read");
      return undefined;
    }
    this.#check();
    this.#unreadable.delete(path);
    if (!read) return undefined;
    const guide = isGuide(Buffer.from(read.bytes.subarray(0, GUIDE_BYTES)).toString());
    const sha256 = guide ? GUIDE : sha256Of(read.bytes);
    this.store.see({ path, size: read.bytes.length, mtimeMs: read.mtimeMs, sha256 });
    this.#settling.delete(path);
    return guide ? undefined : sha256;
  }

  /** Follows what the person did to the files the record knows, and gives back the ones it doesn't. */
  #match(found: ReadonlyArray<Found>, here: ReadonlySet<string>): Array<Found> {
    const held = new Map(this.store.held().map((file) => [file.sha256, file]));
    const at = new Map([...held.values()].filter((file) => !file.gone).map((file) => [file.path, file]));
    const update = (file: HeldFile) => {
      held.set(file.sha256, file);
      this.store.hold(file);
    };
    const unknown: Array<Found> = [];
    for (const file of found) {
      const was = at.get(file.path);
      if (was && was.sha256 !== file.sha256) update({ ...was, gone: true });
    }
    for (const { path, sha256 } of found) {
      const file = held.get(sha256);
      if (!file) unknown.push({ path, sha256 });
      else if (file.gone || !here.has(file.path)) update({ ...file, path, gone: false });
    }
    // A file still settling may be one of these at its new path.
    if (this.#settling.size === 0)
      for (const file of held.values())
        if (!file.gone && !here.has(file.path)) update({ ...file, gone: true });
    return unknown;
  }

  /** A file's place follows its note. One the person moved here stays where they put it. */
  #follow({ files }: Listed): void {
    const held = new Map(this.store.held().map((file) => [file.id, file]));
    for (const { id, path } of files) {
      const file = held.get(id);
      if (!file || file.own || file.gone || file.place === path) continue;
      if (file.path !== file.place) {
        this.store.hold({ ...file, place: path });
        continue;
      }
      const why = unplaceable(path);
      if (why !== undefined) {
        this.#issue(path, why, false);
        continue;
      }
      try {
        const outcome = moveFile(this.#host.disk, file.path, path, file);
        if (outcome === "done") {
          this.store.hold({ ...file, path, place: path });
          this.#remember(path, file.sha256);
        } else if (outcome === "taken") this.#issue(path, TAKEN, true);
      } catch (error) {
        this.#fail(path, error, "it couldn't be moved here");
      }
    }
  }

  /** A document's text stays only while the record allows the document here and the person hasn't deleted it. */
  #keepTexts(files: ReadonlyArray<LaptopFile>): void {
    const here = this.#here();
    const kept = this.#changeTexts((texts) => texts.keepOnly(files.filter((file) => here.has(file.id))));
    if (!kept) return;
    try {
      openDocuments(this.#host.disk.root);
    } catch (error) {
      this.#fail("Offline search", error, "documents couldn't be opened to it again");
    }
  }

  /** The documents still here. One of another size was edited, though it may never be hashed, as when it is empty. */
  #here(): Set<string> {
    const { root } = this.#host.disk;
    const settling = new Set(
      [...this.#settling].flatMap(([path, { size }]) => (this.#unreadable.has(path) ? [] : [size])),
    );
    return new Set(
      this.store
        .held()
        .filter((file) => {
          // One that can't be read may say anything now.
          if (file.gone || this.#unreadable.has(file.path)) return false;
          // One that is missing may have been moved, while a file of its size settles somewhere for the scan to follow.
          // Its row in `cloud_files` waits longer, for one that can't be read yet. Its text can always come again.
          // Something else in its place, a link included, is not it.
          const there = plainFile(root, file.path);
          return there ? there.size === file.bytes : settling.has(file.bytes) && !isTaken(root, file.path);
        })
        .map((file) => file.id),
    );
  }

  #dropTexts(gone: (file: ReadFile) => boolean): void {
    this.#changeTexts((texts) => texts.drop(gone));
  }

  /** One that fails, as on a full disk, is tried again, and never keeps a document here that has to go. */
  #changeTexts(change: (texts: ReturnType<typeof fileTexts>) => ReadonlyArray<string>): boolean {
    try {
      const changed = change(fileTexts(this.#host.sql()));
      if (changed.length > 0) this.#host.textsChanged(changed);
      return true;
    } catch (error) {
      closeDocuments(this.#host.disk.root);
      this.#fail("Offline search", error, "a document's text couldn't be taken away");
      return false;
    }
  }

  async #downloadTexts(files: ReadonlyArray<LaptopFile>): Promise<void> {
    const here = this.#here();
    const held = new Map(this.store.held().map((file) => [file.id, file.path]));
    const isPlaced = (id: string) => plainFile(this.#host.disk.root, held.get(id) ?? "") !== undefined;
    const have = new Set(
      fileTexts(this.#host.sql())
        .files()
        .map((file) => file.id),
    );
    const wanted = files
      .filter(isRead)
      .filter((file) => here.has(file.id) && !have.has(file.id) && isPlaced(file.id));
    await eachOf(wanted, DOWNLOADS_AT_ONCE, async (file) => {
      try {
        const got = await this.#options.cloud.text(file.id, this.#abort.signal);
        this.#check();
        if (!(this.#options.enabled?.() ?? true)) return;
        // Read again, or withdrawn, since the list: a later pass asks for both again.
        if (got?.reading !== file.text.reading) return void (this.#failed = this.#stale = true);
        fileTexts(this.#host.sql()).keep(file, got.pages);
        this.#host.textsChanged([file.id]);
      } catch (error) {
        this.#fail(file.path, error, "its text couldn't be downloaded for offline search");
      }
    });
  }

  #remember(path: string, sha256: string): void {
    const { size, mtimeMs } = lstatSync(join(this.#host.disk.root, path));
    this.store.see({ path, size, mtimeMs, sha256 });
  }

  async #download(files: ReadonlyArray<LaptopFile>): Promise<void> {
    const held = this.store.held();
    const known = new Set(held.map((file) => file.id));
    const max = this.#options.maxCopyBytes ?? MAX_COPY_BYTES;
    let used = held.reduce((total, file) => (file.own || file.gone ? total : total + file.bytes), 0);
    const wanted = files.filter((file) => {
      if (known.has(file.id)) return false;
      const why = unplaceable(file.path) ?? (inVault(this.#host.disk, file.path) ? undefined : OUTSIDE);
      if (why !== undefined) this.#issue(file.path, why, false);
      else if (used + file.bytes > max)
        this.#issue(file.path, `the files here reached the ${Math.round(max / MB)} MB a laptop keeps`, false);
      else {
        used += file.bytes;
        return true;
      }
      return false;
    });
    await eachOf(wanted, DOWNLOADS_AT_ONCE, async (file) => {
      try {
        await this.#downloadOne(file);
      } catch (error) {
        this.#fail(file.path, error, "it couldn't be downloaded");
      }
    });
  }

  async #downloadOne({ id, path, bytes: size }: LaptopFile): Promise<void> {
    const { disk } = this.#host;
    const full = join(disk.root, path);
    const there = lstatSync(full, { throwIfNoEntry: false });
    const digest = this.#digests.get(id);
    const other = there && (!there.isFile() || there.size !== size);
    if (other || (there && digest !== undefined && !holds(disk, path, { sha256: digest, bytes: size })))
      return this.#issue(path, TAKEN, true);
    const got = await this.#options.cloud.open(id, this.#abort.signal);
    this.#check();
    if (!got) return;
    const { bytes } = got;
    const sha256 = sha256Of(bytes);
    if (bytes.length !== size || sha256 !== got.sha256)
      throw new Error("what arrived didn't match its checksum, so it was thrown away.");
    this.#digests.set(id, sha256);
    if (!(this.#options.enabled?.() ?? true)) return;
    const copy = { id, path, sha256, bytes: size, own: false };
    this.store.hold({ ...copy, place: null, gone: true });
    if (placeFile(disk, path, bytes) === "taken" && !holds(disk, path, copy)) {
      this.store.drop(id);
      return this.#issue(path, TAKEN, true);
    }
    this.store.hold({ ...copy, place: path, gone: false });
    this.#remember(path, sha256);
  }

  async #upload(found: ReadonlyArray<Found>, { refused }: Listed): Promise<void> {
    // A download may have brought the same bytes since the scan.
    const known = new Set(this.store.held().map((file) => file.sha256));
    const waiting = found.filter((file) => !known.has(file.sha256));
    if (refused !== undefined) return;
    const send = this.#ask(waiting, known.size);
    await eachOf(send, UPLOADS_AT_ONCE, async (file) => {
      const before = this.#refused.get(file.path);
      if (before?.sha256 === file.sha256) return this.#issue(file.path, before.why, true);
      try {
        await this.#uploadOne(file);
      } catch (error) {
        this.#check();
        if (!(error instanceof Refused)) return this.#fail(file.path, error, "it couldn't be uploaded");
        const why = `${error.message} \`kipi resume\` tries it again.`;
        this.#refused.set(file.path, { sha256: file.sha256, why });
        this.#issue(file.path, why, true);
      }
    });
  }

  /** The files that may go now. Many at once, or any that were here before file sync began, wait for the person. */
  #ask(waiting: ReadonlyArray<Found>, known: number): Array<Found> {
    const seen = this.store.seen();
    const choices = new Map(seen.map((file) => [file.path, file.choice]));
    const kept = new Set(seen.flatMap((file) => (file.choice === "keep" ? [file.sha256] : [])));
    const send: Array<Found> = [];
    const unasked: Array<Found> = [];
    for (const file of waiting) {
      const choice = choices.get(file.path);
      if (choice === "keep") continue;
      if (kept.has(file.sha256)) this.store.choose(file.path, "keep");
      else if (choice === "upload") send.push(file);
      else unasked.push(file);
    }
    const first = this.store.note("started") === undefined;
    const paused = this.paused() !== undefined;
    if (unasked.length === 0) {
      if (paused) this.store.setNote("pause", undefined);
      if (first && this.#settling.size === 0) this.store.setNote("started", "1");
      return send;
    }
    const many = isMassChange(unasked.length, Math.max(this.#host.notes(), known));
    if (!first && !paused && !many) return [...send, ...unasked];
    for (const { path } of unasked) this.store.choose(path, "asked");
    const n = `${unasked.length} ${unasked.length === 1 ? "file" : "files"}`;
    this.store.setNote(
      "pause",
      `${n} in this folder ${first ? "from before file sync" : "came at once"}. Nothing was uploaded. ` +
        "`kipi resume` uploads them to your record; `kipi resume --undo` leaves them on this laptop only.",
    );
    return send;
  }

  async #uploadOne({ path, sha256 }: Found): Promise<void> {
    const read = await readStill(this.#host.disk, path);
    this.#check();
    // Saved again since the scan: that save's own event brings it back.
    if (!read || sha256Of(read.bytes) !== sha256) return;
    const { id } = await this.#options.cloud.save(
      { bytes: read.bytes, name: basename(path) },
      this.#abort.signal,
    );
    this.#check();
    this.store.hold({ id, path, place: null, sha256, bytes: read.bytes.length, own: true, gone: false });
    this.store.choose(path, null);
  }
}

/**
 * When a laptop stops keeping sensitive notes, the files it downloaded leave now, not once the record next answers: it
 * may be offline or signed out. Which of them were sensitive isn't kept here, so all go, and a normal one comes back.
 */
export function leaveSensitive(disk: Disk, sql: Sql, keeps: boolean): void {
  const store = fileStore(sql);
  if (keeps) return store.setNote("sensitive", "1");
  if (store.note("sensitive") === undefined) return;
  let left = false;
  for (const file of store.held()) {
    if (file.own) continue;
    try {
      // A crash while one was being placed leaves its row marked gone, though the file may be there.
      const placing = file.place === null;
      const missing = (!file.gone || placing) && removeFile(disk, file.path, file) === "missing";
      // One the person moved is found by the next scan, which still has its row.
      if (missing && !placing) left = true;
      else store.drop(file.id);
    } catch (error) {
      left = true;
      console.error(`kipi: ${file.path} couldn't be removed, and is tried again at the next start:`, error);
    }
  }
  if (!left) store.setNote("sensitive", undefined);
}

const TAKEN = "something else here has this name, so the record's file isn't written over it";
const OUTSIDE = "its path can't be written in this folder";

export interface FileCheck {
  readonly ok: boolean;
  readonly text: string;
}

const count = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** What `kipi doctor` says about the folder's files: waiting, skipped and why, and failed. */
export function fileChecks(root: string, sql: Sql, on: boolean): Array<FileCheck> {
  if (!on) return [{ ok: true, text: "File sync is off: only notes sync. `kipi files on` turns it on." }];
  const store = fileStore(sql);
  const checks: Array<FileCheck> = [];
  const held = store.held();
  const byPath = new Map(held.filter((file) => !file.gone).map((file) => [file.path, file.sha256]));
  const inRecord = new Set(held.map((file) => file.sha256));
  const seen = new Map(store.seen().map((file) => [file.path, file]));
  const issues = new Map(store.issues().map((issue) => [issue.path, issue]));
  const disk = { root };
  const waiting: Array<string> = [];
  let quiet = 0;
  let kept = 0;
  for (const path of walkVault(root)) {
    const judged = judge(disk, path);
    if (judged.kind === "quiet") {
      if (!isMarkdown(path)) quiet++;
      continue;
    }
    if (judged.kind === "skip") {
      issues.delete(path);
      if (!byPath.has(path)) checks.push({ ok: !judged.fix, text: `${path}: not uploaded: ${judged.why}.` });
      continue;
    }
    if (issues.has(path)) continue;
    const was = seen.get(path);
    const unchanged = was?.size === judged.size && was.mtimeMs === judged.mtimeMs;
    if (unchanged && was.sha256 === GUIDE) continue;
    if (unchanged ? inRecord.has(was.sha256) : byPath.has(path) && was === undefined) continue;
    if (was?.choice === "keep") kept++;
    else waiting.push(path);
  }
  const error = store.note("error");
  if (error !== undefined) checks.push({ ok: false, text: `Files couldn't sync: ${error}` });
  const pause = store.note("pause");
  if (pause !== undefined) checks.push({ ok: false, text: `Files paused: ${pause}` });
  for (const { path, why, failed } of issues.values())
    checks.push({ ok: !failed, text: `${path}: not synced: ${why.replace(/\.$/, "")}.` });
  const refused = store.note("refused");
  if (waiting.length > 0 && pause === undefined)
    checks.push(
      refused === undefined
        ? { ok: true, text: `${count(waiting.length)} waiting to upload: ${some(waiting)}.` }
        : { ok: true, text: `${count(waiting.length)} here not uploaded: ${refused}` },
    );
  if (kept > 0)
    checks.push({
      ok: true,
      text: `${count(kept)} kept on this laptop only, as you asked. Add them on the site.`,
    });
  if (quiet > 0) checks.push({ ok: true, text: `${count(quiet)} skipped: hidden or temporary.` });
  const texts = searchable(root, sql).size;
  if (texts > 0) checks.push({ ok: true, text: `Offline search reads the text of ${count(texts)} here.` });
  const gone = held.filter((file) => file.gone).length;
  if (gone > 0)
    checks.push({
      ok: true,
      text: `Still in your record, though deleted or changed here: ${count(gone)}. \`kipi files fetch\` downloads what this laptop may keep.`,
    });
  return checks;
}

const some = (paths: ReadonlyArray<string>) =>
  paths.length > 5 ? `${paths.slice(0, 5).join(", ")} and ${paths.length - 5} more` : paths.join(", ");
