import { existsSync, lstatSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { inVault } from "./disk.ts";

import type { LaptopFile, LaptopPage, ReadFile, Sql } from "@kipi/base";
import { fromJson, toJson } from "@kipi/base";
import type { Json } from "@kipi/base";

type Row = Omit<ReadFile, "text"> & ReadFile["text"] & { readonly pages: Json<ReadonlyArray<LaptopPage>> };

const COLUMNS = "id, path, bytes, class, reading, mime, kind";

const fileOf = ({ reading, mime, kind, ...file }: Omit<Row, "pages">): ReadFile => ({
  ...file,
  text: { reading, mime, kind },
});

export const createTexts = (sql: Sql): void =>
  void sql.all(
    `CREATE TABLE IF NOT EXISTS file_texts (id TEXT PRIMARY KEY, path TEXT NOT NULL, bytes INTEGER NOT NULL,
      class TEXT NOT NULL, reading TEXT NOT NULL, mime TEXT NOT NULL, kind TEXT, pages TEXT NOT NULL)`,
  );

/**
 * The text of the documents in this folder, for offline search. A row is a whole document, so one is never kept in
 * part, and it is here only while the document is.
 */
export const fileTexts = (sql: Sql) => ({
  files: (): Array<ReadFile> =>
    sql.all<Omit<Row, "pages">>(`SELECT ${COLUMNS} FROM file_texts ORDER BY id`).map(fileOf),
  file(id: string): ReadFile | undefined {
    const [row] = sql.all<Omit<Row, "pages">>(`SELECT ${COLUMNS} FROM file_texts WHERE id = ?`, id);
    return row && fileOf(row);
  },
  pages(id: string): ReadonlyArray<LaptopPage> {
    const [row] = sql.all<Pick<Row, "pages">>("SELECT pages FROM file_texts WHERE id = ?", id);
    return row ? fromJson(row.pages) : [];
  },
  keep: ({ id, path, bytes, class: cls, text }: ReadFile, pages: ReadonlyArray<LaptopPage>) =>
    void sql.all(
      `INSERT OR REPLACE INTO file_texts (${COLUMNS}, pages) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      path,
      bytes,
      cls,
      text.reading,
      text.mime,
      text.kind,
      toJson(pages),
    ),
  /** Keeps the texts of these files alone, as the record has them now. Answers which changed or went. */
  keepOnly(files: ReadonlyArray<LaptopFile>): Array<string> {
    const wanted = new Map(files.flatMap((file) => (isRead(file) ? [[file.id, file] as const] : [])));
    return sql.transaction(() =>
      this.files().flatMap((had) => {
        const now = wanted.get(had.id);
        if (now?.text.reading !== had.text.reading) {
          sql.all("DELETE FROM file_texts WHERE id = ?", had.id);
          return [had.id];
        }
        if (now.path === had.path && now.class === had.class && now.text.kind === had.text.kind) return [];
        sql.all(
          "UPDATE file_texts SET path = ?, class = ?, kind = ? WHERE id = ?",
          now.path,
          now.class,
          now.text.kind,
          had.id,
        );
        return [had.id];
      }),
    );
  },
  /** Drops those `gone` says, and answers which. */
  drop(gone: (file: ReadFile) => boolean): Array<string> {
    return sql.transaction(() => {
      const ids = this.files()
        .filter(gone)
        .map((file) => file.id);
      for (const id of ids) sql.all("DELETE FROM file_texts WHERE id = ?", id);
      return ids;
    });
  },
});

/** There while every text here is one the record allowed when it last listed this laptop's files. */
const openMark = (root: string) => join(root, ".kipi", "documents-open");

export const openDocuments = (root: string): void => {
  if (!existsSync(openMark(root))) writeFileSync(openMark(root), "");
};

/** For when a text that has to go can't be deleted. Taking a file away works on a full disk, where a write doesn't. */
export const closeDocuments = (root: string): void => rmSync(openMark(root), { force: true });

/** The file at `path`, or nothing when it isn't there as a plain file inside the folder, whatever is in its way. */
export function plainFile(root: string, path: string) {
  try {
    const there = lstatSync(join(root, path));
    return there.isFile() && inVault({ root }, path) ? there : undefined;
  } catch {
    return undefined;
  }
}

/** Whether anything at all has the name, a dangling link too. */
export const isTaken = (root: string, path: string): boolean => {
  try {
    lstatSync(join(root, path));
    return true;
  } catch {
    return false;
  }
};

/**
 * The documents whose text may be searched now: those still in the folder exactly as file sync last saw them. The
 * daemon takes a text away with its document, but it may not be running, or the disk may be too full to let it.
 */
export function searchable(root: string, sql: Sql): ReadonlySet<string> {
  const tables = sql.all(
    "SELECT 1 FROM sqlite_master WHERE name IN ('file_texts', 'cloud_files', 'seen_files')",
  );
  if (tables.length < 3 || !existsSync(openMark(root))) return new Set();
  return new Set(
    sql
      .all<{ id: string; path: string; size: number; mtimeMs: number }>(
        `SELECT held.id AS id, held.path AS path, seen.size AS size, seen.mtimeMs AS mtimeMs
         FROM cloud_files AS held JOIN file_texts ON file_texts.id = held.id
           JOIN seen_files AS seen ON seen.path = held.path AND seen.sha256 = held.sha256
         WHERE held.gone = 0 ORDER BY held.id`,
      )
      .filter(({ path, size, mtimeMs }) => {
        const there = plainFile(root, path);
        return there?.size === size && there.mtimeMs === mtimeMs;
      })
      .map(({ id }) => id),
  );
}

export const isRead = (file: LaptopFile): file is ReadFile => file.text !== undefined;
