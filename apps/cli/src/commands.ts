import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

import { bunSql } from "@kipi/base/bun";
import { fileOwner, laptopChunks, migrate } from "@kipi/base";
import type { ChunkInput, ReadFile } from "@kipi/base";
import { SyncClient } from "@kipi/sync";
import type { Remote } from "@kipi/sync";
import { parseNote } from "@kipi/core";

import { inVault, metaFolder, place, readNote, walkVault } from "./disk.ts";
import { loadConfig } from "./config.ts";
import { fileChecks } from "./file-sync.ts";
import { closeDocuments, fileTexts, searchable } from "./file-texts.ts";
import { isGuide, ownFiles } from "./folder-guide.ts";
import { inICloud, isNote, otherSyncTools } from "./guards.ts";
import { chunksOf } from "./embeddings.ts";
import { EMBEDDING_FAILURE, checkpoint, openIndex } from "./index-db.ts";
import { documentOf, downloaded, keyOf, LOCAL_MODEL, MODEL_FILES, modelDir } from "./model.ts";
import { openState, refuseSymlinks } from "./state.ts";
import { exchange } from "./swap.ts";

const REQUESTS = ["resume", "undo", "repair", "files", "fetch", "restart"] as const;
export type Request = (typeof REQUESTS)[number];

function control(config: string, vault: string, kind: "lock" | "pid" | "request"): string {
  const real = existsSync(vault) ? realpathSync(vault) : resolve(vault);
  const key = createHash("sha256").update(real).digest("hex").slice(0, 16);
  mkdirSync(join(config, "run"), { recursive: true });
  return join(config, "run", `${key}.${kind}`);
}

export function lockVault(config: string, vault: string): () => void {
  const db = new Database(control(config, vault, "lock"), { create: true });
  try {
    db.run("PRAGMA busy_timeout = 2000");
    db.run("PRAGMA locking_mode = EXCLUSIVE");
    db.run("BEGIN EXCLUSIVE");
  } catch {
    db.close();
    throw new Error("Another kipi daemon is already syncing this vault.");
  }
  rmSync(control(config, vault, "request"), { force: true });
  writeFileSync(control(config, vault, "pid"), String(process.pid));
  return () => {
    rmSync(control(config, vault, "pid"), { force: true });
    db.close();
  };
}

function runningDaemon(config: string, vault: string): number | undefined {
  const db = new Database(control(config, vault, "lock"), { create: true });
  try {
    db.run("BEGIN EXCLUSIVE");
    db.run("ROLLBACK");
    return undefined;
  } catch {
    let pid = Number.NaN;
    try {
      pid = Number(readFileSync(control(config, vault, "pid"), "utf8"));
    } catch {}
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } finally {
    db.close();
  }
}

export function request(config: string, vault: string, what: Request): boolean {
  if (runningDaemon(config, vault) === undefined) return false;
  const file = control(config, vault, "request");
  writeFileSync(`${file}.tmp`, what);
  renameSync(`${file}.tmp`, file);
  return true;
}

export function watchRequests(config: string, vault: string, on: (what: Request) => void): () => void {
  const take = () => {
    const what = takeRequest(config, vault);
    if (what) on(what);
  };
  // Any event in the folder: some platforms don't name the file, and reading a missing one costs nothing.
  const watcher = watch(dirname(control(config, vault, "request")), take);
  take();
  return () => watcher.close();
}

function takeRequest(config: string, vault: string): Request | undefined {
  const file = control(config, vault, "request");
  try {
    const what = readFileSync(file, "utf8").trim();
    rmSync(file, { force: true });
    return REQUESTS.find((known) => known === what);
  } catch {
    return undefined;
  }
}

export interface Check {
  readonly ok: boolean;
  readonly text: string;
}

function canSwap(vault: string): boolean {
  const prefix = join(vault, ".kipi", `.~kipi-probe-${process.pid}-`);
  const a = `${prefix}a`;
  const b = `${prefix}b`;
  for (const [path, text] of [
    [a, "a"],
    [b, "b"],
  ] as const) {
    rmSync(path, { force: true });
    writeFileSync(path, text, { flag: "wx" });
  }
  const spare = `${prefix}c`;
  try {
    return exchange(a, b, spare) === "done";
  } finally {
    for (const path of [a, b, spare]) rmSync(path, { force: true });
  }
}

