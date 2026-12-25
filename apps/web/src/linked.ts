import { headline, parseNote, str } from "@kipi/core";
import type { Fields, Manifest } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import type { CompanyRecord } from "./companies.ts";
import { fieldsOf, inputOf, typeLabel, typeSpec, wordsOf } from "./fields.ts";
import type { FieldSpec } from "./fields.ts";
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
      readonly name: string;
      readonly what: string;
      /** All of it, without what every address begins with. */
      readonly address: string;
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

/** What the sites people cite most call the thing at a path, from the address alone. */
const KNOWN: ReadonlyArray<readonly [host: string, path: RegExp, name: string, what: string]> = [
  ["github.com", /^\/([^/]+\/[^/]+)\/pull\/(\d+)/, "$1 #$2", "Pull request on GitHub"],
  ["github.com", /^\/([^/]+\/[^/]+)\/issues\/(\d+)/, "$1 #$2", "Issue on GitHub"],
  ["github.com", /^\/([^/]+\/[^/]+)/, "$1", "Code on GitHub"],
  ["github.com", /^\/([^/]+)$/, "$1", "GitHub profile"],
  ["doi.org", /^\/(10\..+)/, "$1", "Paper"],
  ["arxiv.org", /^\/(?:abs|pdf)\/([^/]+)/, "$1", "Paper on arXiv"],
  ["orcid.org", /^\/([\dX-]+)$/, "$1", "ORCID profile"],
  ["linkedin.com", /^\/in\/([^/]+)/, "$1", "LinkedIn profile"],
  ["x.com", /^\/([^/]+)\/status\//, "@$1", "Post on X"],
  ["x.com", /^\/([^/]+)$/, "@$1", "X profile"],
];

/** An address in as few words as say where it goes. Read from the address, so no site hears that it was looked at. */
export function siteName(href: string): { readonly name: string; readonly what: string } {
  const url = URL.parse(href);
  if (!url) return { name: href, what: "Web page" };
  if (url.protocol === "mailto:") return { name: url.pathname, what: "Email" };
  const host = url.host.replace(/^www\./, "");
  const path = url.pathname.replace(/\/$/, "");
  for (const [at, shape, name, what] of KNOWN) {
    const found = at === host && shape.exec(path);
    if (found) return { name: name.replaceAll(/\$(\d)/g, (_, n: string) => found[Number(n)] ?? ""), what };
  }
  const what = host.startsWith("scholar.google.") ? "Google Scholar profile" : "Web page";
  return { name: `${host}${path}`, what };
}

/** The address a value is, when it is one and nothing else. */
export function addressIn(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (/^[^\s@:/]+@[^\s@/]+\.[^\s@/]+$/.test(text)) return `mailto:${text}`;
  return /^(?:https?:\/\/|mailto:)\S+$/i.test(text) && URL.canParse(text) ? text : undefined;
}

export interface Address {
  readonly href: string;
  /** What the note calls it, where it keeps several by name. */
  readonly as?: string;
}

/** The addresses a list or a mapping holds, when it holds nothing else. */
export function addressesIn(value: unknown): ReadonlyArray<Address> {
  if (value === null || typeof value !== "object") return [];
  const named = !Array.isArray(value);
  const all = Object.entries(value).map(([as, one]) => {
    const href = addressIn(one);
    return href === undefined ? undefined : { ...(named && { as }), href };
  });
  const found = all.filter((one) => one !== undefined);
  return found.length === all.length ? found : [];
}

/** A value as a card has room for it: an address by where it goes. */
export function factWords(name: string, value: Fields[string] | undefined, spec?: FieldSpec): string {
  const one = addressIn(value);
  const all = one === undefined ? addressesIn(value) : [{ href: one }];
  return all.length > 0 ? all.map(({ href }) => siteName(href).name).join(", ") : wordsOf(name, value, spec);
}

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
        value: factWords(name, value, typeSpec(manifest, type)?.fields[name]),
      })),
    file,
  };
}

const sameAddress = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");

function siteOf(record: LinkedRecord, href: string): Linked {
  const url = URL.parse(href);
  const host = url?.host.replace(/^www\./, "") || (url?.pathname ?? href);
  const bare = href.replace(/\/$/, "");
  const address = bare.replace(/^(?:https?:\/\/(?:www\.)?|mailto:)/i, "");
  const site = { kind: "site", host, address, ...siteName(href) } as const;
  for (const { raw } of record.notes()) {
    // Reading a note's fields costs far more than looking for the address in it.
    if (!raw.includes(bare)) continue;
    const data = dataOf(raw);
    const at = str(data["url"]);
    if (data["type"] !== "Link" || at === undefined || !sameAddress(at, href)) continue;
    const read = dataOfSynced(data["synced"]);
    return {
      ...site,
      saved: {
        title: str(read["title"]) ?? str(data["title"]) ?? host,
        excerpt: str(read["excerpt"]),
        checked: str(read["checked"])?.slice(0, 10),
        gone: read["status"] === "dead",
      },
    };
  }
  return { ...site, saved: undefined };
}

const dataOfSynced = (value: Fields[string] | undefined): Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

const MENTIONS = 3;
/** What follows an address that is the beginning of a longer one. */
const LONGER = /^(?:\/?[\w~%-]|\.\w|\/?[?#])/;

/** The other notes that hold an address: what it has to do with the rest of the record. */
export function alsoIn(record: LinkedRecord, href: string, from: string | undefined): ReadonlyArray<string> {
  const bare = href.replace(/\/$/, "");
  const names: Array<string> = [];
  for (const { path, raw } of record.notes()) {
    if (path === from || !raw.includes(bare)) continue;
    if (!raw.split(bare).some((rest, i) => i > 0 && !LONGER.test(rest))) continue;
    const title = str(dataOf(raw)["title"]);
    if (title !== undefined && names.push(plainLine(title)) === MENTIONS) break;
  }
  return names;
}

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
