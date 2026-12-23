import { createHash } from "node:crypto";

import { principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { namedFiles } from "./notes.ts";
import { extracts, PIPELINE } from "./pages.ts";
import { chunkFile, fileOwner } from "./search.ts";
import type { ChunkInput } from "./search.ts";
import type { Sql } from "./sql.ts";
import { getFile, placedFiles } from "./vault.ts";
import type { FileRow } from "./vault.ts";

/** A file a laptop may keep on disk (docs/internals/01_contract.md, "What a laptop copy holds"). */
export interface LaptopFile {
  readonly id: string;
  readonly path: string;
  readonly bytes: number;
  readonly class: "normal" | "sensitive";
  /** There when the file's text is read, for offline search. */
  readonly text?: LaptopText;
}

interface LaptopText {
  /** Which reading of the file it is. The same bytes can be read again, and say something else. */
  readonly reading: string;
  readonly mime: string;
  readonly kind: string | null;
}

export interface LaptopPage {
  readonly page: number;
  readonly text: string;
}

type Cleared<F> = F & { readonly class: LaptopFile["class"] };

/** A file counts as a vault document until its checks have finished clean and the person has said what it is. */
const isCleared = <F extends FileRow>(file: F): file is Cleared<F> =>
  (file.class === "normal" || file.class === "sensitive") &&
  file.checks === "clean" &&
  file.confirmedAt !== null &&
  (!extracts(file.mime) || file.pipelineVersion >= PIPELINE);

/** `keepsSensitive` is the device's own setting: it can only narrow what the connection was granted. */
export function laptopFiles(
  sql: Sql,
  connection: Connection,
  keepsSensitive: boolean,
  candidates: ReadonlyArray<FileRow> = placedFiles(sql),
): Array<LaptopFile> {
  const sensitive = connection.sensitive && keepsSensitive;
  const named = namedFiles(sql, { ...principalOf(connection), sensitive });
  return candidates
    .filter(isCleared)
    .filter((file) => (sensitive || file.class === "normal") && named.has(file.sha256))
    .flatMap(({ sha256: id, path, bytes, class: cls, reading, mime, kind }) =>
      path === null
        ? []
        : [{ id, path, bytes, class: cls, ...(reading !== null && { text: { reading, mime, kind } }) }],
    );
}

/** The text of a file this laptop may keep, page by page, and which reading it is. */
export function laptopFileText(
  sql: Sql,
  connection: Connection,
  keepsSensitive: boolean,
  id: string,
): { readonly reading: string; readonly pages: ReadonlyArray<LaptopPage> } | undefined {
  const row = getFile(sql, id);
  if (!row || row.deletedBy !== null) return undefined;
  const [file] = laptopFiles(sql, connection, keepsSensitive, [row]);
  if (!file?.text) return undefined;
  const pages = sql.all<LaptopPage>(
    "SELECT page, text FROM chunks WHERE noteId = ? AND family = ? ORDER BY page",
    fileOwner(id),
    file.class,
  );
  return { reading: file.text.reading, pages };
}

export type ReadFile = LaptopFile & { readonly text: LaptopText };

/** A file's pages as search takes them, the same as the record's own. */
export function laptopChunks(
  { id, class: family, text }: Pick<ReadFile, "id" | "class" | "text">,
  pages: ReadonlyArray<LaptopPage>,
): Array<ChunkInput> {
  const all = Array.from({ length: Math.max(0, ...pages.map(({ page }) => page)) }, () => "");
  for (const { page, text: said } of pages) all[page - 1] = said;
  return chunkFile({ sha256: id, kind: text.kind }, all).map((chunk) => ({ ...chunk, family }));
}

/** Puts a file in a laptop's copy, as the record has it, so the same rules decide who sees its pages. */
export const placeLaptopFile = (sql: Sql, file: ReadFile): void =>
  void sql.all(
    `INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, checks, kind, confirmedAt, pipelineVersion, path)
     VALUES (?, '', ?, ?, ?, 1, 'clean', ?, 0, ?, ?)`,
    file.id,
    file.text.mime,
    file.bytes,
    file.class,
    file.text.kind,
    PIPELINE,
    file.path,
  );

/** Changes only when what the connection may keep does, so a notice sent on it says nothing about other files. */
export const laptopFilesDigest = (sql: Sql, connection: Connection): string =>
  createHash("sha256")
    .update(JSON.stringify(laptopFiles(sql, connection, true)))
    .digest("base64url");

/** A file saved in the folder is an unattributed edit (contract §3): write-level, never a read connection's. */
export const savingInFolder = (connection: Connection): Connection =>
  connection.level === "propose" ? { ...connection, level: "write" } : connection;
