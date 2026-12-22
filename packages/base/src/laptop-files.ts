import { createHash } from "node:crypto";

import { principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { namedFiles } from "./notes.ts";
import { extracts, PIPELINE } from "./pages.ts";
import type { Sql } from "./sql.ts";
import { placedFiles } from "./vault.ts";
import type { FileRow } from "./vault.ts";

/** A file a laptop may keep on disk (docs/internals/01_contract.md, "What a laptop copy holds"). */
export interface LaptopFile {
  readonly id: string;
  readonly path: string;
  readonly bytes: number;
  readonly class: "normal" | "sensitive";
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
    .map((file) => ({ id: file.sha256, path: file.path, bytes: file.bytes, class: file.class }));
}

/** Changes only when what the connection may keep does, so a notice sent on it says nothing about other files. */
export const laptopFilesDigest = (sql: Sql, connection: Connection): string =>
  createHash("sha256")
    .update(JSON.stringify(laptopFiles(sql, connection, true)))
    .digest("base64url");

/** A file saved in the folder is an unattributed edit (contract §3): write-level, never a read connection's. */
export const savingInFolder = (connection: Connection): Connection =>
  connection.level === "propose" ? { ...connection, level: "write" } : connection;
