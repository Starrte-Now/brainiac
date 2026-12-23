import { isFields, isYamlList, parseNote, sectionsOf, str } from "@kipi/core";
import type { YamlValue } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import { notesOf, resolveNote } from "./record.ts";

/** What an agent took from someone's words: which words, the note they went to, and what for. */
export interface Taken {
  readonly line: string;
  readonly said: string;
  readonly note: { readonly id: string; readonly title: string } | undefined;
}

export interface Entry {
  readonly key: string;
  readonly text: string;
  readonly took: ReadonlyArray<Taken>;
}

/** One stretch of a day, in the note that keeps it. */
export interface Stretch {
  readonly noteId: string;
  /** Whether an agent has been through it, whatever it found. */
  readonly read: boolean;
  readonly entries: ReadonlyArray<Entry>;
}

export interface Day {
  readonly date: string;
  readonly stretches: ReadonlyArray<Stretch>;
}

function takenFrom(client: SyncClient, noteId: string, item: YamlValue): Taken {
  const { line, note, said } = isFields(item) ? item : {};
  const target = str(note);
  const id = target === undefined ? undefined : resolveNote(client, noteId, target);
  const raw = id === undefined ? undefined : client.working(id);
  const title = raw === undefined ? undefined : str(parseNote(raw).data["title"]);
  return {
    line: str(line) ?? "",
    said: str(said) ?? "",
    note: id !== undefined && title !== undefined ? { id, title } : undefined,
  };
}

/** Each entry with what was taken from it. What names no words that are there goes with the last one, never lost. */
function entriesOf(noteId: string, body: string, took: ReadonlyArray<Taken>): Array<Entry> {
  const texts = body.split(/\n[ \t]*\n/).flatMap((text) => text.trim() || []);
  const homes = took.map(({ line }) => {
    const at = line === "" ? -1 : texts.findIndex((text) => text.includes(line));
    return at === -1 ? texts.length - 1 : at;
  });
  return texts.map((text, i) => ({
    key: `${noteId}:${i}`,
    text,
    took: took.filter((_, n) => homes[n] === i),
  }));
}

/** The diary, newest day first, and each day in the order it was written. */
export function daysOf(client: SyncClient | undefined): ReadonlyArray<Day> {
  if (!client) return [];
  const days = new Map<string, Array<Stretch>>();
  // Ids sort by when they were made.
  for (const { id, raw } of notesOf(client, "Diary").toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
    const { data, body } = parseNote(raw);
    const date = str(data["date"]);
    if (date === undefined) continue;
    const { took } = data;
    const taken = isYamlList(took) ? took.map((item) => takenFrom(client, id, item)) : [];
    const stretch = { noteId: id, read: took !== undefined, entries: entriesOf(id, body, taken) };
    days.set(date, [...(days.get(date) ?? []), stretch]);
  }
  return [...days]
    .map(([date, stretches]) => ({ date, stretches }))
    .toSorted((a, b) => (a.date < b.date ? 1 : -1));
}

/** An entry in parts, so the words an agent took can be marked where they stand. Overlapping words are marked once. */
export function marked({ text, took }: Pick<Entry, "text" | "took">) {
  const spans = took
    .flatMap(({ line }) => {
      const from = line === "" ? -1 : text.indexOf(line);
      return from === -1 ? [] : [{ from, to: from + line.length }];
    })
    .toSorted((a, b) => a.from - b.from);
  const parts: Array<{ readonly at: number; readonly text: string; readonly taken: boolean }> = [];
  let at = 0;
  for (const { from, to } of spans) {
    if (from < at) continue;
    if (from > at) parts.push({ at, text: text.slice(at, from), taken: false });
    parts.push({ at: from, text: text.slice(from, to), taken: true });
    at = to;
  }
  if (at < text.length) parts.push({ at, text: text.slice(at), taken: false });
  return parts;
}

const LINES = 4;

export interface ProjectWork {
  readonly noteId: string;
  readonly title: string;
  readonly lines: ReadonlyArray<string>;
}

/** What agents and git logged this month, a few lines a project. It has months and no days, so it stands by itself. */
export function workIn(client: SyncClient | undefined, month: string): ReadonlyArray<ProjectWork> {
  return notesOf(client, "WorkLog").flatMap(({ id, raw }) => {
    const { data, body } = parseNote(raw);
    const lines = sectionsOf(body)
      .sections.filter(({ heading }) => heading.startsWith(month))
      .flatMap(({ text }) =>
        text.split("\n").flatMap((line) => (line.startsWith("- ") ? [line.slice(2)] : [])),
      )
      .slice(0, LINES);
    return lines.length === 0 ? [] : [{ noteId: id, title: str(data["title"]) ?? "A project", lines }];
  });
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The day where the person is, not in UTC: what they write at one in the morning is about today. */
export const dayOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

const LONG = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });
const YEAR = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
export function dayLabel(date: string, now: Date): string {
  const at = new Date(`${date}T12:00:00`);
  const days = Math.round((new Date(`${dayOf(now)}T12:00:00`).getTime() - at.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return at.getFullYear() === now.getFullYear() ? LONG.format(at) : YEAR.format(at);
}

export const promptForDays = (dates: ReadonlyArray<string>) => {
  const [last = ""] = dates;
  const first = dates.at(-1) ?? last;
  return `In Kipi, go through my diary ${first === last ? `for ${last}` : `from ${first} to ${last}`}: the Diary notes there that have no "took" yet. Take what matters from my words to the notes it belongs in, such as a deadline, a test date, a result, someone's answer or progress on a project. Update a note that exists before making a new one, and ask me when something isn't clear. Then set "took" on each Diary note: a list with, for each thing, "line" (my exact words), "note" (where it went) and "said" (what you recorded, in a few words). Set it to [] if there was nothing. Never change what I wrote. Finish with a short list of what you took.`;
};
