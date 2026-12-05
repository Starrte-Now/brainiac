// The handoff from an upload to the person's agent (#231): what a connection gets of a note's file through `get`,
// and, for the person on the site, what keeps each of their connections from it and the prompt that points their
// Claude at it. The prompt names the note by id, never the file by the name the person gave it, which can print a
// secret and is never shown to agents. A connection that can't reach a file is told nothing about it: `get` gives it
// the same words as for a file that isn't there, and lists a note it can't see in missing, as one that doesn't exist.
import { canSee, connectionName, listConnections, type Connection, type Level } from "./connections.ts";
import type { Forbidden } from "./mutate.ts";
import { attachmentPath, getNote, type NoteRow } from "./notes.ts";
import type { Sql } from "./sql.ts";
import {
  agentReach,
  fileOf,
  fileReaches,
  fileText,
  viewFile,
  type AgentReach,
  type FilePage,
  type FileView,
} from "./vault.ts";

/** What `get` says of a note's file when the caller can reach none of it, whether or not there is one. */
const NO_FILE = "There's no file here you can read.";

const pages = (n: number) => `${n} ${n === 1 ? "page" : "pages"}`;

/** Words for an agent that may reach a file but gets no text of it here: why, and what to do next. */
function waiting(reach: AgentReach, view: FileView, noteId: string): string {
  switch (reach.via) {
    case "text":
      if (reach.reading === "failed")
        return "Brainiac couldn't read this file. Ask the person to open it on the site and press Read it again.";
      if (!reach.confirmed)
        return "Its text reaches you once the person confirms what the file is, on its page on the site. Ask them to.";
      if (reach.reading === "pending") return "Brainiac is still reading this file. Try again in a minute.";
      if (reach.pages === 0) return "This file has no text to read.";
      return `Brainiac searches this file's text but doesn't hand it out whole, since the file shows more than its text. Search for the words you need: its pages come back with file ${view.sha256}.`;
    case "photo": {
      const what = reach.scan ? "scan" : "photo";
      if (reach.unreadable !== undefined) {
        switch (reach.unreadable) {
          case "type":
            return "Models don't read this kind of picture. Ask the person what it shows.";
          case "size":
            return "It's larger than the 5 MB a model takes. Ask the person what it shows.";
          case "pages":
            return "This PDF's pages aren't images Brainiac can hand over. Ask the person what it shows.";
          default: {
            const unknown: never = reach.unreadable;
            return unknown;
          }
        }
      }
      if (reach.reading === "pending") return "Brainiac is still reading this file. Try again in a minute.";
      if (reach.reading === "failed")
        return "Brainiac couldn't read this file. Ask the person to open it on the site and press Read it again.";
      if (!reach.shared)
        return `It's a ${what}: you can see it only once the person opens it on the site and turns on "Let your Claude see it".`;
      return `Get the ${what} with photos {id: "${noteId}"}.`;
    }
    case "none":
      return reach.why === "secret"
        ? "It's a vault document: its text never reaches agents. Ask the person for what you need from it."
        : "Brainiac can't read this kind of file's text. Ask the person what it says.";
    default: {
      const unknown: never = reach;
      return unknown;
    }
  }
}

/** A note's file as `get` hands it to the caller. */
export type AgentFile =
  /** Offline, or nothing the caller may reach: the same words whether or not there is a file. */
  | { readonly message: string }
  | (FileView & {
      readonly pages: readonly FilePage[];
      /** Pages this answer didn't hold whole, and what to do about them. */
      readonly left?: number;
      readonly message?: string;
      readonly untrusted: true;
    })
  | (FileView & { readonly message: string });

/**
 * The `file` entry `get` gives a note whose `file:` names one: the connection's view of the file (`viewFile`) and its
 * text by page, at most `room` characters of it (`fileText`, marked untrusted), else why not and the next step.
 * `undefined` for a note with no `file:`. Offline the laptop's copy holds no file, and says so.
 */
export function agentFile(
  sql: Sql,
  ctx: { readonly connection?: Connection | undefined; readonly offline?: object | undefined },
  note: NoteRow,
  room: number,
): AgentFile | undefined {
  if (attachmentPath(note) === undefined) return undefined;
  if (ctx.offline)
    return {
      message:
        "A file's text isn't kept on this laptop, and your Brainiac record can't be reached right now. Ask again once it's back online.",
    };
  const file = fileOf(sql, note);
  const view = file && fileReaches(ctx.connection, file) ? viewFile(ctx.connection, file) : undefined;
  if (!file || !view) return { message: NO_FILE };
  const text = fileText(sql, ctx.connection, file, room);
  // No pages yet (a cleared file still being read) says why, as for a file whose text isn't handed out.
  if (!text || (text.pages.length === 0 && text.left === 0))
    return { ...view, message: waiting(agentReach(sql, file), view, note.id) };
  const more =
    text.left === 0
      ? undefined
      : text.pages.length === 0
        ? "Its text didn't fit in this answer. Get this note on its own to read it."
        : `${pages(text.left)} didn't fit whole in this answer. Search for the words you need to find the rest.`;
  return { ...view, pages: text.pages, ...(more && { left: text.left, message: more }), untrusted: true };
}

/** A connection as the file's page lists it: who it is, and whether anything of the file reaches it. */
export interface ConnectionAccess {
  readonly id: string;
  readonly name: string;
  /** When it connected, and when it last called a tool: how the person tells two of one app apart. */
  readonly connectedAt: number;
  readonly lastUsed: number | null;
  readonly level: Level;
  readonly sensitive: boolean;
  /** It can see the note and reach the file (`fileReaches`): without that, nothing of the file reaches it. */
  readonly sees: boolean;
}

/** What the file's page shows the person about handing a note's file to their agents. */
export interface Handoff {
  readonly reach: AgentReach;
  /** Words to paste into their Claude that name the note by id; none when no agent can get anything of it. */
  readonly prompt?: string;
  readonly connections: readonly ConnectionAccess[];
}

/** The prompt that points the person's Claude at a note's file by the note's id. */
function promptFor(reach: AgentReach, noteId: string): string | undefined {
  switch (reach.via) {
    case "text":
      // Read, and nothing in it: no agent gets anything of it.
      if (reach.confirmed && reach.reading === "done" && reach.pages === 0) return undefined;
      return reach.whole
        ? `In Brainiac, get note ${noteId} and read its file's text: it's a file I uploaded.`
        : `In Brainiac, get note ${noteId}, a file I uploaded. Its text is in search: search for what I need and use the hits from that file. What I need: `;
    case "photo":
      return reach.unreadable || reach.reading !== undefined
        ? undefined
        : `In Brainiac, use photos with id ${noteId} to look at the ${reach.scan ? "scan" : "photo"} I uploaded.`;
    case "none":
      return undefined;
    default: {
      const unknown: never = reach;
      return unknown;
    }
  }
}

/** For the person only: how a note's file reaches each of their connections, and the prompt to hand it over. */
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
      level: connection.level,
      sensitive: connection.sensitive,
      sees: canSee(connection, note) && fileReaches(connection, file),
    })),
  };
}