export async function doctor(config: string, vault: string, service?: string): Promise<Array<Check>> {
  if (!existsSync(vault)) {
    return [{ ok: false, text: `The vault folder ${vault} is gone. \`kipi repair\` brings it back.` }];
  }
  if (!existsSync(join(vault, ".kipi", "state.db"))) {
    return [{ ok: false, text: "This folder isn't a vault yet. `kipi daemon run` sets it up." }];
  }
  if (lstatSync(join(vault, ".kipi")).isSymbolicLink()) {
    return [{ ok: false, text: "The vault's .kipi folder is a symlink; Kipi won't write through it." }];
  }
  const checks: Array<Check> = [];
  const pid = runningDaemon(config, vault);
  checks.push(
    pid === undefined
      ? { ok: false, text: "The daemon isn't running. `kipi daemon install` keeps it running." }
      : { ok: true, text: `The daemon is running (pid ${pid}).` },
  );
  if (service !== undefined && !existsSync(service)) {
    checks.push({
      ok: false,
      text: "No login service: after a restart nothing syncs until `kipi daemon run`.",
    });
  }
  const swaps = canSwap(vault);
  checks.push(
    swaps
      ? { ok: true, text: "This filesystem swaps files atomically, so a save is never overwritten." }
      : {
          ok: false,
          text: "This filesystem can't swap files atomically, so remote changes to a file wait until you accept them.",
        },
  );
  for (const text of otherSyncTools(vault)) checks.push({ ok: false, text });
  for (const name of ownFiles(vault))
    checks.push({
      ok: true,
      text: `${name} is your own file, so Kipi doesn't write its guide for agents there.`,
    });
  checks.push(offlineModel(config, vault));
  if (loadConfig(config).keepSensitive)
    checks.push({
      ok: true,
      text: "This laptop keeps sensitive notes and files as plain files. `kipi sensitive off` removes them.",
    });

  const state = openState(join(vault, ".kipi", "state.db"));
  try {
    const pause = state.pause();
    if (pause) checks.push({ ok: false, text: `Paused: ${pause.reason}` });
    const client = await SyncClient.open({
      store: state.store,
      send: () => {},
      newClientId: () => crypto.randomUUID(),
      keepSensitive: true,
      schemaVersion: 0,
      appVersion: "doctor",
    });
    for (const [noteId, blocked] of client.state.blocked) {
      const at = state.pathOf(noteId) ?? noteId;
      for (const b of blocked) checks.push({ ok: false, text: `${at}: not synced: ${b.reason}` });
    }
    if (client.state.pending.length > 0) {
      checks.push({ ok: true, text: `${client.state.pending.length} changes waiting to reach the record.` });
    }
    for (const known of state.allKnown()) {
      const working = client.working(known.noteId);
      if (!swaps && working !== undefined && working !== known.text) {
        checks.push({ ok: false, text: `${known.path}: a newer version from the record waits for you.` });
      }
    }
    const icloud = inICloud(vault);
    for (const path of walkVault(vault)) {
      if (!isNote(path, icloud) || state.known(path)) continue;
      let why: string | undefined;
      try {
        const text = readNote({ root: vault }, path);
        if (isGuide(text)) continue;
        if (text === null) why = "symlinks and folders named like notes aren't synced";
        else if (text !== undefined && !swaps && parseNote(text).data["id"] === undefined) {
          why = 'this filesystem can\'t add an id safely; add "id:" with a ULID to its front-matter';
        } else if (text !== undefined) parseNote(text);
      } catch (error) {
        why = error instanceof Error ? error.message : String(error);
      }
      if (why) checks.push({ ok: false, text: `${path}: not synced: ${why}` });
    }
    checks.push(...fileChecks(vault, state.sql, loadConfig(config).files !== false));
  } finally {
    state.close();
  }
  return checks;
}

/** The vault's own `.kipi`, never one a link leads to. */
function ownMeta(vault: string): string {
  const meta = metaFolder(vault);
  if (meta === undefined && existsSync(join(vault, ".kipi")))
    throw new Error("The vault's .kipi folder is a symlink; Kipi won't write through it.");
  return meta ?? join(vault, ".kipi");
}

/** Closes documents to offline search (file-texts.ts) before anything slower or likelier to fail. */
export const closeOffline = (vault: string): void => {
  ownMeta(vault);
  closeDocuments(vault);
};

/** Takes the documents' texts and vectors off this laptop when no daemon runs to do it. */
export function forgetDocuments(
  config: string,
  vault: string,
  gone: (file: ReadFile) => boolean = () => true,
): void {
  const meta = ownMeta(vault);
  if (!existsSync(join(meta, "state.db"))) return;
  const unlock = lockVault(config, vault);
  try {
    const state = openState(join(meta, "state.db"));
    const ids = fileTexts(state.sql).drop(gone);
    checkpoint(state.sql);
    state.close();
    const { index } = openIndex(join(meta, "index.db"));
    for (const id of ids) index.dropVectors(fileOwner(id));
    index.close();
  } finally {
    unlock();
  }
}

/** What offline search does without until the daemon has embedded the rest: a page costs only its own meaning. */
export const stillToEmbed = (notesLeft: boolean, left: number): string => {
  if (notesLeft) return "; it is keyword-only until the daemon has the notes";
  return left > 0 ? "; documents are found by their words until the daemon has the rest" : "";
};

