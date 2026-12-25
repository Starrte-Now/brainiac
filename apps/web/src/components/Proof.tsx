import { isFields, isYamlList, sourceReference } from "@kipi/core";
import type { Fields } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import { fileOf, fileOfNote, useRecord, resolveNote } from "../record.ts";
import type { FileItem } from "../record.ts";
import { FileView } from "./FilePane.tsx";

export interface ProofPage {
  readonly file: FileItem;
  readonly page: number | undefined;
}

/** Shown beside a value without asking: a page the viewer can draw, in a file that needs no passkey to open. */
const opens = (file: FileItem | undefined): file is FileItem =>
  file !== undefined &&
  file.class !== "vault" &&
  file.class !== "unclassified" &&
  (file.mime === "application/pdf" || file.mime.startsWith("image/"));

/** One page of a file, when it can be shown without asking. */
export const pageOf = (file: FileItem, page: number): ProofPage | undefined =>
  opens(file) ? { file, page } : undefined;

/** The first page that backs a note: its own file, or one its sources cite for `field`. */
export function proofOf(
  client: SyncClient,
  files: ReadonlyArray<FileItem>,
  noteId: string,
  data: Fields,
  field?: string,
): ProofPage | undefined {
  const path = client.state.remote.get(noteId)?.path;
  const own = path === undefined ? undefined : fileOf(files, path, data["file"]);
  if (opens(own)) return { file: own, page: own.mime === "application/pdf" ? 1 : undefined };
  const { sources } = data;
  if (!isYamlList(sources)) return undefined;
  const cited = sources.flatMap((item) => {
    const source = sourceReference(item);
    const covers = isFields(item) && isYamlList(item["fields"]) ? item["fields"] : undefined;
    if (!source || (field !== undefined && covers && !covers.includes(field))) return [];
    const id = resolveNote(client, noteId, source.target);
    const file = source.sha
      ? files.find((f) => f.sha256 === source.sha)
      : id === undefined
        ? undefined
        : fileOfNote(client, files, id);
    return opens(file) ? [{ file, page: source.page }] : [];
  });
  return cited[0];
}

export function Proof({
  proof,
  value,
  waiting = 0,
}: {
  readonly proof: ProofPage;
  readonly value?: string | undefined;
  /** How many more pages lie under this one, drawn as a pile. */
  readonly waiting?: number;
}) {
  const { files } = useRecord();
  if (!files.includes(proof.file)) return null;
  return (
    <div className="proof" data-pile={Math.min(waiting, 2)}>
      <div className="proof-page" data-follow-mark>
        <FileView key={proof.file.sha256} file={proof.file} page={proof.page} mark={value} />
      </div>
    </div>
  );
}
