// Answers MCP reads from the vault's local copy while the record can't be reached (`brainiac mcp serve`). The copy
// is the sync client's remote layer in state.db: each note as the record last sent it, with its rev, so a rev
// read offline is one `update` takes online, and a search offline finds what the record's keywords would. It is
// not index.db, which indexes the files as they are now, edits the record hasn't taken included. It runs `callTool` from packages/base as the connection the daemon
// last synced with, and only for that connection's token: a narrower token gets nothing from a wider copy.
// Search ranks by meaning too once the daemon has embedded the chunks a search covers with the laptop's own model
// (embeddings.ts, kept in index.db by the text each was embedded from): the question is embedded here with the
// same model. Until then, or with the model off or missing, search is keyword-only and says so.
// Everything here comes from the vault folder, so it is input: none of it shows more than the files beside it.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { bunSql } from "@brainiac/base/bun";
import { callTool, embedText, migrate, putChunks, offlineSearchQuestion } from "@brainiac/base";
import type { Answer, ChunkInput, Sql, ToolContext } from "@brainiac/base";
import { holdsGrades, isUlid, NoteParseError, parseNote, pathKey, resolveRelation } from "@brainiac/core";

import { chunksOf } from "./embeddings.ts";
import { documentOf, keyOf, LOCAL_MODEL, ModelMissing, ModelUnsupported } from "./model.ts";
import type { Embedder } from "./model.ts";
import { META, refuseSymlinks } from "./state.ts";
import type { Access } from "./state.ts";

/** What state.db keeps to say which token the copy was synced with, without keeping the token. */
export const tokenKey = (token: string) =>
  createHash("sha256").update(`brainiac-token:${token}`).digest("hex");

export interface LocalCopyOptions {
  /** The vault folder, if this computer keeps one. */
  readonly vault: string | undefined;
  readonly deviceId: string;
  /** The token the caller holds; the copy answers only if the daemon synced with it. */
  readonly token: string;
  readonly keepSensitive: boolean;
  /** Nobody is there (the daemon's filer): narrowed as the record narrows it. */
  readonly background?: boolean;
  readonly now?: () => number;
  /**
   * Opens the laptop's model for questions, on the first search that can use it; absent while the model is off.
   * A rejection with `ModelMissing` (not downloaded, or deleted for failing its hash) is tried again next time.
   */
  readonly model?: () => Promise<Embedder>;
}

/** A note of the copy: its chunks, each with the key its vector is kept under, and how many have one so far. */
interface Held {
  readonly rev: number;
  readonly chunks: ReadonlyArray<ChunkInput & { readonly key: string }>;
  attached: number;
}

interface Loaded {
  readonly sql: Sql;
  readonly db: Database;
  readonly access: Access;
  readonly syncedAt: number;
  readonly notes: ReadonlyMap<string, Held>;
  /** Chunks of the copy with a vector: none, and a question isn't worth embedding. */
  embedded: number;
  /** Chunks with no vector yet: while any are left, new ones from the daemon are attached. */
  unembedded: number;
}

const unreachable = "Your Brainiac record can't be reached";

/**
 * The vectors index.db holds of `LOCAL_MODEL`, by note and text key. Read through a connection of its own, closed at once, so an
 * index.db that `brainiac repair` made anew is the one read, never a handle on the old file.
 */
function vectorsAt(path: string): Map<string, Uint8Array> | undefined {
  let index: Database | undefined;
  try {
    if (!existsSync(path)) return new Map();
    refuseSymlinks(path);
    index = new Database(path, { readonly: true, strict: true });
    return new Map(
      index
        .query<{ key: string; q: Uint8Array }, [string]>(
          "SELECT noteId || ' ' || key AS key, q FROM embeddings WHERE model = ?",
        )
        .all(LOCAL_MODEL)
        .map(({ key, q }) => [key, q]),
    );
  } catch {
    return undefined; // retry on the next call; the synced copy can still answer by keyword
  } finally {
    index?.close();
  }
}

/** Changes whenever the daemon commits to index.db, or it is made anew: its files' identity, size and time. */
const stamp = (path: string) =>
  ["", "-wal"]
    .map((suffix) => {
      try {
        const { ino, size, mtimeMs } = statSync(`${path}${suffix}`);
        return `${ino}:${size}:${mtimeMs}`;
      } catch {
        return "";
      }
    })
    .join("|");

function dataOf(raw: string): Record<string, unknown> | undefined {
  try {
    return parseNote(raw).data;
  } catch (error) {
    if (error instanceof NoteParseError) return undefined;
    throw error;
  }
}

