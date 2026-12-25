import { headline, parseNote, str } from "@kipi/core";
import type { Fields, Manifest } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import type { CompanyRecord } from "./companies.ts";
import { fieldsOf, inputOf, typeLabel, typeSpec, wordsOf } from "./fields.ts";
import { glance, SCORES, scoreOf } from "./glance.ts";
import { fieldLabel, fileFormat, fileSize, kindLabel, nameOf, plainLine } from "./names.ts";
import { fileOf } from "./record.ts";
import type { FileItem } from "./record.ts";

/** What a link goes to, as much of it as the record holds. Nothing here asks the site itself. */
export type Linked =
  | {
      readonly kind: "note";
      readonly type: string;
      readonly title: string;
      readonly detail: string;
      readonly value: string | undefined;
      /** Whether the person checked the note's value, or undefined for one with nothing to check. */
      readonly checked: boolean | undefined;
      readonly facts: ReadonlyArray<{ readonly name: string; readonly value: string }>;
      readonly file: FileItem | undefined;
    }
  | { readonly kind: "file"; readonly title: string; readonly detail: string; readonly file: FileItem }
  | {
      readonly kind: "site";
      readonly host: string;
      /** The page as Kipi read it when the person saved the link. */
      readonly saved:
        | {
            readonly title: string;
            readonly excerpt: string | undefined;
            readonly checked: string | undefined;
            readonly gone: boolean;
          }
        | undefined;
    };

interface Kept {
  readonly path: string;
  readonly raw: string;
}

/** The record a text is in: the person's own, or a company's. */
export interface LinkedRecord {
  readonly manifest: Manifest | null;
  readonly files: ReadonlyArray<FileItem>;
  readonly note: (id: string) => Kept | undefined;
  readonly notes: () => Iterable<Kept>;
}

export const ownRecord = (
  client: SyncClient | undefined,
  manifest: Manifest | null,
  files: ReadonlyArray<FileItem>,
): LinkedRecord => ({
  manifest,
  files,
  note: (id) => client?.state.remote.get(id),
  notes: () => client?.state.remote.values() ?? [],
});

export const companyRecord = ({ manifest, files, notes }: CompanyRecord): LinkedRecord => ({
  manifest,
  files,
  note: (id) => notes.find((note) => note.id === id),
  notes: () => notes,
});

const dataOf = (raw: string): Fields => {
  try {
    return parseNote(raw).data;
  } catch {
    return {};
  }
};

const ELSEWHERE = new Set([
  "title",
  "file",
  "sources",
  "requirements",
  "supersedes",
  "supersedes_rev",
  "url",
]);
const FACTS = 3;

function noteOf(record: LinkedRecord, id: string): Linked | undefined {
  const note = record.note(id);
  if (!note) return undefined;
  const { manifest, files } = record;
  const data = dataOf(note.raw);
  const type = str(data["type"]) ?? "";
  const file = fileOf(files, note.path, data["file"]);
  const glanced = glance(headline({ id, path: note.path, data }, manifest));
  const fields = fieldsOf(data, manifest);
  const score = fields.find(({ name }) => SCORES.includes(name) && typeof data[name] === "number");
  return {
    kind: "note",
    type: typeLabel(type),
    title: plainLine(nameOf(str(data["title"]) ?? glanced.name, file)),
    detail: plainLine(glanced.detail),
    value: glanced.value ?? scoreOf(data),
    checked: score?.checked,
    facts: fields
      .filter(({ name, value }) => !ELSEWHERE.has(name) && !SCORES.includes(name) && inputOf(value) !== "")
      .slice(0, FACTS)
      .map(({ name, value }) => ({
        name: fieldLabel(name),
        value: wordsOf(name, value, typeSpec(manifest, type)?.fields[name]),
      })),
    file,
  };
}

const sameAddress = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");

function siteOf(record: LinkedRecord, href: string): Linked {
  const url = URL.parse(href);
  const host = url?.host.replace(/^www\./, "") || (url?.pathname ?? href);
  const bare = href.replace(/\/$/, "");
  for (const { raw } of record.notes()) {
    // Reading a note's fields costs far more than looking for the address in it.
    if (!raw.includes(bare)) continue;
    const data = dataOf(raw);
    const at = str(data["url"]);
    if (data["type"] !== "Link" || at === undefined || !sameAddress(at, href)) continue;
    const read = dataOfSynced(data["synced"]);
    return {
      kind: "site",
      host,
      saved: {
        title: str(read["title"]) ?? str(data["title"]) ?? host,
        excerpt: str(read["excerpt"]),
        checked: str(read["checked"])?.slice(0, 10),
        gone: read["status"] === "dead",
      },
    };
  }
  return { kind: "site", host, saved: undefined };
}

const dataOfSynced = (value: Fields[string] | undefined): Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

/** What the link `href` in a text goes to. One of the app's own pages is a note's or a file's. */
export function linkedAt(record: LinkedRecord, href: string): Linked | undefined {
  const note = /^\/(?:c\/[^/]+\/)?n\/([^/]+)$/.exec(href)?.[1];
  if (note !== undefined) return noteOf(record, note);
  const sha256 = /^\/files\/([^/]+)$/.exec(href)?.[1];
  if (sha256 === undefined) return href.startsWith("/") ? undefined : siteOf(record, href);
  const file = record.files.find((one) => one.sha256 === sha256);
  return (
    file && {
      kind: "file",
      title: file.name ?? "File",
      detail: file.confirmed && file.kind ? kindLabel(file.kind) : "",
      file,
    }
  );
}

export const fileFacts = (file: FileItem) => `${fileFormat(file)}, ${fileSize(file.bytes)}`;
