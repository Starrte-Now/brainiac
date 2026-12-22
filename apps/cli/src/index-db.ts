import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";

import { bunSql } from "@kipi/base/bun";
import { chunkNote, CHUNKS, getNote, migrate, putChunks, putNote } from "@kipi/base";
import type { NoteClass, Sql } from "@kipi/base";
import { must, NoteParseError } from "@kipi/core";

import { codeOf } from "./errors.ts";
import { refuseSymlinks } from "./state.ts";

export const EMBEDDING_FAILURE = "offline-model-failure";
const CHUNKS_VERSION_KEY = "chunks_version";

export interface Index {
  readonly sql: Sql;
  put(note: {
    readonly id: string;
    readonly path: string;
    readonly raw: string;
    readonly class: NoteClass;
  }): void;
  classOf(id: string): NoteClass | undefined;
  drop(id: string): void;
  /** Forgets every note but these: a daemon killed between its two databases leaves some only this one has. */
  keepOnly(ids: ReadonlySet<string>): void;
  dropVectors(id: string): void;
  embeddingFailure(failure?: "unsupported" | "error"): void;
  embedded(noteId: string, model: string): Set<string>;
  embed(
    noteId: string,
    model: string,
    keep: ReadonlyArray<string>,
    add: ReadonlyMap<string, Uint8Array>,
  ): void;
  vectorNotes(): Array<string>;
  forgetVectors(keep?: string): void;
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
    db.run(`CREATE TABLE IF NOT EXISTS embeddings (
      noteId TEXT NOT NULL, model TEXT NOT NULL, key TEXT NOT NULL, q BLOB NOT NULL,
      PRIMARY KEY (noteId, model, key)) WITHOUT ROWID`);
    for (const table of ["chunks_fts_normal", "chunks_fts_sensitive"]) {
      db.run(`INSERT INTO ${table} (${table}, rank) VALUES ('secure-delete', 1)`);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function checkpoint(sql: Sql): boolean {
  try {
    const [result] = sql.all<{ busy: number }>("PRAGMA wal_checkpoint(TRUNCATE)");
    return result?.busy === 0;
  } catch (error) {
    const code = codeOf(error);
    if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") return false;
    throw error;
  }
}

export function openIndex(path: string): { readonly index: Index; readonly fresh: boolean } {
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
  const [built] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", CHUNKS_VERSION_KEY);
  if (built?.value !== CHUNKS) fresh = true;
  const remove = (id: string) => {
    putChunks(sql, id, 0, []);
    sql.all("DELETE FROM notes WHERE id = ?", id);
  };
  return {
    fresh,
    index: {
      sql,
      put({ id, path: notePath, raw, class: cls }) {
        const hash = createHash("sha256").update(raw).digest("hex");
        try {
          sql.transaction(() => {
            // A note that left this path without the index hearing of it. This is only a copy, so it never stops a save.
            for (const other of sql.all<{ id: string }>(
              "SELECT id FROM notes WHERE path = ? AND id <> ?",
              notePath,
              id,
            ))
              remove(other.id);
            putNote(sql, { id, path: notePath, raw, rev: 0, seq: 0, hash, class: cls });
            putChunks(sql, id, 0, chunkNote(must(getNote(sql, id), id)));
          });
        } catch (error) {
          if (!(error instanceof NoteParseError)) throw error;
        }
      },
      classOf(id) {
        return sql.all<{ class: NoteClass }>("SELECT class FROM notes WHERE id = ?", id)[0]?.class;
      },
      drop(id) {
        sql.transaction(() => remove(id));
        checkpoint(sql);
      },
      keepOnly(ids) {
        const strays = sql.all<{ id: string }>("SELECT id FROM notes").filter(({ id }) => !ids.has(id));
        if (strays.length === 0) return;
        sql.transaction(() => strays.forEach(({ id }) => remove(id)));
        checkpoint(sql);
      },
      dropVectors(id) {
        const { changes } = db.query("DELETE FROM embeddings WHERE noteId = ?").run(id);
        if (changes > 0) checkpoint(sql);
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
        if (changes > 0) checkpoint(sql);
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
