import { canSee, connectionName, listConnections } from "./connections.ts";
import type { Connection } from "./connections.ts";
import type { Forbidden } from "./mutate.ts";
import { attachmentPath, getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import type { Sql } from "./sql.ts";
import { agentReach, fileOf, fileReaches, fileText, photoUnreadable, viewFile } from "./vault.ts";
import type { AgentReach, FilePage, FileRow, FileView } from "./vault.ts";

const NO_FILE = "There's no file here you can read.";

const pages = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

const READ_FAILED =
  "Kipi couldn't read this file. Ask the person to open it on the site and press Read it again.";
const STILL_READING = "Kipi is still reading this file. Try again in a minute.";

function waiting(reach: AgentReach, file: FileRow, noteId: string): string {
  switch (reach.via) {
    case "text":
      if (reach.reading === "failed") return READ_FAILED;
      if (!reach.confirmed)
        return "Its text reaches you once the person confirms what the file is, on its page on the site. Ask them to.";
      if (reach.reading === "pending") return STILL_READING;
      if (reach.pages === 0) return "This file has no text to read.";
      return `Kipi searches this file's text but doesn't hand it out whole, since the file shows more than its text. Search for the words you need: its pages come back with file ${file.sha256}.`;
    case "photo": {
      const what = reach.scan ? "scan" : "photo";
      const unreadable = photoUnreadable(file);
      if (unreadable !== undefined) return unreadable;
      if (reach.reading === "pending") return STILL_READING;
      if (reach.reading === "failed") return READ_FAILED;
      if (!reach.shared)
        return `It's a ${what}: you can see it only once the person opens it on the site and turns on "Let your Claude see it".`;
      return `Get the ${what} with photos {id: "${noteId}"}.`;
    }
    case "none":
      return reach.why === "secret"
        ? "It's a vault document: its text never reaches agents. Ask the person for what you need from it."
        : "Kipi can't read this kind of file's text. Ask the person what it says.";
    default: {
      const unknown: never = reach;
      return unknown;
    }
  }
}

export type AgentFile =
  | { readonly message: string }
  | (FileView & {
      readonly pages: ReadonlyArray<FilePage>;
      readonly left?: number;
      readonly message?: string;
      readonly untrusted: true;
    })
  | (FileView & { readonly message: string });

export function agentFile(
  sql: Sql,
  ctx: { readonly connection?: Connection | undefined; readonly offline?: object | undefined },
  note: NoteRow,
  room: number,
  range?: { readonly from?: number; readonly to?: number },
): AgentFile | undefined {
  if (attachmentPath(note) === undefined) return undefined;
  const file = fileOf(sql, note);
  const reach = ctx.offline && file ? agentReach(sql, file) : undefined;
  if (ctx.offline && !(reach?.via === "text" && reach.pages > 0))
    return {
      message:
        "This file's text isn't on this laptop, and your Kipi record can't be reached right now. Ask again once it's back online.",
    };
  const view =
    file && fileReaches(ctx.connection, file, sql) ? viewFile(ctx.connection, file, sql) : undefined;
  if (!file || !view) return { message: NO_FILE };
  const text = fileText(sql, ctx.connection, file, room, range);
  if (!text || (text.pages.length === 0 && text.left === 0 && range === undefined))
    return { ...view, message: waiting(agentReach(sql, file), file, note.id) };
  const more =
    text.left === 0
      ? undefined
      : text.pages.length === 0
        ? "Its text didn't fit in this answer. Get this note on its own to read it."
        : `${pages(text.left)} didn't fit whole in this answer. Search for the words you need to find the rest.`;
  return { ...view, pages: text.pages, ...(more && { left: text.left, message: more }), untrusted: true };
}

export interface ConnectionAccess {
  readonly id: string;
  readonly name: string;
  readonly connectedAt: number;
  readonly lastUsed: number | null;
  readonly sensitive: boolean;
  readonly sees: boolean;
  readonly selected?: boolean;
}

export interface Handoff {
  readonly reach: AgentReach;
  readonly prompt?: string;
  readonly connections: ReadonlyArray<ConnectionAccess>;
}

function promptFor(reach: AgentReach, noteId: string): string | undefined {
  switch (reach.via) {
    case "text":
      if (reach.confirmed && reach.reading === "done" && reach.pages === 0) return undefined;
      return reach.whole
        ? `In Kipi, get note ${noteId} and read its file's text: it's a file I uploaded.`
        : `In Kipi, get note ${noteId}, a file I uploaded. Its text is in search: search for what I need and use the hits from that file. What I need: `;
    case "photo":
      return reach.unreadable || reach.reading !== undefined
        ? undefined
        : `In Kipi, use photos with id ${noteId} to look at the ${reach.scan ? "scan" : "photo"} I uploaded.`;
    case "none":
      return undefined;
    default: {
      const unknown: never = reach;
      return unknown;
    }
  }
}

export function handoff(
  sql: Sql,
  noteId: string,
  ctx: { readonly connection?: Connection | undefined },
): Handoff | Forbidden | { readonly error: string } {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you see this." };
  const note = getNote(sql, noteId);
  const file = note && note.deletedAt === null ? fileOf(sql, note) : undefined;
  if (!note || !file) return { error: "No file's note with that id." };
  const reach = agentReach(sql, file);
  const prompt = promptFor(reach, note.id);
  return {
    reach,
    ...(prompt !== undefined && { prompt }),
    connections: listConnections(sql).map((connection) => ({
      id: connection.id,
      name: connectionName(connection),
      connectedAt: connection.createdAt,
      lastUsed:
        sql.all<{ at: number }>(
          "SELECT at FROM audit WHERE actor = ? ORDER BY id DESC LIMIT 1",
          `connection:${connection.id}`,
        )[0]?.at ?? null,
      sensitive: connection.sensitive,
      ...(connection.selection && {
        selected:
          canSee({ ...connection, sensitive: true }, note) &&
          fileReaches({ ...connection, sensitive: true }, file, sql),
      }),
      sees: canSee(connection, note) && fileReaches(connection, file, sql),
    })),
  };
}