function offlineModel(config: string, vault: string): Check {
  if (loadConfig(config).offlineModel === false)
    return {
      ok: true,
      text: "Offline search is keyword-only: `kipi search --offline-model on` adds meaning.",
    };
  const mb = Math.round(MODEL_FILES.reduce((total, file) => total + file.size, 0) / 1e6);
  const hasFiles = downloaded(modelDir(config));
  const read = (name: string) => {
    const path = join(vault, ".kipi", name);
    refuseSymlinks(path);
    return existsSync(path) ? new Database(path, { readonly: true, strict: true }) : undefined;
  };
  const [state, index] = [read("state.db"), read("index.db")];
  const scratch = new Database(":memory:", { strict: true });
  let embedded = 0;
  let chunks = 0;
  let notesLeft = false;
  let failure: string | undefined;
  try {
    const sql = bunSql(scratch);
    migrate(sql);
    let held = new Set<string>();
    try {
      failure = index
        ?.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?")
        .get(EMBEDDING_FAILURE)?.value;
      held = new Set(
        index
          ?.query<{ at: string }, [string]>(
            "SELECT noteId || ' ' || key AS at FROM embeddings WHERE model = ?",
          )
          .all(LOCAL_MODEL)
          .map((row) => row.at),
      );
    } catch {}
    const count = (owner: string, all: ReadonlyArray<ChunkInput>) => {
      chunks += all.length;
      embedded += all.filter((chunk) => held.has(`${owner} ${keyOf(documentOf(chunk))}`)).length;
    };
    for (const { noteId, ...note } of state
      ?.query<Remote & { noteId: string }, []>("SELECT noteId, rev, path, raw, class FROM sync_remote")
      .all() ?? []) {
      count(noteId, chunksOf(sql, noteId, note) ?? []);
    }
    notesLeft = embedded < chunks;
    if (state?.query("SELECT 1 FROM sqlite_master WHERE name = 'file_texts'").get()) {
      const texts = fileTexts(bunSql(state));
      const documents = searchable(vault, bunSql(state));
      for (const file of texts.files())
        if (documents.has(file.id)) count(fileOwner(file.id), laptopChunks(file, texts.pages(file.id)));
    }
  } finally {
    scratch.close();
    state?.close();
    index?.close();
  }
  const progress = `EmbeddingGemma 300M (4-bit, ${mb} MB), ${embedded} of ${chunks} chunks embedded.`;
  if (failure === "unsupported")
    return {
      ok: false,
      text: `Offline search is keyword-only because this runtime lacks WebAssembly SIMD. ${progress}`,
    };
  if (failure === "error")
    return {
      ok: false,
      text: `The offline search model failed to download or run. See the daemon log. ${progress}`,
    };
  if (!hasFiles)
    return {
      ok: true,
      text: `Offline search is keyword-only until the daemon downloads its model. ${progress}`,
    };
  return {
    ok: true,
    text: `Offline search ranks by meaning with EmbeddingGemma 300M (4-bit, ${mb} MB): ${embedded} of ${chunks} chunks embedded${stillToEmbed(notesLeft, chunks - embedded)}.`,
  };
}

export function restore(vault: string, path: string, now: number, pick?: number): Array<string> {
  if (lstatSync(join(vault, ".kipi")).isSymbolicLink()) {
    throw new Error("The vault's .kipi folder is a symlink; Kipi won't write through it.");
  }
  if (!isNote(path, inICloud(vault)) || !inVault({ root: vault }, path)) {
    throw new Error(`${path} isn't a note inside the vault.`);
  }
  const state = openState(
    join(vault, ".kipi", "state.db"),
    (p) => isNote(p, inICloud(vault)) && inVault({ root: vault }, p),
  );
  try {
    const versions = state.displaced(path, now, state.known(path)?.noteId);
    if (pick === undefined) {
      return versions.map(
        (v, i) => `${i + 1}  ${new Date(v.at).toISOString()}  ${v.text.split("\n").length} lines`,
      );
    }
    const version = versions[pick - 1];
    if (!version) throw new Error(`${path} has no version ${pick}; \`kipi restore ${path}\` lists them.`);
    const current = readNote({ root: vault }, path);
    if (current === null) throw new Error(`${path} isn't a plain file; Kipi won't write through it.`);
    const noteId = state.known(path)?.noteId;
    const disk = { root: vault, aside: join(vault, ".kipi", "displaced") };
    const placed = place(disk, path, version.text, current, noteId);
    if (placed.taken) throw new Error(`${path} isn't a plain file; Kipi won't write through it.`);
    if (placed.displaced !== undefined) state.displace(path, placed.displaced, now, noteId, placed.aside);
    if (placed.unseen !== undefined) {
      throw new Error(
        `${path} changed while restoring. The restored version is in the file; the save made meanwhile is version 1 of \`kipi restore ${path}\`.`,
      );
    }
    if (placed.waiting)
      throw new Error(`This filesystem can't replace ${path} safely; copy the version in yourself.`);
    return [`Restored ${path} to the version from ${new Date(version.at).toISOString()}.`];
  } finally {
    state.close();
  }
}