/**
 * The synced normal notes that count as sensitive already, as the record's grades migration will make them: those
 * holding grades, and the questions about them (contract §5).
 */
function gradedAhead(
  remote: ReadonlyArray<{ noteId: string; path: string; raw: string; class: string }>,
): Set<string> {
  const normal = remote.filter((note) => note.class === "normal");
  const graded = normal.filter((note) => {
    const data = dataOf(note.raw);
    return data !== undefined && holdsGrades(data);
  });
  const ids = new Set(graded.map((note) => note.noteId));
  const paths = new Set(graded.map((note) => pathKey(note.path)));
  for (const note of normal) {
    const about = dataOf(note.raw);
    if (about?.["type"] !== "Question" || typeof about["about"] !== "string") continue;
    const target = about["about"];
    let key: string | undefined;
    try {
      key = isUlid(target) ? undefined : pathKey(resolveRelation(note.path, target));
    } catch {} // a relation that names no path names no note
    if (isUlid(target) ? ids.has(target) : key !== undefined && paths.has(key)) ids.add(note.noteId);
  }
  return ids;
}

/** The copy as of state.db now, in memory in the record's schema, or why it can't answer for `options`. */
function load(state: Database, options: LocalCopyOptions): Loaded | string {
  const meta = (key: string) =>
    state.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value;
  if (meta(META.owner) !== options.deviceId)
    return `${unreachable}, and the vault's copy is another computer's, so it can't answer for this one. Nothing was read or changed.`;
  const saved = meta(META.access);
  const access: Access | undefined = saved === undefined ? undefined : JSON.parse(saved);
  const syncedAt = Number(meta(META.syncedAt));
  if (access?.token !== tokenKey(options.token) || !Number.isFinite(syncedAt))
    return `${unreachable}, and this laptop's copy hasn't synced as this connection yet, so it can't answer for it. Nothing was read or changed.`;
  const db = new Database(":memory:", { strict: true });
  const sql = bunSql(db);
  migrate(sql);
  const remote = state
    .query<{ noteId: string; rev: number; path: string; raw: string; class: "normal" | "sensitive" }, []>(
      "SELECT noteId, rev, path, raw, class FROM sync_remote",
    )
    .all();
  const notes = new Map<string, Held>();
  const ahead = gradedAhead(remote);
  sql.transaction(() => {
    if (access.manifest !== null)
      sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", access.manifest);
    for (const { noteId: id, ...synced } of remote) {
      // A copy synced before grades were sensitive holds them as normal until the record's next word: they count
      // as sensitive here already (contract §5), and a laptop that keeps no sensitive notes doesn't answer from them.
      if (ahead.has(id) && !options.keepSensitive) continue;
      const note = { ...synced, class: ahead.has(id) ? "sensitive" : synced.class };
      // Chunked from the text the record sent, as the record chunks it, so offline search ranks as its keywords do.
      const chunks = chunksOf(sql, id, note);
      if (!chunks) continue;
      putChunks(sql, id, note.rev, chunks);
      notes.set(id, {
        rev: note.rev,
        chunks: chunks.map((chunk) => ({ ...chunk, key: `${id} ${keyOf(documentOf(chunk))}` })),
        attached: 0,
      });
    }
  });
  const unembedded = [...notes.values()].reduce((total, note) => total + note.chunks.length, 0);
  return { sql, db, access, syncedAt, notes, embedded: 0, unembedded };
}

/** Gives the copy's chunks the vectors the daemon has made of the same text since they were last looked for. */
function attach(copy: Loaded, vectors: ReadonlyMap<string, Uint8Array>): void {
  copy.sql.transaction(() => {
    for (const [id, note] of copy.notes) {
      if (note.attached === note.chunks.length) continue;
      const found = note.chunks.filter((chunk) => vectors.has(chunk.key)).length;
      if (found === note.attached) continue;
      putChunks(
        copy.sql,
        id,
        note.rev,
        note.chunks.map(({ key, ...chunk }) => {
          const vector = vectors.get(key);
          return vector ? { ...chunk, vector } : chunk;
        }),
        LOCAL_MODEL,
      );
      copy.embedded += found - note.attached;
      copy.unembedded -= found - note.attached;
      note.attached = found;
    }
  });
}

/** Moves whenever another connection (the daemon) commits to the database. */
const version = (db: Database) =>
  db.query<{ data_version: number }, []>("PRAGMA data_version").get()?.data_version ?? -1;

