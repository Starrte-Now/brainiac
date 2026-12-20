import { splitNote, typstOf } from "@kipi/core";

import { relationTarget } from "./approvals.ts";
import { getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import type { Sql } from "./sql.ts";
import { checkDraft } from "./tools.ts";
import { fileOf } from "./vault.ts";
import type { FileRow } from "./vault.ts";

const PERSON_CTX = (now: number) => ({ actor: "human", now });

export interface Rendering {
  readonly name: string;
  readonly source: string;
}

const fileName = (title: string) =>
  `${title.replaceAll(/[^\p{L}\p{N}]+/gu, "_").replaceAll(/^_+|_+$/g, "") || "draft"}.pdf`;

function renderingOf(sql: Sql, note: NoteRow, now: number): Rendering | { readonly error: string } {
  const checked = checkDraft(sql, PERSON_CTX(now), note);
  const status =
    checked.ok && typeof checked.value === "object" && checked.value !== null && "status" in checked.value
      ? checked.value.status
      : undefined;
  if (status !== "ok")
    return { error: `${note.path} doesn't pass verify: ask your Claude to check it with draft {verify}.` };
  const title = note.title ?? note.path;
  return { name: fileName(title), source: typstOf(title, splitNote(note.raw).body) };
}

export function draftRendering(sql: Sql, id: string, now: number): Rendering | { readonly error: string } {
  const note = getNote(sql, id);
  if (!note || note.deletedAt !== null || note.type !== "Draft") return { error: "No such draft." };
  return renderingOf(sql, note, now);
}

export type PacketPart =
  | ({ readonly kind: "draft" } & Rendering)
  | { readonly kind: "file"; readonly name: string; readonly file: FileRow };

export interface Packet {
  readonly name: string;
  readonly parts: ReadonlyArray<PacketPart>;
  readonly missing: ReadonlyArray<{ readonly name: string; readonly why: string }>;
}

// The zip is built in memory, and the record and the Worker each hold a copy, inside an isolate's 128 MB.
export const PACKET_BYTES = 30 * 1024 * 1024;

const isMapping = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function packetOf(sql: Sql, id: string, now: number): Packet | { readonly error: string } {
  const application = getNote(sql, id);
  if (!application || application.deletedAt !== null || application.type !== "Application")
    return { error: "No such application." };
  const items = [JSON.parse(application.fm)["packet"] ?? []].flat();
  if (items.length === 0)
    return { error: `${application.path} has no packet yet: list its files in packet.` };
  const parts: Array<PacketPart> = [];
  const missing: Array<{ name: string; why: string }> = [];
  const names = new Set<string>();
  let bytes = 0;
  for (const item of items) {
    const name = isMapping(item) && typeof item["name"] === "string" ? item["name"].trim() : "";
    const label = name || "(no name)";
    const note = isMapping(item) ? relationTarget(sql, application, item["item"]) : undefined;
    if (!/^[^/\\]+\.[A-Za-z0-9]+$/.test(name) || names.has(name.toLowerCase()))
      missing.push({ name: label, why: "needs a file name of its own, like Karim_Nadia_CV.pdf" });
    else if (!note) missing.push({ name, why: "names no note in the record" });
    else if (note.type === "Draft") {
      const rendering = renderingOf(sql, note, now);
      if ("error" in rendering) missing.push({ name, why: rendering.error });
      else parts.push({ kind: "draft", name, source: rendering.source });
    } else {
      const file = fileOf(sql, note);
      if (!file) missing.push({ name, why: `${note.path} has no stored file` });
      else if (file.class === "unclassified" || file.class === "vault")
        missing.push({
          name,
          why: `${note.path} opens only with your passkey: download it from the site and add it`,
        });
      else if (bytes + file.bytes > PACKET_BYTES)
        missing.push({
          name,
          why: `${note.path} doesn't fit in one zip with the rest: download it from the site`,
        });
      else {
        bytes += file.bytes;
        parts.push({ kind: "file", name, file });
      }
    }
    names.add(name.toLowerCase());
  }
  return { name: fileName(application.title ?? "packet").replace(/\.pdf$/, ".zip"), parts, missing };
}
