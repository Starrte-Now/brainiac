import type { Sql } from "@kipi/base";

import type { Copy } from "./disk.ts";

/** A file the record is known to hold. */
export interface HeldFile extends Copy {
  readonly id: string;
  /** Where it is on this laptop. */
  readonly path: string;
  /** Where the record last had it, for a file that came from there. None while it is being placed. */
  readonly place: string | null;
  /** The person saved it here themselves, so nothing the record decides ever removes or moves it. */
  readonly own: boolean;
  /** Deleted or changed here since, so it isn't downloaded again until the person asks. */
  readonly gone: boolean;
}

type HeldRow = Omit<HeldFile, "own" | "gone"> & { readonly own: number; readonly gone: number };

/** What the person said about a file waiting to upload. */
export type Choice = "asked" | "upload" | "keep";

export interface SeenFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
  readonly choice: Choice | null;
}

export interface Issue {
  readonly path: string;
  readonly why: string;
  readonly failed: boolean;
}

const NOTES = {
  started: "filesStarted",
  pause: "filesPause",
  refused: "filesRefused",
  error: "filesError",
  /** This laptop kept sensitive files, so some may be here. */
  sensitive: "filesSensitive",
} as const;

export function fileStore(sql: Sql) {
  sql.transaction(() => {
    sql.all(
      `CREATE TABLE IF NOT EXISTS cloud_files (id TEXT PRIMARY KEY, path TEXT NOT NULL, place TEXT,
        sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, own INTEGER NOT NULL, gone INTEGER NOT NULL)`,
    );
    sql.all(
      `CREATE TABLE IF NOT EXISTS seen_files (path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtimeMs REAL NOT NULL,
        sha256 TEXT NOT NULL, choice TEXT)`,
    );
    sql.all(
      "CREATE TABLE IF NOT EXISTS file_issues (path TEXT PRIMARY KEY, why TEXT NOT NULL, failed INTEGER NOT NULL)",
    );
  });
  return {
    held: (): Array<HeldFile> =>
      sql
        .all<HeldRow>("SELECT * FROM cloud_files ORDER BY path")
        .map((row) => ({ ...row, own: row.own === 1, gone: row.gone === 1 })),
    hold: ({ id, path, place, sha256, bytes, own, gone }: HeldFile) =>
      void sql.all(
        "INSERT OR REPLACE INTO cloud_files (id, path, place, sha256, bytes, own, gone) VALUES (?, ?, ?, ?, ?, ?, ?)",
        id,
        path,
        place,
        sha256,
        bytes,
        own ? 1 : 0,
        gone ? 1 : 0,
      ),
    drop: (id: string) => void sql.all("DELETE FROM cloud_files WHERE id = ?", id),
    dropGone: () => void sql.all("DELETE FROM cloud_files WHERE gone = 1"),

    seen: (): Array<SeenFile> => sql.all<SeenFile>("SELECT * FROM seen_files"),
    see: ({ path, size, mtimeMs, sha256 }: Omit<SeenFile, "choice">) =>
      void sql.all(
        `INSERT INTO seen_files (path, size, mtimeMs, sha256) VALUES (?, ?, ?, ?)
         ON CONFLICT (path) DO UPDATE SET size = excluded.size, mtimeMs = excluded.mtimeMs, sha256 = excluded.sha256`,
        path,
        size,
        mtimeMs,
        sha256,
      ),
    choose: (path: string, choice: Choice | null) =>
      void sql.all("UPDATE seen_files SET choice = ? WHERE path = ?", choice, path),
    answer: (choice: Choice) =>
      void sql.all("UPDATE seen_files SET choice = ? WHERE choice = 'asked'", choice),
    unsee: (path: string) =>
      void sql.all("DELETE FROM seen_files WHERE path = ? AND (choice IS NULL OR choice != 'keep')", path),
    forgetHashes: () => void sql.all("UPDATE seen_files SET size = -1"),

    issues: (): Array<Issue> =>
      sql
        .all<Omit<Issue, "failed"> & { failed: number }>("SELECT * FROM file_issues ORDER BY path")
        .map((row) => ({ ...row, failed: row.failed === 1 })),
    setIssues: (issues: Iterable<Issue>) =>
      sql.transaction(() => {
        sql.all("DELETE FROM file_issues");
        for (const { path, why, failed } of issues)
          sql.all(
            "INSERT OR REPLACE INTO file_issues (path, why, failed) VALUES (?, ?, ?)",
            path,
            why,
            failed ? 1 : 0,
          );
      }),

    note: (name: keyof typeof NOTES): string | undefined =>
      sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", NOTES[name])[0]?.value,
    setNote: (name: keyof typeof NOTES, value: string | undefined) => {
      if (value === undefined) sql.all("DELETE FROM meta WHERE key = ?", NOTES[name]);
      else sql.all("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", NOTES[name], value);
    },
  };
}

export type FileStore = ReturnType<typeof fileStore>;
