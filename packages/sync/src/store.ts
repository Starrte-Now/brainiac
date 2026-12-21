import { fromJson, toJson } from "@kipi/base/sql";
import type { Json, Sql } from "@kipi/base/sql";

import type { Blocked, Pending, Remote, State } from "./client.ts";

export interface Saved {
  readonly clientId: string;
  readonly lastAssigned: number;
  readonly ackedUpTo: number;
  readonly cursor: number | null;
  readonly answered: ReadonlyArray<number>;
  readonly pending: ReadonlyArray<Pending>;
  readonly blocked: ReadonlyArray<readonly [string, ReadonlyArray<Blocked>]>;
}

export interface Write {
  readonly saved: Saved;
  readonly clear: boolean;
  readonly remote: ReadonlyArray<readonly [string, Remote | null]>;
}

/**
 * Where a client keeps its state across restarts: IndexedDB in a browser, `.kipi/state.db` on a laptop.
 * A write starts before the one before it has finished, so writes must land in the order they started (an
 * IndexedDB or SQLite transaction does), and `load` must see every write started before it.
 */
export interface Store {
  load(): Promise<State | undefined>;
  write(write: Write, onSync?: () => void): Promise<void>;
}

export const toSaved = (state: State): Saved => ({
  clientId: state.clientId,
  lastAssigned: state.lastAssigned,
  ackedUpTo: state.ackedUpTo,
  cursor: state.cursor,
  answered: [...state.answered],
  pending: [...state.pending],
  blocked: [...state.blocked],
});

export const fromSaved = (saved: Saved, remote: Iterable<readonly [string, Remote]>): State => ({
  clientId: saved.clientId,
  lastAssigned: saved.lastAssigned,
  ackedUpTo: saved.ackedUpTo,
  cursor: saved.cursor,
  answered: new Set(saved.answered),
  pending: [...saved.pending],
  blocked: new Map(saved.blocked.map(([noteId, list]) => [noteId, [...list]])),
  remote: new Map(remote),
});

export function sqlStore(sql: Sql): Store {
  sql.transaction(() => {
    sql.all(
      "CREATE TABLE IF NOT EXISTS sync_client (id INTEGER PRIMARY KEY CHECK (id = 1), saved TEXT NOT NULL)",
    );
    sql.all(
      `CREATE TABLE IF NOT EXISTS sync_remote (
        noteId TEXT PRIMARY KEY, rev INTEGER NOT NULL, path TEXT NOT NULL, raw TEXT NOT NULL, class TEXT NOT NULL
      ) WITHOUT ROWID`,
    );
  });
  return {
    async load() {
      return sql.transaction(() => {
        const [row] = sql.all<{ saved: Json<Saved> }>("SELECT saved FROM sync_client");
        if (!row) return undefined;
        const notes = sql.all<Remote & { noteId: string }>("SELECT * FROM sync_remote");
        return fromSaved(
          fromJson(row.saved),
          notes.map(({ noteId, ...note }) => [noteId, note]),
        );
      });
    },
    async write({ saved, clear, remote }, onSync) {
      sql.transaction(() => {
        sql.all(
          "INSERT INTO sync_client (id, saved) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET saved = excluded.saved",
          toJson(saved),
        );
        if (clear) sql.all("DELETE FROM sync_remote");
        for (const [noteId, note] of remote) {
          if (!note) sql.all("DELETE FROM sync_remote WHERE noteId = ?", noteId);
          else
            sql.all(
              "INSERT OR REPLACE INTO sync_remote (noteId, rev, path, raw, class) VALUES (?, ?, ?, ?, ?)",
              noteId,
              note.rev,
              note.path,
              note.raw,
              note.class,
            );
        }
        onSync?.();
      });
    },
  };
}
