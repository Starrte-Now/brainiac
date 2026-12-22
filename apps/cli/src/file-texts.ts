import { lstatSync } from "node:fs";
import { join } from "node:path";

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

/**
 * The documents whose text may be searched now: those still in the folder as they came. The daemon takes a text away with its
 * document, but it may not be running, or the disk may be too full to let it.
 */
export function searchable(root: string, sql: Sql): ReadonlySet<string> {
  const tables = sql.all("SELECT 1 FROM sqlite_master WHERE name IN ('file_texts', 'cloud_files')");
  if (tables.length < 2) return new Set();
  return new Set(
    sql
      .all<{ id: string; path: string; bytes: number }>(
        "SELECT id, cloud_files.path AS path, cloud_files.bytes AS bytes FROM cloud_files JOIN file_texts USING (id) WHERE gone = 0 ORDER BY id",
      )
      .filter(({ path, bytes }) => {
        const there = lstatSync(join(root, path), { throwIfNoEntry: false });
        return there?.isFile() === true && there.size === bytes;
      })
      .map(({ id }) => id),
  );
}

export const isRead = (file: LaptopFile): file is ReadFile => file.text !== undefined;
