import { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";

import { bunSql } from "@kipi/base/bun";
import { fromJson, toJson } from "@kipi/base";
import type { Json, Sql } from "@kipi/base";
import { isUlid } from "@kipi/core";
import type { Grants } from "@kipi/core";
import { sqlStore } from "@kipi/sync";
import type { Store } from "@kipi/sync";

import { createTexts } from "./file-texts.ts";

export const DISPLACED_MS = 7 * 24 * 60 * 60_000;

export interface Known {
  readonly path: string;
  readonly noteId: string;
  readonly text: string;
}

export interface Displaced {
  readonly id: number;
  readonly path: string;
  readonly text: string;
  readonly at: number;
  readonly noteId: string | null;
  readonly file: string | null;
}

export interface Access {
  readonly token: string;
  readonly grants: Grants;
  readonly manifest: string | null;
}

export const META = {
  owner: "owner",
  access: "access",
  syncedAt: "syncedAt",
  kept: "keptSensitive",
  wrote: "wrote",
} as const;

export interface Pause {
  readonly reason: string;
  readonly at: number;
}

type Aside = Displaced & { readonly file: string };

export type Meta = {
  owner: string;
  access: Json<Access>;
  syncedAt: string;
  /** Whether the last sync was one that kept sensitive notes, so the copy holds them. */
  keptSensitive: "1";
  wrote: string;
  pause: Json<Pause>;
};

export interface State {
  readonly sql: Sql;
  readonly store: Store;
  known(path: string): Known | undefined;
  pathOf(noteId: string): string | undefined;
  allKnown(): Array<Known>;
  knownCount(): number;
  setKnown(known: Known): void;
  forget(path: string): void;
  displace(path: string, text: string, now: number, noteId?: string, file?: string): void;
  displaced(path: string, now: number, noteId?: string): Array<Displaced>;
  asides(): Array<Aside>;
  purgeUnmapped(): void;
  cachedIds(): Array<string>;
  pathsOf(noteId: string): Array<string>;
  checked(id: number): void;
  drop(id: number): void;
  purgeDisplaced(noteId: string, except?: ReadonlyArray<number>): Array<string>;
  owner(): string | undefined;
  setOwner(deviceId: string): void;
  pause(): Pause | undefined;
  setPause(pause: Pause | undefined): void;
  access(): Access | undefined;
  setAccess(access: Access | undefined): void;
  synced(at: number, keepsSensitive: boolean): void;
  /** The journal whose writes this state includes (journal.ts). */
  wrote(): string | undefined;
  setWrote(journal: string): void;
  /** The copy holds no sensitive notes from now on. */
  keepsNone(): void;
  reset(): void;
  close(): void;
}

export function refuseSymlinks(path: string): void {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    let link = false;
    try {
      link = lstatSync(`${path}${suffix}`).isSymbolicLink();
    } catch {}
    if (link) throw new Error(`${path}${suffix} is a symlink; Kipi won't open it.`);
  }
}

