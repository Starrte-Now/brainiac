import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { bunSql } from "@kipi/base/bun";
import { callTool, fromJson, embedText, migrate, putChunks, offlineQuestion } from "@kipi/base";
import type { Answer, ChunkInput, Sql, ToolContext, ToolName, ToolOutput } from "@kipi/base";
import type { Fields } from "@kipi/core";
import { NoteParseError, parseNote } from "@kipi/core";

import { chunksOf } from "./embeddings.ts";
import { gradedAhead } from "./guards.ts";
import { documentOf, keyOf, LOCAL_MODEL, ModelMissing, ModelUnsupported } from "./model.ts";
import type { Embedder } from "./model.ts";
import { META, refuseSymlinks } from "./state.ts";
import type { Access, Meta } from "./state.ts";

export const tokenKey = (token: string) => createHash("sha256").update(`kipi-token:${token}`).digest("hex");

export interface LocalCopyOptions {
  readonly vault: string | undefined;
  readonly deviceId: string;
  readonly token: string;
  /** Read again on each call: the person may turn it off while this runs. */
  readonly keepSensitive: boolean;
  readonly background?: boolean;
  readonly now?: () => number;
  readonly model?: () => Promise<Embedder>;
}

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
  /** The setting is on, and a sync since has brought the notes it lets in. */
  readonly holdsSensitive: boolean;
  readonly notes: ReadonlyMap<string, Held>;
  embedded: number;
  unembedded: number;
}

const unreachable = "Your Kipi record can't be reached";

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
    return undefined;
  } finally {
    index?.close();
  }
}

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

function dataOf(raw: string): Fields | undefined {
  try {
    return parseNote(raw).data;
  } catch (error) {
    if (error instanceof NoteParseError) return undefined;
    throw error;
  }
}

function load(state: Database, options: LocalCopyOptions, keepSensitive: boolean): Loaded | string {
  const meta = <K extends keyof Meta>(key: K) =>
    state.query<{ value: Meta[K] }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value;
  if (meta(META.owner) !== options.deviceId)
    return `${unreachable}, and the vault's copy is another computer's, so it can't answer for this one. Nothing was read or changed.`;
  const saved = meta(META.access);
  const access = saved === undefined ? undefined : fromJson(saved);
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
  const ahead = gradedAhead(
    remote.map((note) => ({
      id: note.noteId,
      path: note.path,
      class: note.class,
      data: dataOf(note.raw) ?? {},
    })),
  );
  sql.transaction(() => {
    if (access.manifest !== null)
      sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", access.manifest);
    for (const { noteId: id, ...synced } of remote) {
      // The daemon takes these off the disk at its next start. Until then they are here, and no longer the laptop's.
      if ((synced.class === "sensitive" || ahead.has(id)) && !keepSensitive) continue;
      const note = { ...synced, class: ahead.has(id) ? "sensitive" : synced.class };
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
  // A copy last synced by a version without the mark has only the notes themselves to say so.
  const holdsSensitive =
    keepSensitive &&
    (meta(META.kept) !== undefined || ahead.size > 0 || remote.some((note) => note.class === "sensitive"));
  return { sql, db, access, syncedAt, holdsSensitive, notes, embedded: 0, unembedded };
}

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

const MODEL_RETRY_MS = 10 * 60_000;

export function localCopy(options: LocalCopyOptions) {
  const file = options.vault && join(options.vault, ".kipi", "state.db");
  let state: Database | undefined;
  let stateIno: number | undefined;
  let seen = -1;
  let kept: boolean | undefined;
  let indexSeen: string | undefined;
  let copy: Loaded | string | undefined;
  let model: Promise<Embedder> | undefined;
  let failedAt = Number.NEGATIVE_INFINITY;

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
    // Read once a call: it is the config file, and loading the copy asks about every note.
    const keepSensitive = options.keepSensitive;
    if (copy === undefined || stateVersion !== seen || kept !== keepSensitive) {
      if (typeof copy === "object") copy.db.close();
      copy = undefined;
      kept = keepSensitive;
      copy = state.transaction(load)(state, options, keepSensitive);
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

  const embedQuestion = async (words: string): Promise<Array<number> | undefined> => {
    if (!options.model || Date.now() - failedAt < MODEL_RETRY_MS) return undefined;
    try {
      model ??= options.model();
      return (await (await model).embed([embedText("query", words)]))[0];
    } catch (error) {
      model = undefined;
      if (!(error instanceof ModelMissing)) {
        failedAt = error instanceof ModelUnsupported ? Number.POSITIVE_INFINITY : Date.now();
        console.error("kipi: the offline model couldn't embed the question:", error);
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
    offline: { syncedAt: loaded.syncedAt, holdsSensitive: loaded.holdsSensitive },
    passages: true,
    ...(options.background && { background: true }),
  });

  const answer = async (path: string, name: string, args: unknown): Promise<Answer> => {
    const before = current(path);
    if (typeof before === "string") return { ok: false, error: before };
    const ctx = context(before);
    const words = before.embedded > 0 ? offlineQuestion(before.sql, name, args, ctx, LOCAL_MODEL) : undefined;
    if (words === undefined) return callTool(before.sql, name, args, ctx);

    const vector = await embedQuestion(words);
    const now = current(path);
    if (typeof now === "string") return { ok: false, error: now };
    return callTool(now.sql, name, args, {
      ...context(now),
      ...(vector && { vector, model: LOCAL_MODEL, whole: now !== before }),
    });
  };

  function call<N extends ToolName>(name: N, args: unknown): Promise<Answer<ToolOutput<N>>>;
  function call(name: string, args: unknown): Promise<Answer>;
  async function call(name: string, args: unknown): Promise<Answer> {
    if (!file || !existsSync(file))
      return {
        ok: false,
        error: `${unreachable}, and this computer keeps no local copy to answer from. Nothing was read or changed.`,
      };
    try {
      return await answer(file, name, args);
    } catch (error) {
      console.error("kipi: the local copy couldn't answer:", error);
      return {
        ok: false,
        error: `${unreachable}, and this laptop's copy couldn't be read. Nothing was changed.`,
      };
    }
  }

  return {
    call,
    close(): void {
      if (typeof copy === "object") copy.db.close();
      state?.close();
    },
  };
}
