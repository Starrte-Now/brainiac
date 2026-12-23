import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  watch,
} from "node:fs";
import type { FSWatcher } from "node:fs";
import { basename, dirname, join, sep } from "node:path";

import { fileOwner, SCHEMA_VERSION } from "@kipi/base";
import type { ReadFile } from "@kipi/base";
import { isUlid, normalizePath, parseManifest, parseNote, patch, pathKey, ulid } from "@kipi/core";
import type { ClientMessage, ServerMessage } from "@kipi/core";
import { SyncClient } from "@kipi/sync";

import {
  ASIDE_NAME,
  asideFolder,
  inVault,
  isNamed,
  place,
  readNote,
  readPlain,
  remove,
  tempTarget,
  walkVault,
  sha256Of,
  tempBeside,
} from "./disk.ts";
import type { Disk, Placed } from "./disk.ts";
import { openJournal, recover } from "./journal.ts";
import type { Journal } from "./journal.ts";
import { embedInBackground } from "./embeddings.ts";
import type { BackgroundEmbedder, Embedding } from "./embeddings.ts";
import { FileSync, leaveSensitive } from "./file-sync.ts";
import { closeDocuments, fileTexts, searchable } from "./file-texts.ts";
import type { FileSyncOptions } from "./file-sync.ts";
import { FolderGuide, isGuide } from "./folder-guide.ts";
import { inICloud, isMassChange, isNote } from "./guards.ts";
import { checkpoint, openIndex } from "./index-db.ts";
import type { Index } from "./index-db.ts";
import { LOCAL_MODEL } from "./model.ts";
import { openState } from "./state.ts";
import type { Access, Known, State } from "./state.ts";

export interface Link {
  send(message: ClientMessage): void;
  close(): void;
}

export type Connect = (on: {
  open(): void;
  message(message: ServerMessage): void;
  close(code?: number): void;
}) => Link;

type Watcher = Pick<FSWatcher, "close"> & { on(event: "error", failed: () => void): void };
type Watch = (
  root: string,
  options: { readonly recursive: true },
  changed: (event: string, name: string | null) => void,
) => Watcher;

export interface DaemonOptions {
  readonly root: string;
  readonly deviceId: string;
  readonly connect: Connect;
  readonly keepSensitive?: boolean;
  readonly tokenKey?: string;
  readonly repair?: boolean;
  readonly embedder?: BackgroundEmbedder;
  readonly now?: () => number;
  readonly debounceMs?: number;
  readonly graceMs?: number;
  readonly sweepMs?: number;
  readonly watch?: Watch;
  readonly appVersion?: string;
  readonly disk?: Pick<Disk, "step" | "exchange">;
  readonly files?: FileSyncOptions;
}