export function openState(path: string, safePath: (path: string) => boolean = () => true): State {
  refuseSymlinks(path);
  const safe = (p: string, noteId = "") => safePath(p) && (noteId === "" || isUlid(noteId));
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA secure_delete = ON");
  const sql = bunSql(db);
  sql.transaction(() => {
    sql.all(
      "CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, noteId TEXT NOT NULL, text TEXT NOT NULL)",
    );
    sql.all("CREATE INDEX IF NOT EXISTS files_note ON files (noteId)");
    sql.all(
      "CREATE TABLE IF NOT EXISTS displaced (id INTEGER PRIMARY KEY, path TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, noteId TEXT, file TEXT)",
    );
    sql.all("CREATE INDEX IF NOT EXISTS displaced_path ON displaced (path, at)");
    sql.all("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    createTexts(sql);
  });
  const store = sqlStore(sql);
  const meta = <K extends keyof Meta>(key: K) =>
    sql.all<{ value: Meta[K] }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value;
  const setMeta = <K extends keyof Meta>(key: K, value: Meta[K] | undefined) => {
    if (value === undefined) sql.all("DELETE FROM meta WHERE key = ?", key);
    else sql.all("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, value);
  };
  return {
    sql,
    store,
    known: (p) => {
      const row = safe(p) ? sql.all<Known>("SELECT * FROM files WHERE path = ?", p)[0] : undefined;
      return row && safe(row.path, row.noteId) ? row : undefined;
    },
    pathOf: (noteId) =>
      sql
        .all<{ path: string }>("SELECT path FROM files WHERE noteId = ?", noteId)
        .find((row) => safe(row.path))?.path,
    allKnown: () =>
      sql.all<Known>("SELECT * FROM files ORDER BY path").filter((row) => safe(row.path, row.noteId)),
    knownCount: () => sql.all<{ n: number }>("SELECT count(*) AS n FROM files")[0]?.n ?? 0,
    setKnown: ({ path: p, noteId, text }) =>
      void sql.all("INSERT OR REPLACE INTO files (path, noteId, text) VALUES (?, ?, ?)", p, noteId, text),
    forget: (p) => void sql.all("DELETE FROM files WHERE path = ?", p),
    displace(p, text, now, noteId, file) {
      sql.transaction(() => {
        sql.all("DELETE FROM displaced WHERE at <= ? AND file IS NULL", now - DISPLACED_MS);
        sql.all(
          "INSERT INTO displaced (path, text, at, noteId, file) VALUES (?, ?, ?, ?, ?)",
          p,
          text,
          now,
          noteId ?? null,
          file ?? null,
        );
      });
    },
    purgeUnmapped: () => void sql.all("DELETE FROM displaced WHERE noteId IS NULL AND file IS NULL"),
    pathsOf: (noteId) =>
      sql
        .all<{ path: string }>("SELECT path FROM files WHERE noteId = ?", noteId)
        .filter((row) => safe(row.path, noteId))
        .map((row) => row.path),
    cachedIds: () =>
      sql
        .all<{ noteId: string }>(
          "SELECT noteId FROM files UNION SELECT noteId FROM displaced WHERE noteId IS NOT NULL",
        )
        .map((row) => row.noteId),
    asides: () => sql.all<Aside>("SELECT * FROM displaced WHERE file IS NOT NULL ORDER BY id"),
    checked: (id) => void sql.all("UPDATE displaced SET file = NULL WHERE id = ?", id),
    drop: (id) => void sql.all("DELETE FROM displaced WHERE id = ?", id),
    purgeDisplaced: (noteId, except = []) =>
      sql
        .all<{ file: string | null }>(
          "DELETE FROM displaced WHERE ((noteId IS NULL AND path IN (SELECT path FROM files WHERE noteId = ?)) OR noteId = ?) AND id NOT IN (SELECT value FROM json_each(?)) RETURNING file",
          noteId,
          noteId,
          JSON.stringify(except),
        )
        .flatMap((row) => (row.file ? [row.file] : [])),
    displaced: (p, now, noteId) =>
      sql.all<Displaced>(
        "SELECT * FROM displaced WHERE (path = ? OR noteId = ?) AND at > ? ORDER BY at DESC, id DESC",
        p,
        noteId ?? null,
        now - DISPLACED_MS,
      ),
    owner: () => meta(META.owner),
    setOwner: (deviceId) => setMeta(META.owner, deviceId),
    access() {
      const value = meta(META.access);
      return value === undefined ? undefined : fromJson(value);
    },
    setAccess: (access) => setMeta(META.access, access && toJson(access)),
    wrote: () => meta(META.wrote),
    setWrote: (journal) => setMeta(META.wrote, journal),
    keepsNone: () => setMeta(META.kept, undefined),
    synced: (at, keepsSensitive) => {
      setMeta(META.syncedAt, String(at));
      setMeta(META.kept, keepsSensitive ? "1" : undefined);
    },
    pause() {
      const value = meta("pause");
      return value === undefined ? undefined : fromJson(value);
    },
    setPause: (pause) => setMeta("pause", pause && toJson(pause)),
    reset() {
      sql.transaction(() => {
        for (const table of ["sync_client", "sync_remote", "files", "file_texts"])
          sql.all(`DELETE FROM ${table}`);
        for (const key of [META.access, META.syncedAt, META.kept]) setMeta(key, undefined);
        sql.all("UPDATE displaced SET file = NULL");
      });
    },
    close: () => db.close(),
  };
}
