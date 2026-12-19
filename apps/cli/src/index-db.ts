// `.brainiac/index.db`: the local copy's search index, in the record's own schema (packages/base), so local
// answers run the same queries as the cloud, and the vectors the laptop's own model made (`embeddings`). Derived
// from the files and the record's notes, so it is never repaired, only rebuilt.
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";

import { bunSql } from "@brainiac/base/bun";
import { chunkNote, CHUNKS, getNote, migrate, putChunks, putNote } from "@brainiac/base";
import type { NoteClass, Sql } from "@brainiac/base";
import { NoteParseError } from "@brainiac/core";

import { refuseSymlinks } from "./state.ts";

export const EMBEDDING_FAILURE = "offline-model-failure";
/** Distinct from `search.ts`'s `meta['chunks']` cache invalidation UUID so edits don't force a rebuild on restart. */
const CHUNKS_VERSION_KEY = "chunks_version";

export interface Index {
  readonly sql: Sql;
  put(note: {
    readonly id: string;
    readonly path: string;
    readonly raw: string;
    readonly class: NoteClass;
  }): void;
  /** The privacy class currently indexed for `id`, or undefined if not indexed. */
  classOf(id: string): NoteClass | undefined;
  drop(id: string): void;
  /** Forgets only the synced note's vectors, even if the daemon has paused changes to the files. */
  dropVectors(id: string): void;
  embeddingFailure(failure?: "unsupported" | "error"): void;
  /** The keys (`keyOf`) of the note's chunks with a vector of `model`. */
  embedded(noteId: string, model: string): Set<string>;
  /** Adds the note's new vectors and forgets the ones of `model` whose key isn't in `keep`, in one transaction. */
  embed(
    noteId: string,
    model: string,
    keep: ReadonlyArray<string>,
    add: ReadonlyMap<string, Uint8Array>,
  ): void;
  /** The notes that have any vector. */
  vectorNotes(): Array<string>;
  /** Forgets every vector of any model but `keep` (a new model), or all of them (the model turned off). */
  forgetVectors(keep?: string): void;
  /** Records that every file is indexed with this release's chunking, after a fresh index is filled. */
  built(): void;
  close(): void;
}

function open(path: string): Database {
  const db = new Database(path, { create: true, strict: true });
  try {
    db.run("PRAGMA journal_mode = WAL");
    db.run("PRAGMA secure_delete = ON");
    const [check] = db.query<{ quick_check: string }, []>("PRAGMA quick_check").all();
    if (check?.quick_check !== "ok") throw new Error(`index check: ${check?.quick_check}`);
    migrate(bunSql(db), { data: false });
    // By the text a chunk was embedded from, so the offline copy (offline.ts) finds a vector for the record's
    // version of a note, and by note, so a note leaving the device takes its vectors with it.
    db.run(`CREATE TABLE IF NOT EXISTS embeddings (
      noteId TEXT NOT NULL, model TEXT NOT NULL, key TEXT NOT NULL, q BLOB NOT NULL,
      PRIMARY KEY (noteId, model, key)) WITHOUT ROWID`);
    // A dropped note's text is overwritten in the full-text index too, not left in its old segments.
    for (const table of ["chunks_fts_normal", "chunks_fts_sensitive"]) {
      db.run(`INSERT INTO ${table} (${table}, rank) VALUES ('secure-delete', 1)`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Opens the index at `path`. One that is missing, or fails its integrity check or its migration, is made again
 * empty; `fresh` is then true and the caller re-indexes every file. So it is when the index was built with
 * another chunking (`CHUNKS`), so local keyword search finds what the cloud's does.
 */
export function openIndex(path: string): { readonly index: Index; readonly fresh: boolean } {
  // Derived, so a symlink in its place (SQLite would write where it leads) is just removed, the link itself.
  try {
    refuseSymlinks(path);
  } catch {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${path}${suffix}`, { force: true });
  }
  let db: Database;
  let fresh = !existsSync(path);
  try {
    db = open(path);
  } catch {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    db = open(path);
    fresh = true;
  }
  const sql = bunSql(db);
  const truncateLog = () => {
    try {
      sql.all("PRAGMA wal_checkpoint(TRUNCATE)");
    } catch {} // a reader holds it: the next drop or close clears it
  };
  // Recorded only once a rebuild is done (`built`), so one cut short starts over.
  const [built] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", CHUNKS_VERSION_KEY);
  if (built?.value !== CHUNKS) fresh = true;
  return {
    fresh,
    index: {
      sql,
      put({ id, path: notePath, raw, class: cls }) {
        const hash = createHash("sha256").update(raw).digest("hex");
        try {
          sql.transaction(() => {
            putNote(sql, { id, path: notePath, raw, rev: 0, seq: 0, hash, class: cls });
            putChunks(sql, id, 0, chunkNote(getNote(sql, id)!));
          });
        } catch (error) {
          // Front-matter that doesn't parse keeps its last good entry; the record says what is wrong with it.
          if (!(error instanceof NoteParseError)) throw error;
        }
      },
      classOf(id) {
        return sql.all<{ class: NoteClass }>("SELECT class FROM notes WHERE id = ?", id)[0]?.class;
      },
      drop(id) {
        sql.transaction(() => {
          putChunks(sql, id, 0, []);
          sql.all("DELETE FROM notes WHERE id = ?", id);
        });
        truncateLog();
      },
      dropVectors(id) {
        const { changes } = db.query("DELETE FROM embeddings WHERE noteId = ?").run(id);
        if (changes > 0) truncateLog();
      },
      embeddingFailure(failure) {
        if (failure === undefined) sql.all("DELETE FROM meta WHERE key = ?", EMBEDDING_FAILURE);
        else
          sql.all(
            "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            EMBEDDING_FAILURE,
            failure,
          );
      },
      embedded(noteId, model) {
        return new Set(
          sql
            .all<{ key: string }>("SELECT key FROM embeddings WHERE noteId = ? AND model = ?", noteId, model)
            .map((row) => row.key),
        );
      },
      embed(noteId, model, keep, add) {
        sql.transaction(() => {
          for (const [key, q] of add)
            sql.all(
              "INSERT OR REPLACE INTO embeddings (noteId, model, key, q) VALUES (?, ?, ?, ?)",
              noteId,
              model,
              key,
              q,
            );
          sql.all(
            "DELETE FROM embeddings WHERE noteId = ? AND model = ? AND key NOT IN (SELECT value FROM json_each(?))",
            noteId,
            model,
            JSON.stringify(keep),
          );
        });
      },
      vectorNotes() {
        return sql.all<{ noteId: string }>("SELECT DISTINCT noteId FROM embeddings").map((row) => row.noteId);
      },
      forgetVectors(keep) {
        const { changes } = db.query("DELETE FROM embeddings WHERE model IS NOT ?").run(keep ?? null);
        if (changes > 0) truncateLog();
      },
      built() {
        sql.all(
          "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          CHUNKS_VERSION_KEY,
          CHUNKS,
        );
      },
      close: () => db.close(),
    },
  };
}