const DEBOUNCE_MS = 300;
const MAX_WAIT_MS = 2_000;
const GRACE_MS = 2_000;
const ASIDE_MS = 10 * 60_000;
const SWEEP_MS = 60_000;
/** A file that changed more recently than this may still be being written. */
const SETTLED_MS = 2_000;
const NAMES_FILE = /^["']?file["']?\s*:/m;

function idOf(text: string): string | undefined | Error {
  try {
    const id = parseNote(text).data["id"];
    return typeof id === "string" && isUlid(id) ? id : undefined;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

const withId = (text: string, id: string) => patch(text, [{ op: "set", path: ["id"], value: id }]);

export class Daemon {
  readonly root: string;
  readonly #options: DaemonOptions;
  #state: State;
  #index: Index;
  #embedding: Embedding | undefined;
  #client!: SyncClient;
  #link: Link | undefined;
  #watcher: Watcher | undefined;
  readonly #dirty = new Set<string>();
  #rescan = false;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #grace: ReturnType<typeof setTimeout> | undefined;
  #firstDirty = 0;
  #sweeping: ReturnType<typeof setInterval> | undefined;
  /** When each file last changed, as the last sweep saw it, and as it was when a sweep last acted on it. */
  #seen = new Map<string, string>();
  #stamps = new Map<string, string>();
  /** How many saves only a sweep noticed. */
  late = 0;
  #repairing: boolean;
  #gone = false;
  readonly #withholding = new Set<string>();
  #purged = false;
  readonly #recordPaths = new Map<string, string>();

  #truncateLog(): void {
    if (this.#purged && checkpoint(this.#state.sql)) this.#purged = false;
  }
  #caughtUp = false;
  readonly held = new Map<string, string>();
  readonly #batches = new Set<() => void>();
  readonly #disk: Disk;
  readonly #unjournaled: Disk;
  readonly #journal: Journal;
  readonly #inICloud: boolean;
  readonly #guide: FolderGuide;
  readonly files: FileSync | undefined;

  private constructor(options: DaemonOptions, state: State, index: Index, repairing: boolean) {
    this.root = options.root;
    this.#options = options;
    this.#state = state;
    this.#index = index;
    this.#repairing = repairing;
    this.#journal = openJournal(options.root);
    this.#disk = {
      root: options.root,
      aside: join(options.root, ".kipi", "displaced"),
      ...options.disk,
      journal: this.#journal,
    };
    this.#inICloud = inICloud(options.root);
    // The guide can always be made again, and no transaction records it, so its writes aren't journaled.
    const { journal: _, ...unjournaled } = this.#disk;
    this.#unjournaled = unjournaled;
    this.#guide = new FolderGuide({
      disk: unjournaled,
      keepSensitive: options.keepSensitive ?? false,
      ready: () => !this.#isGone(),
      notes: () => this.#client.state.remote,
      pathOf: (id) => this.#state.pathOf(id),
      manifest: () => {
        const yaml = this.#state.access()?.manifest;
        return yaml ? parseManifest(yaml) : null;
      },
      delayMs: options.debounceMs ?? DEBOUNCE_MS,
    });
    this.#rememberFolder();
    this.files =
      options.files &&
      new FileSync(
        {
          disk: this.#disk,
          keepsSensitive: options.keepSensitive ?? false,
          sql: () => this.#state.sql,
          isGone: () => this.#isGone(),
          isPaused: () => this.#state.pause() !== undefined,
          notes: () => this.#client.state.remote.size,
          textsChanged: (ids) => {
            this.#embedding?.touch(ids.map(fileOwner));
            this.#purged = true;
            this.#truncateLog();
          },
        },
        options.files,
      );
  }

  static async start(options: DaemonOptions): Promise<Daemon> {
    if (!existsSync(options.root)) {
      if (!options.repair) {
        throw new Error(`The vault folder ${options.root} is gone. Run \`kipi repair\` to bring it back.`);
      }
      mkdirSync(options.root, { recursive: true });
    }
    mkdirSync(join(options.root, ".kipi"), { recursive: true });
    if (lstatSync(join(options.root, ".kipi")).isSymbolicLink()) {
      throw new Error(`${join(options.root, ".kipi")} is a symlink; Kipi won't write through it.`);
    }
    const icloud = inICloud(options.root);
    const state = openState(
      join(options.root, ".kipi", "state.db"),
      (path) => isNote(path, icloud) && inVault({ root: options.root }, path),
    );
    const owner = state.owner();
    const used = state.knownCount() > 0 || state.sql.all("SELECT 1 FROM sync_client").length > 0;
    const copied = owner !== options.deviceId && (owner !== undefined || used);
    if (copied) state.reset();
    state.setOwner(options.deviceId);
    if (options.repair) {
      state.setPause(undefined);
      for (const suffix of ["", "-wal", "-shm"])
        rmSync(join(options.root, ".kipi", `index.db${suffix}`), { force: true });
    }
    const { index, fresh } = openIndex(join(options.root, ".kipi", "index.db"));
    const repairing = Boolean(options.repair) || copied || state.allKnown().length === 0;
    const daemon = new Daemon(options, state, index, repairing);
    // First of all: until a write that was cut short is undone, the folder says things the person never did.
    recover(daemon.#disk, state.wrote(), (path) => isNote(path, icloud), {
      keep: ({ path, text, noteId, aside }) => {
        if (aside !== undefined && state.asides().some((kept) => kept.file === aside)) return;
        state.displace(path, text, daemon.#now(), noteId, aside);
      },
      changed: (path, noteId, digest) => {
        const saved = readPlain(join(options.root, path));
        if (noteId === undefined || saved === undefined || idOf(saved) !== noteId) return;
        const [remote] = state.sql.all<{ raw: string }>(
          "SELECT raw FROM sync_remote WHERE noteId = ?",
          noteId,
        );
        if (remote && sha256Of(remote.raw) === digest) state.setKnown({ path, noteId, text: remote.raw });
      },
    });
    index.keepOnly(new Set(state.allKnown().map((known) => known.noteId)));
    if (copied) daemon.#dropKept();
    await daemon.#attach();
    if (fresh) {
      daemon.#reindex();
      index.built();
    }
    daemon.#embed();
    daemon.#watch();
    daemon.#stamps = daemon.#look();
    daemon.#sweeping = setInterval(() => daemon.#sweep(), options.sweepMs ?? SWEEP_MS);
    if (!repairing) {
      daemon.#salvage();
      daemon.#local(daemon.#scan(), true);
    }
    daemon.#connect();
    // The record may be out of reach. A document deleted while nothing ran still takes its text with it now.
    if (fileTexts(state.sql).files().length > 0) daemon.files?.wake();
    daemon.#dropMissing();
    daemon.#guide.touch();
    return daemon;
  }

  get client(): SyncClient {
    return this.#client;
  }

  #embed(): void {
    const { embedder } = this.#options;
    if (!embedder) {
      try {
        this.#index.forgetVectors();
      } catch (error) {
        console.error("kipi: couldn't clear offline search vectors:", error);
      }
      return;
    }
    const embedding = embedInBackground({
      index: () => this.#index,
      note: (id) => (this.#withheld(id) ? undefined : this.#client.state.remote.get(id)),
      file: (id) => fileTexts(this.#state.sql).file(id),
      pages: (id) => fileTexts(this.#state.sql).pages(id),
      embedder,
      model: LOCAL_MODEL,
    });
    this.#embedding = embedding;
    this.subscribe((ids) => embedding.touch(ids));
    embedding.touch(this.#embeddable());
  }

  #embeddable(): Array<string> {
    const files = fileTexts(this.#state.sql).files();
    return [...this.#client.state.remote.keys(), ...files.map((file) => fileOwner(file.id))];
  }

  embedded(): Promise<void> {
    return this.#embedding?.idle() ?? Promise.resolve();
  }

  readonly #listeners = new Set<(noteIds: ReadonlySet<string>) => void>();

  subscribe(listener: (noteIds: ReadonlySet<string>) => void): void {
    this.#listeners.add(listener);
    this.#client.subscribe(listener);
  }

  get state(): State {
    return this.#state;
  }

  #isGone(): boolean {
    if (!this.#gone && !this.#sameFolder()) this.#gone = true;
    return this.#gone;
  }

  #folder = { dev: 0, ino: 0 };

  #sameFolder(): boolean {
    try {
      const { dev, ino } = statSync(this.root);
      return dev === this.#folder.dev && ino === this.#folder.ino;
    } catch {
      return false;
    }
  }

  #rememberFolder(): void {
    const { dev, ino } = statSync(this.root);
    this.#folder = { dev, ino };
  }

  paused(): string | undefined {
    if (this.#isGone())
      return "The vault folder is gone. Nothing was deleted from your record; `kipi repair` brings it back.";
    return this.#state.pause()?.reason;
  }

  nextBatch(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        this.#batches.delete(done);
        resolve();
      };
      this.#batches.add(done);
    });
  }

  #clientOptions() {
    return {
      store: this.#state.store,
      cachedIds: () => (this.#gone ? [] : this.#state.cachedIds()),
      send: (message: ClientMessage) => {
        if (this.#depth > 0) this.#outbox.push(message);
        else this.#link?.send(message);
      },
      newClientId: ulid,
      schemaVersion: SCHEMA_VERSION,
      appVersion: this.#options.appVersion ?? "dev",
      ...(this.#options.keepSensitive && { keepSensitive: true }),
    };
  }

  /** Takes documents' texts away itself, for when file sync isn't there to: signed out, or not started yet. */
  dropTexts(gone: (file: ReadFile) => boolean): void {
    try {
      const dropped = fileTexts(this.#state.sql).drop(gone);
      this.#embedding?.touch(dropped.map(fileOwner));
      if (dropped.length > 0) this.#purged = true;
      this.#truncateLog();
    } catch (error) {
      closeDocuments(this.root);
      // File sync tries again, and so does the next start.
      console.error("kipi: a document's text couldn't be taken away yet:", error);
    }
  }

  /** Signed out, no file sync looks for documents that have gone. One moved or touched gets its text back from it. */
  #dropMissing(): void {
    if (this.files || this.#isGone()) return;
    const here = searchable(this.root, this.#state.sql);
    this.dropTexts((file) => !here.has(file.id));
  }

  async #attach(): Promise<void> {
    // Before opening takes the notes away, so being killed between the two never leaves a mark for notes that are gone.
    if (!this.#options.keepSensitive) this.#state.keepsNone();
    this.#client = await SyncClient.open(this.#clientOptions());
    const { remote: notes, pending, blocked } = this.#client.state;
    // A file that isn't where the record has its note, with no move of the person's own to say why, was still to be
    // moved when the last daemon stopped.
    const movedHere = new Set([
      ...pending.flatMap((p) => (p.change.kind === "move" ? [p.noteId] : [])),
      ...[...blocked].flatMap(([id, all]) => (all.some((b) => b.change.kind === "move") ? [id] : [])),
    ]);
    for (const [id, { path }] of notes)
      this.#recordPaths.set(id, movedHere.has(id) ? path : (this.#state.pathOf(id) ?? path));
    leaveSensitive(this.#disk, this.#state.sql, this.#options.keepSensitive ?? false);
    const filesOff = this.#options.files?.enabled?.() === false;
    this.dropTexts((file) => filesOff || (file.class === "sensitive" && !this.#options.keepSensitive));
    if (!this.#options.keepSensitive) {
      for (const [id, remote] of this.#client.state.remote) {
        if (remote.class === "sensitive") this.#atomically(() => this.#withhold(id));
      }
    }
    this.#client.subscribe((ids) => this.#reflect(ids));
  }

  #connect(): void {
    let access: Access | undefined;
    let welcomed = false;
    let greeted = false;
    this.#link = this.#options.connect({
      open: () => this.#client.connect(),
      close: (code) => {
        welcomed = false;
        access = undefined;
        this.#client.disconnect();
        if (!this.#gone && (code === 4001 || code === 4002)) this.#state.setAccess(undefined);
      },
      message: (message) => {
        const { tokenKey } = this.#options;
        this.#guide.touch();
        if (message.type === "welcome" && !this.#gone) {
          if (!welcomed) this.#state.setAccess(undefined);
          welcomed = greeted = true;
          access =
            message.connection && tokenKey !== undefined
              ? { token: tokenKey, grants: message.connection, manifest: message.manifest ?? null }
              : undefined;
        }
        if (message.type === "manifest") return this.#client.connect();
        if (message.type === "files") return this.files?.wake(true);
        if (
          !this.#gone &&
          ((message.type === "snapshot" && message.selected) ||
            (message.type === "changes" && message.items.some((item) => item.deleted && item.withheld)))
        )
          this.#state.setAccess(undefined);
        const filesMoved =
          message.type === "changes" &&
          message.items.some(
            (item) =>
              item.deleted ||
              NAMES_FILE.test(item.raw) ||
              NAMES_FILE.test(this.#client.state.remote.get(item.noteId)?.raw ?? ""),
          );
        this.#client.receive(message, () => {
          if (this.#gone) return;
          if (access) this.#state.setAccess(access);
          this.#state.synced(this.#now(), this.#options.keepSensitive ?? false);
        });
        if (message.type !== "snapshot" && message.type !== "changes") return;
        if (this.#client.state.cursor === null) return;
        if (!this.#gone && message.type === "snapshot" && message.selected) {
          this.#atomically(() => {
            this.#state.purgeUnmapped();
            this.#purged = true;
          });
        }
        const first = !this.#caughtUp;
        this.#caughtUp = true;
        if (first && this.#absent.size > 0) this.#local([...this.#absent], true);
        this.#absent.clear();
        if (this.#repairing) this.#reconcile();
        else if (first) this.#reflect(this.#everyNote());
        if (filesMoved || greeted) this.files?.wake(true);
        greeted = false;
      },
    });
  }

  stop(): void {
    this.#guide.stop();
    this.files?.stop();
    this.#truncateLog();
    clearTimeout(this.#timer);
    clearTimeout(this.#grace);
    clearInterval(this.#sweeping);
    this.#watcher?.close();
    this.#link?.close();
    this.#embedding?.stop();
    this.#index.close();
    this.#state.close();
  }

  #now = () => (this.#options.now ?? Date.now)();

  #atomically(fn: () => void): void {
    this.#depth++;
    try {
      this.#state.sql.transaction(() => {
        fn();
        if (this.#depth === 1 && this.#journal.id !== undefined) this.#state.setWrote(this.#journal.id);
      });
    } finally {
      this.#depth--;
    }
    if (this.#depth > 0) return;
    // After one that failed they wait for the next: the client still has the change, and saves it all again then.
    for (const message of this.#outbox.splice(0)) this.#link?.send(message);
    this.#options.disk?.step?.("committed", "");
    this.#journal.clear();
    this.#truncateLog(); // a checkpoint can't run inside a transaction
  }

  #depth = 0;
  /** Messages made inside a transaction. The record hears of a change only once this laptop is sure of it. */
  readonly #outbox: Array<ClientMessage> = [];

  #watch(): void {
    this.#watcher = (this.#options.watch ?? watch)(this.root, { recursive: true }, (_event, name) => {
      // Windows names the file with backslashes; the vault's paths use "/" everywhere.
      if (name) this.#dirty.add(sep === "/" ? name : name.replaceAll(sep, "/"));
      else this.#rescan = true;
      this.#schedule();
    });
    this.#watcher.on("error", () => this.#schedule());
  }

  #look(): Map<string, string> {
    return new Map(
      this.#files().flatMap((path) => {
        if (basename(path).startsWith(".")) return [];
        try {
          const { mtimeMs, size, ino } = statSync(join(this.root, path));
          return [[path, `${mtimeMs}:${size}:${ino}`] as const];
        } catch {
          return []; // it went between the two, which the next look sees
        }
      }),
    );
  }

  /**
   * The system sometimes drops a change it should report, most often in a burst or just after a start, and the save
   * would then wait for the next start. Only times and sizes are read unless one moved, so a quiet folder costs little.
   */
  #sweep(): void {
    this.#dropMissing();
    if (this.#isGone() || this.#timer !== undefined || this.#repairing || this.#state.pause()) return;
    // An editor may still be writing to a file a sync write replaced, and nothing reports that either.
    if (this.#state.asides().length > 0) this.#checkAsides();
    const before = this.#stamps;
    const seen = this.#seen;
    this.#seen = this.#look();
    const settled = Date.now() - Math.min(SETTLED_MS, this.#options.sweepMs ?? SWEEP_MS);
    // The same twice is settled too, whatever its time says: a file can come from a clock that runs ahead.
    const isSettled = (path: string, stamp: string) =>
      Number.parseFloat(stamp) <= settled || seen.get(path) === stamp;
    this.#stamps = new Map(
      [...this.#seen].map(([path, stamp]) => [
        path,
        isSettled(path, stamp) ? stamp : (before.get(path) ?? ""),
      ]),
    );
    const known = this.#state.allKnown().map(({ path }) => path);
    const moved = [
      ...[...this.#stamps].flatMap(([path, stamp]) => ((before.get(path) ?? "") === stamp ? [] : [path])),
      // Not only absent from the listing: where case doesn't matter, a file can go by another spelling there.
      ...new Set([...before.keys(), ...known].filter((path) => !this.#stamps.has(path)))
        .values()
        .filter((path) => !existsSync(join(this.root, path))),
    ];
    if (moved.length === 0) return;
    this.late += moved.filter((path) => this.#isUnread(path)).length;
    for (const path of moved) this.#dirty.add(path);
    this.#schedule();
  }

  /** Whether a note's file says something the daemon hasn't taken in, or said why it can't. */
  #isUnread(path: string): boolean {
    if (!isNote(path, this.#inICloud) || this.held.has(path) || !inVault(this.#disk, path)) return false;
    const text = readPlain(join(this.root, path));
    return text !== this.#state.known(path)?.text && !(text !== undefined && isGuide(text));
  }

  #schedule(): void {
    const now = Date.now();
    if (this.#timer === undefined) this.#firstDirty = now;
    clearTimeout(this.#timer);
    const wait = Math.max(
      0,
      Math.min(this.#options.debounceMs ?? DEBOUNCE_MS, this.#firstDirty + MAX_WAIT_MS - now),
    );
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const names = [...this.#dirty];
      const rescan = this.#rescan;
      this.#dirty.clear();
      this.#rescan = false;
      if (!this.#isGone()) this.#local(rescan ? this.#scan() : this.#expand(names), true);
      if (!this.#isGone()) this.#checkAsides();
      if (rescan || names.some((name) => !isNote(name, this.#inICloud))) {
        this.files?.wake();
        this.#dropMissing();
      }
      this.#guide.touch();
      for (const done of this.#batches) done();
    }, wait);
  }

  #expand(names: ReadonlyArray<string>): Array<string> {
    const paths = new Set<string>();
    for (const name of names) {
      if (isNote(name, this.#inICloud)) paths.add(name);
      else if (!name.split("/").some((part) => part.startsWith("."))) {
        for (const known of this.#state.allKnown())
          if (known.path.startsWith(`${name}/`)) paths.add(known.path);
        for (const path of this.#walk(name)) paths.add(path);
      }
    }
    return [...paths];
  }

  #files(dir = ""): Array<string> {
    return walkVault(this.root, dir);
  }

  #walk(dir = ""): Array<string> {
    return this.#files(dir).filter((path) => isNote(path, this.#inICloud));
  }

  #scan(): Array<string> {
    return [...new Set([...this.#walk(), ...this.#state.allKnown().map((known) => known.path)])];
  }

  #pause(reason: string): void {
    if (!this.#state.pause()) this.#state.setPause({ reason, at: this.#now() });
  }

  #local(paths: ReadonlyArray<string>, guard: boolean): void {
    if (this.#isGone()) return;
    if (this.#state.pause() || this.#repairing) return;
    const changes = paths.flatMap((path) => {
      if (!inVault(this.#disk, path)) {
        this.held.set(
          path,
          "It is reached through a symlink that leads out of the vault, so it isn't synced.",
        );
        return [];
      }
      let text: string | undefined | null;
      try {
        text = readNote(this.#disk, path);
      } catch (error) {
        this.held.set(path, error instanceof Error ? error.message : String(error));
        return [];
      }
      if (text === null) {
        this.held.set(path, "Symlinks and folders named like notes aren't synced.");
        return [];
      }
      const known = this.#state.known(path);
      if (!known && isGuide(text)) return [];
      return text === known?.text ? [] : [{ path, text, known }];
    });
    const deleting = new Set(
      changes.flatMap((c) => (c.text === undefined && c.known ? [c.known.noteId] : [])),
    );
    if (deleting.size > 0) {
      const seen = new Set(changes.map((c) => c.path));
      for (const path of this.#walk()) {
        if (seen.has(path) || this.#state.known(path)) continue;
        const text = readPlain(join(this.root, path));
        if (text === undefined) continue;
        const id = idOf(text);
        if (typeof id === "string" && deleting.has(id)) changes.push({ path, text, known: undefined });
      }
    }
    const gone = new Map(
      changes.flatMap((c) => (c.text === undefined && c.known ? [[c.known.noteId, c.known.text]] : [])),
    );
    const moves = new Set(
      changes.flatMap((c) => {
        const id = c.text && !c.known ? idOf(c.text) : undefined;
        return typeof id === "string" && gone.get(id) === c.text ? [id] : [];
      }),
    );
    const notes = new Set(
      changes
        .map((c) => c.known?.noteId ?? (c.text && idOf(c.text)) ?? c.path)
        .filter((note) => typeof note !== "string" || !moves.has(note)),
    );
    const total = Math.max(this.#client.state.remote.size, this.#state.knownCount());
    if (guard && isMassChange(notes.size, total)) {
      return this.#pause(
        `${notes.size} notes changed on disk at once, which looks like a bad checkout or a script gone wrong. ` +
          "Nothing was synced. `kipi resume` syncs them; `kipi resume --undo` puts the record's versions back.",
      );
    }
    for (const { path, text, known } of changes) {
      if (text !== undefined) this.#each(path, () => this.#save(path, text, known));
    }
    for (const { path, text, known } of changes) {
      if (text === undefined && known) this.#each(path, () => this.#deleted(known));
    }
  }

  #each(path: string, fn: () => void): void {
    try {
      this.#atomically(fn);
    } catch (error) {
      this.held.set(path, error instanceof Error ? error.message : String(error));
    }
  }

  #everyNote(): Set<string> {
    return new Set([
      ...this.#client.state.remote.keys(),
      ...this.#state.allKnown().map((known) => known.noteId),
    ]);
  }

  #save(path: string, text: string, known: Known | undefined): void {
    this.held.delete(path);
    if (known) {
      const id = known.noteId;
      const raw = idOf(text) === undefined ? withId(text, id) : text;
      this.#state.setKnown({ ...known, text });
      const { state } = this.#client;
      const refused = state.blocked.get(id)?.some((b) => b.change.kind === "create") && !state.remote.has(id);
      if (refused) this.#client.create(id, normalizePath(path), raw, "normal");
      else if (
        raw !== this.#client.working(id) ||
        state.blocked.get(id)?.some((b) => !b.proposalId && b.change.kind !== "move")
      ) {
        this.#client.edit(id, raw, known.text);
      }
      if (this.#withheld(id)) return this.#withhold(id);
      this.#indexFile(path, id, raw);
      const remote = state.remote.get(id);
      if (remote && remote.path !== path && this.#recordPaths.get(id) === path) this.#reflect([id]);
      return;
    }
    let id = idOf(text);
    if (id instanceof Error) return void this.held.set(path, id.message);
    const elsewhere = id ? this.#state.pathOf(id) : undefined;
    // The system reports the name a file had before a rename too, and that isn't the person renaming it back.
    if (elsewhere && pathKey(elsewhere) === pathKey(path) && !isNamed(this.root, path)) return;
    const moved = elsewhere === undefined ? undefined : this.#state.known(elsewhere);
    if (elsewhere && readNote(this.#disk, elsewhere) !== undefined && !this.#sameFile(elsewhere, path))
      id = undefined;
    if (!id) {
      id = ulid();
      const named = withId(text, id);
      let placed = place(this.#disk, path, named, text, id);
      this.#keep(path, placed, id);
      if (placed.waiting) {
        return void this.held.set(
          path,
          `This filesystem can't add an id to the file safely. Add "id: ${id}" to its front-matter to sync it.`,
        );
      }
      if (placed.disk === undefined) return;
      if (placed.unseen !== undefined) {
        for (let onDisk = named, tries = 0; placed.unseen !== undefined && tries < 5; tries++) {
          const back: string = placed.unseen;
          placed = place(this.#disk, path, back, onDisk, id);
          this.#keep(path, placed, id);
          onDisk = back;
        }
        return;
      }
      text = named;
    }
    const isMove = moved !== undefined && id === moved.noteId;
    if (isMove) this.#state.forget(moved.path);
    this.#state.setKnown({ path, noteId: id, text });
    if (this.#client.state.remote.has(id) || this.#client.working(id) !== undefined) {
      if (isMove) this.#client.move(id, normalizePath(path));
      const base = isMove ? moved.text : "";
      if (text !== this.#client.working(id)) this.#client.edit(id, text, base);
    } else this.#client.create(id, normalizePath(path), text, "normal");
    if (this.#withheld(id)) return this.#withhold(id);
    this.#indexFile(path, id, text);
  }

  #sameFile(a: string, b: string): boolean {
    try {
      const [x, y] = [statSync(join(this.root, a)), statSync(join(this.root, b))];
      return x.dev === y.dev && x.ino === y.ino;
    } catch {
      return false;
    }
  }

  #withheld(id: string): boolean {
    if (this.#client.withheld(id)) return true;
    return this.#client.state.remote.get(id)?.class === "sensitive" && !this.#options.keepSensitive;
  }

  /** Files gone before the record has said whether it has their notes. */
  readonly #absent = new Set<string>();

  #deleted(known: Known): void {
    // The last daemon may have sent this note and stopped before it heard, so it isn't known to be there yet.
    if (!this.#caughtUp && this.#client.working(known.noteId) === undefined)
      return void this.#absent.add(known.path);
    this.#state.forget(known.path);
    if (this.#state.pathOf(known.noteId) !== undefined) return;
    this.#index.drop(known.noteId);
    if (this.#client.working(known.noteId) !== undefined) this.#client.delete(known.noteId, known.text);
  }

  #reflect(ids: Iterable<string>): void {
    if (this.#isGone()) return;
    const waiting = this.#repairing || !this.#caughtUp || this.#state.pause() !== undefined;
    for (const id of ids) {
      try {
        if (this.#withheld(id)) this.#atomically(() => this.#withhold(id));
        else if (!waiting) this.#atomically(() => this.#write(id));
      } catch (error) {
        console.error(`Couldn't write note ${id}:`, error);
      }
    }
  }

  #write(id: string): void {
    const { state } = this.#client;
    if (state.blocked.get(id)?.some((b) => b.change.kind !== "move")) return;
    const remote = state.remote.get(id);
    const created = state.pending.find((p) => p.noteId === id && p.change.kind === "create")?.change;
    const onDisk = this.#state.pathOf(id);
    if (remote && onDisk !== undefined && remote.path !== onDisk && this.#recordPaths.get(id) === onDisk) {
      if (!this.#follow(id, onDisk, remote.path)) return;
    }
    if (remote && (this.#state.pathOf(id) ?? remote.path) === remote.path)
      this.#recordPaths.set(id, remote.path);
    const path =
      this.#state.pathOf(id) ?? remote?.path ?? (created?.kind === "create" ? created.path : undefined);
    if (path === undefined || !isNote(path, this.#inICloud) || !inVault(this.#disk, path)) return;
    const known = this.#state.known(path);
    if (known && known.noteId !== id) {
      const why = `Another note has this file here, so the record's note ${id} isn't written to it.`;
      return void this.held.set(path, why);
    }
    const desired = this.#client.working(id);
    if (desired === known?.text) {
      if (known && remote && this.#index.classOf(id) !== remote.class) this.#indexFile(path, id, known.text);
      return;
    }
    if (!known) this.#guide.yield(path);
    let placed: Placed;
    if (desired !== undefined) placed = place(this.#disk, path, desired, known?.text, id);
    else if (known) placed = remove(this.#disk, path, known.text, id);
    else return;
    this.#keep(path, placed, id);
    if (placed.taken)
      this.held.set(path, `Something else has this name, so the record's note ${id} isn't written.`);
    if (placed.waiting || placed.taken) return;
    if (placed.disk === undefined && desired !== undefined) return;
    if (placed.disk === undefined) {
      this.#state.forget(path);
      this.#index.drop(id);
    } else {
      this.#state.setKnown({ path, noteId: id, text: placed.disk });
      this.#indexFile(path, id, placed.disk);
    }
    if (placed.unseen) this.#client.edit(id, placed.unseen, known?.text ?? "");
  }

  #follow(id: string, from: string, to: string): boolean {
    const known = this.#state.known(from);
    if (!known) return true;
    if (!isNote(to, this.#inICloud) || !inVault(this.#disk, to)) return false;
    if (readNote(this.#disk, from) !== known.text) return false;
    // Case-only or Unicode-normalization-only rename on the same path key (e.g. `foo.md` -> `Foo.md` on APFS/NTFS):
    // `linkSync` would hit EEXIST against the same inode, so rename via a same-folder temp name instead.
    if (pathKey(from) === pathKey(to)) {
      const fromFull = join(this.root, from);
      const toFull = join(this.root, to);
      const spare = tempBeside(from);
      const tmp = join(this.root, spare);
      this.#journal.add({ op: "rename", path: from, to, spare });
      renameSync(fromFull, tmp);
      this.#options.disk?.step?.("swapped", from);
      try {
        renameSync(tmp, toFull);
        this.#options.disk?.step?.("kept", to);
      } catch (error) {
        try {
          renameSync(tmp, fromFull);
        } catch {}
        throw error;
      }
      this.#state.forget(from);
      this.#state.setKnown({ path: to, noteId: id, text: known.text });
      this.#indexFile(to, id, known.text);
      return true;
    }
    const there = this.#state.known(to);
    if (!there) this.#guide.yield(to);
    const why = `Something else has this name, so the record's move of note ${id} isn't written here.`;
    const placed =
      there && there.noteId !== id ? undefined : place(this.#disk, to, known.text, undefined, id, from);
    if (placed) this.#keep(to, placed, id);
    if (!placed || placed.taken || placed.waiting || placed.disk === undefined) {
      this.held.set(to, why);
      return false;
    }
    this.#state.setKnown({ path: to, noteId: id, text: placed.disk });
    let gone = remove(this.#disk, from, known.text, id);
    this.#keep(from, gone, id);
    if (gone.unseen) this.#client.edit(id, gone.unseen, known.text);
    if (gone.disk !== undefined) {
      gone = remove(this.#disk, from, gone.disk, id);
      this.#keep(from, gone, id);
    }
    if (gone.disk === undefined) this.#state.forget(from);
    this.#indexFile(to, id, placed.disk);
    return true;
  }

  #keep(path: string, placed: Placed, noteId: string): void {
    if (placed.displaced === undefined) return;
    this.#state.displace(path, placed.displaced, this.#now(), noteId, placed.aside);
    if (placed.aside === undefined) return;
    clearTimeout(this.#grace);
    this.#grace = setTimeout(() => {
      this.#grace = undefined;
      if (!this.#isGone()) this.#checkAsides();
    }, this.#options.graceMs ?? GRACE_MS);
  }

  #late(noteId: string, text: string, base: string): void {
    if (text !== "" && text !== this.#client.working(noteId)) this.#client.edit(noteId, text, base);
  }

  #checkAsides(only?: string): void {
    const folder = asideFolder(this.#disk);
    const now = this.#now();
    for (const aside of this.#state.asides()) {
      if (only !== undefined && aside.noteId !== only) continue;
      const name = aside.file;
      const noteId = folder ? ASIDE_NAME.exec(name)?.[1] : undefined;
      const file = noteId === undefined || !folder ? undefined : join(folder, name);
      const text = file === undefined ? undefined : readPlain(file);
      if (file !== undefined && text === undefined && existsSync(file)) continue;
      const withheld = noteId !== undefined && this.#withheld(noteId);
      const old =
        only !== undefined || now - aside.at >= (withheld ? (this.#options.graceMs ?? GRACE_MS) : ASIDE_MS);
      const changed = noteId !== undefined && text !== undefined && text !== aside.text && text !== "";
      const emptied = old && text === "" && aside.text !== "";
      const done = old || text === undefined || (withheld && changed);
      this.#atomically(() => {
        if (changed && !withheld) this.#state.displace(aside.path, text, now, noteId, old ? undefined : name);
        if (emptied && !withheld) this.#state.displace(aside.path, "", now, noteId);
        if (withheld && (changed || old || text === undefined)) {
          this.#state.drop(aside.id);
          this.#purged = true;
        } else if (changed || old || text === undefined) this.#state.checked(aside.id);
        if (changed) this.#late(noteId, text, aside.text);
      });
      if (file !== undefined && done) rmSync(file, { force: true });
      if (emptied)
        this.held.set(aside.path, "An empty save was replaced by a sync write; `kipi restore` has it.");
    }
  }

  #leftover(noteId: string | undefined, path: string | undefined, text: string): void {
    const known = path === undefined ? undefined : this.#state.known(path);
    if (text === known?.text || (noteId !== undefined && text === this.#client.working(noteId))) return;
    const history = this.#state.displaced(path ?? "", this.#now(), noteId);
    if (history.some((version) => version.text === text)) return;
    const base = history[0]?.text ?? known?.text ?? "";
    this.#atomically(() => {
      if (noteId === undefined || !this.#withheld(noteId))
        this.#state.displace(path ?? "", text, this.#now(), noteId);
      if (text === "") {
        if (path !== undefined)
          this.held.set(path, "An empty save was replaced by a sync write; `kipi restore` has it.");
        // An edit to a note nobody has made would be refused. `kipi restore` has the text.
      } else if (noteId !== undefined && this.#client.working(noteId) !== undefined)
        this.#late(noteId, text, base);
    });
  }

  #orphans(): void {
    const folder = asideFolder(this.#disk);
    if (!folder) return;
    const watched = new Set(this.#state.asides().map((aside) => aside.file));
    for (const name of readdirSync(folder)) {
      if (watched.has(name)) continue;
      const noteId = ASIDE_NAME.exec(name)?.[1];
      const text = noteId === undefined ? undefined : readPlain(join(folder, name));
      if (noteId !== undefined && text !== undefined)
        this.#leftover(noteId, this.#state.pathOf(noteId), text);
      if (noteId !== undefined && text !== undefined) rmSync(join(folder, name), { force: true });
    }
  }

  #recover(): void {
    for (const name of this.#files()) {
      if (name.startsWith(".kipi/")) continue;
      const target = tempTarget(name);
      if (target === undefined && !basename(name).startsWith(".~kipi-")) continue;
      const file = join(this.root, name);
      const text = readPlain(file);
      if (text === undefined) continue;
      if (isGuide(text)) {
        rmSync(file, { force: true });
        continue;
      }
      const known = target === undefined ? undefined : this.#state.known(target);
      const id = known?.noteId ?? idOf(text);
      this.#leftover(typeof id === "string" ? id : undefined, target, text);
      rmSync(file, { force: true });
    }
  }

  #withhold(id: string): void {
    if (this.#withholding.has(id)) return;
    this.#withholding.add(id);
    try {
      this.#withholdNow(id);
    } finally {
      this.#withholding.delete(id);
    }
  }

  #withholdNow(id: string): void {
    this.#index.drop(id);
    this.#checkAsides(id);
    const paths = this.#state.pathsOf(id);
    for (const path of paths) {
      for (const name of this.#files(dirname(path))) {
        if (tempTarget(name) !== path) continue;
        const text = readPlain(join(this.root, name));
        if (text !== undefined) this.#leftover(id, path, text);
        rmSync(join(this.root, name), { force: true });
      }
    }
    const folder = asideFolder(this.#disk);
    const unreadable =
      folder === undefined
        ? []
        : this.#state.asides().flatMap((aside) => {
            if (aside.noteId !== id) return [];
            const path = join(folder, aside.file);
            return existsSync(path) && readPlain(path) === undefined ? [aside.id] : [];
          });
    for (const name of this.#state.purgeDisplaced(id, unreadable)) {
      if (folder && ASIDE_NAME.test(name)) rmSync(join(folder, name), { force: true });
    }
    this.#purged = true;
    for (const path of paths) this.#removeWithheld(id, path);
  }

  #removeWithheld(id: string, path: string): void {
    let expected = this.#state.known(path)?.text;
    for (let tries = 0; expected !== undefined && tries < 5; tries++) {
      // Not journaled: a note that must leave this laptop is never put back.
      const placed = remove({ ...this.#unjournaled, discardUnkept: true }, path, expected, id);
      if (placed.aside !== undefined) this.#keep(path, placed, id);
      if (placed.unseen === undefined || placed.taken) break;
      this.#late(id, placed.unseen, expected);
      expected = placed.unseen;
    }
    this.#state.forget(path);
  }

  #dropKept(): void {
    const folder = asideFolder(this.#disk);
    if (!folder) return;
    for (const name of readdirSync(folder)) {
      const noteId = ASIDE_NAME.exec(name)?.[1];
      const text = noteId === undefined ? undefined : readPlain(join(folder, name));
      if (noteId === undefined || text === undefined) continue;
      const history = this.#state.displaced("", this.#now(), noteId);
      if (!history.some((version) => version.text === text))
        this.#state.displace("", text, this.#now(), noteId);
      rmSync(join(folder, name), { force: true });
    }
  }

  #salvage(): void {
    this.#recover();
    this.#checkAsides();
    this.#orphans();
  }

  #reconcile(): void {
    this.#repairing = false;
    this.#salvage();
    for (const known of this.#state.allKnown()) this.#state.forget(known.path);
    this.#local(this.#walk(), false);
    this.#reflect(this.#everyNote());
  }

  #indexFile(path: string, id: string, raw: string): void {
    const cls = this.#client.state.remote.get(id)?.class ?? "normal";
    if (cls === "sensitive" && !this.#options.keepSensitive) return;
    this.#index.put({ id, path, raw, class: cls });
    this.#options.disk?.step?.("indexed", path);
  }

  #reindex(): void {
    for (const { path, noteId, text } of this.#state.allKnown()) this.#indexFile(path, noteId, text);
  }

  async resume(options: { readonly undo?: boolean } = {}): Promise<void> {
    const filesOnly = this.files?.paused() !== undefined && this.paused() === undefined;
    this.files?.resume(options.undo);
    if (filesOnly) return;
    if (this.#isGone()) this.#recreate();
    this.#state.setPause(undefined);
    if (options.undo) {
      for (const known of this.#state.allKnown()) {
        const disk = readNote(this.#disk, known.path);
        if (disk !== known.text && this.#client.state.blocked.has(known.noteId)) {
          this.held.set(known.path, "Not put back: it has an edit the record refused; resolve that first.");
        }
        if (disk === undefined) this.#state.forget(known.path);
        else if (typeof disk === "string" && disk !== known.text)
          this.#state.setKnown({ ...known, text: disk });
      }
      this.#local(
        this.#walk().filter((path) => !this.#state.known(path)),
        false,
      );
    } else this.#local(this.#scan(), false);
    this.#reflect(this.#everyNote());
  }

  #checkMeta(): void {
    const meta = join(this.root, ".kipi");
    const stat = lstatSync(meta);
    const own = realpathSync(meta) === join(realpathSync(this.root), ".kipi");
    if (!stat.isDirectory() || stat.isSymbolicLink() || !own) {
      throw new Error(`${meta} isn't the vault's own folder (a symlink?); Kipi won't write through it.`);
    }
  }

  async repair(): Promise<void> {
    const recreated = this.#isGone();
    if (recreated) this.#recreate();
    this.#checkMeta();
    this.#state.setPause(undefined);
    this.#index.close();
    const path = join(this.root, ".kipi", "index.db");
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    this.#index = openIndex(path).index;
    this.#index.built();
    this.#embedding?.touch(this.#embeddable());
    this.#repairing = true;
    this.files?.recheck();
    if (!recreated) this.#client.connect();
  }

  #recreate(): void {
    mkdirSync(join(this.root, ".kipi"), { recursive: true });
    this.#checkMeta();
    this.#index.close();
    this.#state.close();
    this.#state = openState(
      join(this.root, ".kipi", "state.db"),
      (path) => isNote(path, this.#inICloud) && inVault(this.#disk, path),
    );
    this.#state.setOwner(this.#options.deviceId);
    this.#index = openIndex(join(this.root, ".kipi", "index.db")).index;
    this.#index.built();
    this.#client = new SyncClient(this.#client.state, this.#clientOptions());
    this.#embedding?.touch(this.#embeddable());
    this.#client.subscribe((ids) => this.#reflect(ids));
    for (const listener of this.#listeners) this.#client.subscribe(listener);
    this.#client.saveAll();
    this.#watcher?.close();
    this.#watch();
    this.#rememberFolder();
    this.#gone = false;
    this.#client.connect();
  }
}