/** After the model fails for a reason other than not being there, it is tried again this much later. */
const MODEL_RETRY_MS = 10 * 60_000;

/**
 * The vault's local copy, opened on the first call. Each call sees what the daemon last stored: the copy is
 * rebuilt in memory whenever state.db changed since the call before, and given new vectors as they land.
 */
export function localCopy(options: LocalCopyOptions) {
  const file = options.vault && join(options.vault, ".brainiac", "state.db");
  let state: Database | undefined;
  let stateIno: number | undefined;
  let seen = -1;
  let indexSeen: string | undefined;
  let copy: Loaded | string | undefined;
  let model: Promise<Embedder> | undefined;
  let failedAt = Number.NEGATIVE_INFINITY;

  /** The copy as of now: loaded again when the record's notes changed, or when state.db was recreated. */
  const current = (path: string): Loaded | string => {
    const ino = statSync(path).ino;
    if (state && stateIno !== ino) {
      state.close();
      state = undefined;
      seen = -1;
    }
    if (!state) {
      refuseSymlinks(path);
      state = new Database(path, { readonly: true, strict: true });
      stateIno = ino;
    }
    const stateVersion = version(state);
    if (copy === undefined || stateVersion !== seen) {
      if (typeof copy === "object") copy.db.close();
      // Read the grant, last-sync time and remote rows from one SQLite snapshot.
      copy = state.transaction(load)(state, options);
      seen = stateVersion;
      indexSeen = undefined;
    }
    if (options.model && typeof copy === "object" && copy.unembedded > 0) {
      const index = join(dirname(path), "index.db");
      const indexVersion = stamp(index);
      if (indexVersion !== indexSeen) {
        const vectors = vectorsAt(index);
        if (vectors) {
          attach(copy, vectors);
          indexSeen = indexVersion;
        }
      }
    }
    return copy;
  };

  /** The question's embedding with the laptop's model, or undefined: off, not there, or it failed. */
  const embedQuestion = async (words: string): Promise<Array<number> | undefined> => {
    if (!options.model || Date.now() - failedAt < MODEL_RETRY_MS) return undefined;
    try {
      model ??= options.model();
      return (await (await model).embed([embedText("query", words)]))[0];
    } catch (error) {
      model = undefined;
      // Missing (or just deleted) is tried again next time, once the daemon may have downloaded it.
      if (!(error instanceof ModelMissing)) {
        failedAt = error instanceof ModelUnsupported ? Number.POSITIVE_INFINITY : Date.now();
        console.error("brainiac: the offline model couldn't embed the question:", error);
      }
      return undefined;
    }
  };

  const context = (loaded: Loaded): ToolContext => ({
    actor: "connection:local",
    connection: {
      id: "local",
      kind: "cli",
      oauthClientId: null,
      ...loaded.access.grants,
      directReads: false,
      ...(loaded.access.grants.selected && {
        selection: { notes: [...loaded.notes.keys()], types: [], folders: [] },
      }),
      rev: 0,
      createdAt: 0,
    },
    now: (options.now ?? Date.now)(),
    offline: { syncedAt: loaded.syncedAt, holdsSensitive: options.keepSensitive },
    ...(options.background && { background: true }),
  });

  const answer = async (path: string, name: string, args: unknown): Promise<Answer> => {
    const before = current(path);
    if (typeof before === "string") return { ok: false, error: before };
    const ctx = context(before);
    const words =
      name === "search" && before.embedded > 0
        ? offlineSearchQuestion(before.sql, args, ctx, LOCAL_MODEL)
        : undefined;
    if (words === undefined) return callTool(before.sql, name, args, ctx);

    const vector = await embedQuestion(words);
    // Sync can change what this caller sees while the model works. Search checks coverage again.
    const now = current(path);
    if (typeof now === "string") return { ok: false, error: now };
    return callTool(now.sql, name, args, {
      ...context(now),
      ...(vector && { vector, model: LOCAL_MODEL, whole: now !== before }),
    });
  };

  return {
    async call(name: string, args: unknown): Promise<Answer> {
      if (!file || !existsSync(file))
        return {
          ok: false,
          error: `${unreachable}, and this computer keeps no local copy to answer from. Nothing was read or changed.`,
        };
      try {
        return await answer(file, name, args);
      } catch (error) {
        console.error("brainiac: the local copy couldn't answer:", error);
        return {
          ok: false,
          error: `${unreachable}, and this laptop's copy couldn't be read. Nothing was changed.`,
        };
      }
    },
    close(): void {
      if (typeof copy === "object") copy.db.close();
      state?.close();
    },
  };
}
