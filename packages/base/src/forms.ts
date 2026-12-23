import { splitNote } from "@kipi/core";

import { logText } from "./diary.ts";
import type { NoteRow } from "./notes.ts";
import type { Principal } from "./project.ts";
import { search } from "./search.ts";
import type { Sql } from "./sql.ts";

/** Claude Code hands its model a longer answer as a file and a 2,000 character preview, so a bigger one says less. */
export const CLIENT_SHOWS = 50_000;
/** What the notes in one answer may take: the rules, names and message beside them need the rest. */
export const ANSWER_CHARS = CLIENT_SHOWS - 8_000;
/** What a year or more of work on one project takes: its largest pieces, newest first. */
export const LOG_CHARS = 1_500;
/** A longer note is cut, so one long page can't push out the facts beside it. */
const NOTE_CHARS = 6_000;

/**
 * Settings steer the agent, a draft is an old answer, a question or an inbox item isn't a fact yet, and a diary is what
 * the person told themselves: what matters in it reaches a form once their agent has taken it to a note.
 */
const NOT_FACTS: ReadonlySet<string | null> = new Set([
  "Settings",
  "Draft",
  "Question",
  "InboxItem",
  "Diary",
]);
export const isFormFact = (note: Pick<NoteRow, "type">) => !NOT_FACTS.has(note.type);

const PAGE_PARTS = 4;
const PART_HITS = 40;
/** Reciprocal rank fusion's constant. */
const FUSION = 10;
/**
 * A folder of five notes says who a person is; a folder of a thousand is a diary. So a note in a small folder starts
 * near a first place in search, and one in a crowd has to be found.
 */
const SMALL_FOLDER = 40;
const smallness = (inFolder: number) => (0.8 / FUSION) * Math.min(1, SMALL_FOLDER / inFolder) ** 2;
export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/") || "(top)";

/** Keys the answer gives beside the text, or that say nothing a form asks: each with the lines nested under it. */
const REPEATED = /^(?:id|type|verified):.*(?:\r?\n|$)(?:[ \t]+.*(?:\r?\n|$))*/gm;

/** The note as it was written, less `REPEATED`. Cut as text: parsing a thousand notes takes longer than ranking them. */
function formText({ raw, type }: NoteRow): { readonly text: string; readonly cut?: true } {
  const { yaml, body: whole } = splitNote(raw);
  const body = type === "WorkLog" ? logText(raw, LOG_CHARS) : whole;
  const text = `${yaml.replaceAll(REPEATED, "").trim()}\n\n${body.trim()}`.trim();
  return text.length > NOTE_CHARS ? { text: text.slice(0, NOTE_CHARS), cut: true } : { text };
}

/** How well each note fits the page, asked a part at a time: a whole form names so much that nothing stands out. */
function fits(sql: Sql, reader: Principal, page: string, now: number): ReadonlyMap<string, number> {
  const blocks = page.split(/\n\s*\n/).filter((block) => block.trim() !== "");
  const size = Math.ceil(blocks.length / PAGE_PARTS);
  const scores = new Map<string, number>();
  for (let at = 0; at < blocks.length; at += size) {
    const { hits } = search(sql, reader, blocks.slice(at, at + size).join("\n"), { limit: PART_HITS, now });
    for (const [rank, hit] of hits.entries())
      if ("noteId" in hit) scores.set(hit.noteId, (scores.get(hit.noteId) ?? 0) + 1 / (rank + FUSION));
  }
  return scores;
}

/**
 * The notes to fill a page from: all of them while they fit, and past that the ones that fit it best, `first` always
 * among them. `left` is what didn't fit, so an agent never takes a part of the record for all of it.
 */
export function formNotes(
  sql: Sql,
  reader: Principal,
  notes: ReadonlyArray<NoteRow>,
  { page, first, now }: { readonly page: string; readonly first: ReadonlySet<string>; readonly now: number },
) {
  const all = notes.map((note) => {
    const { text, cut } = formText(note);
    return { note, text, cut, size: JSON.stringify({ path: note.path, type: note.type, text }).length };
  });
  if (all.reduce((sum, { size }) => sum + size, 0) <= ANSWER_CHARS) return { taken: all, left: [] };
  const scores = fits(sql, reader, page, now);
  const crowd = new Map(
    [...Map.groupBy(notes, ({ path }) => folderOf(path))].map(([of, own]) => [of, own.length]),
  );
  const scoreOf = ({ id, path }: NoteRow) =>
    first.has(id)
      ? Number.POSITIVE_INFINITY
      : (scores.get(id) ?? 0) + smallness(crowd.get(folderOf(path)) ?? 1);
  const ranked = all
    .map((entry) => ({ ...entry, score: scoreOf(entry.note) }))
    .toSorted((a, b) => b.score - a.score || (a.note.id > b.note.id ? -1 : 1));
  const kept = new Set<string>();
  let chars = 0;
  for (const { note, size } of ranked) {
    const inCrowd = (crowd.get(folderOf(note.path)) ?? 1) > SMALL_FOLDER;
    if (chars + size > ANSWER_CHARS || (inCrowd && !scores.has(note.id) && !first.has(note.id))) continue;
    chars += size;
    kept.add(note.id);
  }
  return {
    taken: all.filter(({ note }) => kept.has(note.id)),
    left: notes.filter(({ id }) => !kept.has(id)),
  };
}
