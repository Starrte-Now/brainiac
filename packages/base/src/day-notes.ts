import { isDay, parseNote, patch, sensitiveArea, ulid } from "@kipi/core";

import { mutate } from "./mutate.ts";
import type { Context, Forbidden, MutationResult } from "./mutate.ts";
import { fieldsOf, freeAt, listNotes } from "./notes.ts";
import type { Sql } from "./sql.ts";

const FOLDER = "diary";
/** What someone writes at once. A longer text is a document, and has a better place. */
const ENTRY_CHARS = 10_000;

export type Written = { readonly noteId: string } | Forbidden | { readonly error: string };

/** Entries are paragraphs, so a blank line inside one would make it two. */
const oneEntry = (text: string) =>
  text
    .replaceAll("\r\n", "\n")
    .replaceAll(/\n[ \t]*(?:\n[ \t]*)+/g, "\n")
    .trim();

const TITLE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

const said = (result: MutationResult, noteId: string): Written =>
  result.status === "applied" ? { noteId } : { error: "Your diary couldn't be saved. Try again." };

/**
 * Keeps what the person wrote about a day, word for word. A day is one note until their agent has taken what matters
 * from it (`took`). What they write after that starts another for the same day, so the agent never misses it and never
 * reads the rest twice.
 */
export function writeDiary(
  sql: Sql,
  { date, text }: { readonly date: string; readonly text: string },
  ctx: Context,
): Written {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you write here." };
  if (date.length !== "2026-12-23".length || !isDay(date))
    return { error: "Say which day, like 2026-12-23." };
  const entry = oneEntry(text);
  if (entry === "") return { error: "Write something first." };
  if (entry.length > ENTRY_CHARS)
    return { error: `That's longer than ${ENTRY_CHARS.toLocaleString("en")} characters. Add it as a file.` };
  const open = listNotes(sql, { type: "Diary" }).find((note) => {
    const data = fieldsOf(note);
    // One made normal, or moved out of the diary, was opened to more agents than this was written for.
    const kept = note.class === "sensitive" && sensitiveArea(note.path) === FOLDER;
    return note.deletedAt === null && kept && data["date"] === date && data["took"] === undefined;
  });
  if (open) {
    const body = parseNote(open.raw).body.trimEnd();
    const raw = patch(open.raw, [
      { op: "body", content: body === "" ? `${entry}\n` : `${body}\n\n${entry}\n` },
    ]);
    return said(mutate(sql, { op: "put", noteId: open.id, baseRev: open.rev, raw }, ctx), open.id);
  }
  const id = ulid(ctx.now);
  const raw = patch("", [
    { op: "set", path: ["id"], value: id },
    { op: "set", path: ["type"], value: "Diary" },
    { op: "set", path: ["title"], value: TITLE.format(new Date(date)) },
    { op: "set", path: ["date"], value: date },
    { op: "body", content: `${entry}\n` },
  ]);
  const path = freeAt(sql, `${FOLDER}/${date}.md`, id);
  return said(mutate(sql, { op: "create", path, raw, class: "sensitive" }, ctx), id);
}
