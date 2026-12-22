import { createHash } from "node:crypto";

import { principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { namedFiles } from "./notes.ts";
import { extracts, PIPELINE } from "./pages.ts";
import { chunkFile, fileOwner } from "./search.ts";
import type { ChunkInput } from "./search.ts";
import type { Sql } from "./sql.ts";
import { placedFiles } from "./vault.ts";
import type { FileRow } from "./vault.ts";

/** A file a laptop may keep on disk (docs/internals/01_contract.md, "What a laptop copy holds"). */
export interface LaptopFile {
  readonly id: string;
  readonly path: string;
  readonly bytes: number;
  readonly class: "normal" | "sensitive";
  /** There when the file's text is read, for offline search. Its bytes never change, so only a new reading does. */
  readonly text?: LaptopText;
}

interface LaptopText {
  readonly version: number;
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
export function laptopFiles(sql: Sql, connection: Connection, keepsSensitive: boolean): Array<LaptopFile> {
  const sensitive = connection.sensitive && keepsSensitive;
  const named = namedFiles(sql, { ...principalOf(connection), sensitive });
  return placedFiles(sql)
    .filter(isCleared)
    .filter((file) => (sensitive || file.class === "normal") && named.has(file.sha256))
    .map((file) => ({
      id: file.sha256,
      path: file.path,
      bytes: file.bytes,
      class: file.class,
      ...(isRead(sql, file) && {
        text: { version: file.pipelineVersion, mime: file.mime, kind: file.kind },
      }),
    }));
}

const isRead = (sql: Sql, file: Cleared<FileRow>) =>
  sql.all("SELECT 1 FROM chunks WHERE noteId = ? AND family = ? LIMIT 1", fileOwner(file.sha256), file.class)
    .length > 0;

/** The text of a file this laptop may keep, page by page, and the reading it is from. */
export function laptopFileText(
  sql: Sql,
  connection: Connection,
  keepsSensitive: boolean,
  id: string,
): { readonly version: number; readonly pages: ReadonlyArray<LaptopPage> } | undefined {
  const file = laptopFiles(sql, connection, keepsSensitive).find((each) => each.id === id);
  if (!file?.text) return undefined;
  const pages = sql.all<LaptopPage>(
    "SELECT page, text FROM chunks WHERE noteId = ? AND family = ? ORDER BY page",
    fileOwner(id),
    file.class,
  );
  return { version: file.text.version, pages };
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
    file.text.version,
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
