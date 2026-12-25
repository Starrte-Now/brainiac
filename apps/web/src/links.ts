import { pathKey, resolveRelation } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import type { CompanyRecord } from "./companies.ts";
import { fileOf, noteAt } from "./record.ts";
import type { FileItem } from "./record.ts";

/** The path in a link, without its place on the page, and with its spaces as they are in the record. */
function pathIn(link: string): string {
  const path = link.replace(/[?#].*$/, "");
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** Where a link written in the text at `from` goes: the page of the note or file it names. */
export function pageAt(sync: SyncClient, uploads: ReadonlyArray<FileItem>, from: string, link: string) {
  const target = pathIn(link);
  const id = noteAt(sync, from, target);
  if (id !== undefined) return `/n/${id}`;
  const file = fileOf(uploads, from, target);
  return file && `/files/${file.sha256}`;
}

/** The same in a company's record, whose files have no pages of their own. */
export function companyPageAt({ view, notes }: CompanyRecord, from: string, link: string) {
  try {
    const key = pathKey(resolveRelation(from, pathIn(link)));
    const note = notes.find(({ path }) => pathKey(path) === key);
    return note && `/c/${view.id}/n/${note.id}`;
  } catch {
    return undefined;
  }
}
