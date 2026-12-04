// Answers MCP reads from the vault's local copy while the record can't be reached (`brainiac mcp serve`). The copy
// is the sync client's remote layer in state.db: each note as the record last sent it, with its rev, so a rev
// read offline is one `update` takes online, and a search offline finds what the record's keywords would. It is
// not index.db, which indexes the files as they are now, edits the record hasn't taken included. It runs `callTool` from packages/base as the connection the daemon
// last synced with, and only for that connection's token: a narrower token gets nothing from a wider copy.
// Search ranks by meaning too once the daemon has embedded every chunk of the copy with the laptop's own model
// (embeddings.ts, kept in index.db by the text each was embedded from): the question is embedded here with the
// same model. Until then, or with the model off or missing, search is keyword-only and says so.
// Everything here comes from the vault folder, so it is input: none of it shows more than the files beside it.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { bunSql } from "@brainiac/base/bun";
import {
  callTool,
  embedText,
  migrate,
  putChunks,
  questionOf,
  type Answer,
  type Connection,
  type Sql,
} from "@brainiac/base";

import { chunksOf } from "./embeddings.ts";
import { documentOf, keyOf, LOCAL_MODEL, ModelMissing, type Embedder } from "./model.ts";
import { META, refuseSymlinks, type Access } from "./state.ts";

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

interface Loaded {
  readonly sql: Sql;
  readonly db: Database;
  readonly access: Access;
  readonly syncedAt: number;
  /** Every chunk of the copy has a vector of `LOCAL_MODEL`, so a search may rank by meaning (`mode: "hybrid"`). */
  readonly embedded: boolean;
}

const unreachable = "Your Brainiac record can't be reached";

/** The vectors index.db holds of `LOCAL_MODEL`, by key; none if the daemon hasn't made any (or made it yet). */
function vectorsIn(index: Database | undefined): Map<string, Uint8Array> {
  try {
    return new Map(
      index
        ?.query<{ key: string; q: Uint8Array }, [string]>("SELECT key, q FROM embeddings WHERE model = ?")
        .all(LOCAL_MODEL)
        .map(({ key, q }) => [key, q]),
    );
  } catch {
    return new Map(); // an index.db from before vectors: the daemon adds them on its next start
  }
}

/** The copy as of state.db now, in memory in the record's schema, or why it can't answer for `options`. */
function load(state: Database, index: Database | undefined, options: LocalCopyOptions): Loaded | string {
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
  const vectors = vectorsIn(index);
  let embedded = true;
  sql.transaction(() => {
    if (access.manifest !== null)
      sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", access.manifest);
    for (const { noteId: id, ...note } of remote) {
      // Chunked from the text the record sent, as the record chunks it, so offline search ranks as its keywords do,
      // each with the vector the daemon made from the same text.
      const chunks = chunksOf(sql, id, note)?.map((chunk) => {
        const vector = vectors.get(keyOf(documentOf(chunk)));
        if (!vector) embedded = false;
        return vector ? { ...chunk, vector } : chunk;
      });
      if (chunks) putChunks(sql, id, note.rev, chunks, LOCAL_MODEL);
    }
  });
  return { sql, db, access, syncedAt, embedded: embedded && remote.length > 0 };
}

/** Moves whenever another connection (the daemon) commits to the database. */
const version = (db: Database | undefined) =>
  db?.query<{ data_version: number }, []>("PRAGMA data_version").get()?.data_version ?? -1;

/**
 * The vault's local copy, opened on the first call. Each call sees what the daemon last stored: the copy is
 * rebuilt in memory whenever state.db changed since the call before.
 */
export function localCopy(options: LocalCopyOptions) {
  const file = options.vault && join(options.vault, ".brainiac", "state.db");
  let state: Database | undefined;
  let index: Database | undefined;
  const seen = { state: -1, index: -1 };
  let copy: Loaded | string | undefined;
  let model: Promise<Embedder> | undefined;

  /** The copy as of now: loaded again when the record's notes changed, or when new vectors may complete it. */
  const current = (path: string): Loaded | string => {
    if (!state) {
      refuseSymlinks(path);
      state = new Database(path, { readonly: true, strict: true });
    }
    const changed = copy === undefined || version(state) !== seen.state;
    if (changed || (version(index) !== seen.index && !(typeof copy === "object" && copy.embedded))) {
      if (typeof copy === "object") copy.db.close();
      // Opened again each time, so an index.db that `brainiac repair` made anew is the one read.
      index?.close();
      const at = join(dirname(path), "index.db");
      index = undefined;
      if (existsSync(at)) {
        refuseSymlinks(at);
        index = new Database(at, { readonly: true, strict: true });
      }
      copy = load(state, index, options);
      seen.state = version(state);
      seen.index = version(index);
    }
    return copy!;
  };

  /** The question's embedding with the laptop's model, or undefined: off, not there, or it failed. */
  const embedQuestion = async (words: string): Promise<number[] | undefined> => {
    if (!options.model) return undefined;
    try {
      model ??= options.model();
      return (await (await model).embed([embedText("query", words)]))[0];
    } catch (error) {
      // Missing (or just deleted) is tried again next time, once the daemon may have downloaded it.
      if (error instanceof ModelMissing) model = undefined;
      else console.error("brainiac: the offline model couldn't embed the question:", error);
      return undefined;
    }
  };

  const answer = async (path: string, name: string, args: unknown): Promise<Answer> => {
    const before = current(path);
    const words = typeof before === "object" && before.embedded ? questionOf(name, args) : undefined;
    const vector = words === undefined ? undefined : await embedQuestion(words);
    // The copy may have moved on while the question was embedded.
    const now = current(path);
    if (typeof now === "string") return { ok: false, error: now };
    const connection: Connection = {
      id: "local",
      kind: "cli",
      oauthClientId: null,
      ...now.access.grants,
      rev: 0,
      createdAt: 0,
    };
    return callTool(now.sql, name, args, {
      actor: `connection:${connection.id}`,
      connection,
      now: (options.now ?? Date.now)(),
      offline: { syncedAt: now.syncedAt, holdsSensitive: options.keepSensitive },
      ...(options.background && { background: true }),
      ...(vector && now.embedded && { vector, model: LOCAL_MODEL }),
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
      index?.close();
      state?.close();
    },
  };
}
