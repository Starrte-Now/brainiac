import { requirementsOf, str } from "@kipi/core";
import type { Item, QuestionNote } from "@kipi/core";

import { glance } from "./glance.ts";
import { choiceLabel, plainly, plainLine } from "./names.ts";
import { nextDeadline } from "./shelves.ts";

/** What agents used in the last week (`usedLately`, packages/base/src/audit.ts). */
export interface Used {
  readonly by: ReadonlyArray<string>;
  readonly notes: ReadonlyArray<{ readonly id: string; readonly times: number }>;
}

/** Words that stand for notes: one of them, or every one of a kind. */
export interface Phrase {
  readonly text: string;
  readonly ids: ReadonlyArray<string>;
  /** The kind they are all of, when the words mean the whole kind. */
  readonly all?: string;
}

export type Sentence = ReadonlyArray<string | Phrase>;

const AIS = new Map([
  ["claude.ai", "Claude"],
  ["chatgpt.com", "ChatGPT"],
]);
/** One AI goes by its name. An app names itself, so one Kipi doesn't know, or several, is only "your AI". */
export const aiName = (by: ReadonlyArray<string>): string =>
  (by.length === 1 && AIS.get(by[0] ?? "")) || "Your AI";

const MOST = 5;
const NAMED = 2;
const LONG = 46;
/** A title that fits in a sentence. What was cut is read in full a press away. */
function short(title: string): string {
  if (title.length <= LONG) return title;
  const cut = title.slice(0, LONG);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), LONG / 2)).replace(/[\s,:;.]+$/, "")}…`;
}

const one = (item: Item, text: string): Phrase => ({ text: short(plainLine(text)), ids: [item.noteId] });

/** "a", "a and b", "a, b and c". */
const listed = (parts: ReadonlyArray<string | Phrase>): Sentence =>
  parts.flatMap((part, i) => (i === 0 ? [part] : [i === parts.length - 1 ? " and " : ", ", part]));

/** The first few by name, and the rest by how many they are. */
function some(items: ReadonlyArray<Item>, type: string, nameOf: (item: Item) => string): Sentence {
  const named = items.slice(0, items.length === NAMED + 1 ? NAMED + 1 : NAMED);
  const more = items.length - named.length;
  return listed([
    ...named.map((item) => one(item, nameOf(item))),
    ...(more > 0 ? [{ text: `${more}\u00a0more`, ids: items.map(({ noteId }) => noteId), all: type }] : []),
  ]);
}

const DAY_MS = 86_400_000;
const SOON_DAYS = 183;

const AT: Readonly<Record<string, string>> = {
  internship: "You're interning at ",
  research: "You do research at ",
  volunteer: "You volunteer at ",
};

/**
 * The record said back in a few sentences: what is due, what runs out, what was settled, then what the person does.
 * Each is a fixed pattern filled from fields, so it says nothing the record doesn't, at once and offline.
 */
export function briefOf(...from: Parameters<typeof said>): ReadonlyArray<Sentence> {
  // A title that was cut has its own stop.
  return said(...from).map((parts) =>
    parts.map((part, i) => {
      const before = parts[i - 1];
      return part === "." && typeof before === "object" && before.text.endsWith("…") ? "" : part;
    }),
  );
}

function said(
  items: ReadonlyArray<Item>,
  notes: ReadonlyArray<QuestionNote>,
  used: Used | undefined,
  now: number,
): ReadonlyArray<Sentence> {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const times = new Map(used?.notes.map((note) => [note.id, note.times]));
  const field = (item: Item, name: string) => str(byId.get(item.noteId)?.data[name]);
  const titleOf = (item: Item) => field(item, "title") ?? glance(item.headline).name;
  // What an AI keeps coming back to is what is going on. Ids sort by when they were made, so the newest breaks a tie.
  const lively = items
    .filter(({ superseded }) => !superseded)
    .toSorted(
      (a, b) => (times.get(b.noteId) ?? 0) - (times.get(a.noteId) ?? 0) || (a.noteId < b.noteId ? 1 : -1),
    );
  const of = (type: string) => lively.filter((item) => item.type === type);
  const lines: Array<Sentence> = [];

  const next = nextDeadline(notes, now);
  const due = next && lively.find(({ noteId }) => noteId === next.noteId);
  if (next && due) {
    const application = byId.get(next.noteId);
    const missing = application
      ? requirementsOf(application, notes, now).filter(({ status }) => status === "missing").length
      : 0;
    const when = next.days === 0 ? "today" : next.days === 1 ? "tomorrow" : `on ${plainly(next.date)}`;
    lines.push([
      one(due, next.title || titleOf(due)),
      ` is due ${when}`,
      missing > 0 ? `, with ${missing} ${missing === 1 ? "thing" : "things"} still missing.` : ".",
    ]);
  }

  const [ending] = lively
    .flatMap((item) => {
      const date = field(item, "expires");
      const at = date === undefined ? Number.NaN : Date.parse(date);
      return date !== undefined && at >= now - DAY_MS && at <= now + SOON_DAYS * DAY_MS
        ? [{ item, date }]
        : [];
    })
    .toSorted((a, b) => a.date.localeCompare(b.date));
  if (ending) {
    const test = field(ending.item, "test");
    lines.push([
      one(ending.item, test === undefined ? titleOf(ending.item) : choiceLabel(test)),
      ` runs out ${ending.date.length === 7 ? "in" : "on"} ${plainly(ending.date)}.`,
    ]);
  }

  const decided = (item: Item) => field(item, "decided") ?? field(item, "date") ?? "";
  const [decision] = of("Decision").toSorted((a, b) => decided(b).localeCompare(decided(a)));
  if (decision) lines.push(["You decided: ", one(decision, titleOf(decision)), "."]);

  const projects = of("Project");
  if (projects.length > 0)
    lines.push([
      projects.length === 1 ? "You have a project, " : "Your projects include ",
      ...some(projects, "Project", titleOf),
      ".",
    ]);

  const roles = of("Role");
  const orgOf = (item: Item) => field(item, "org") ?? titleOf(item);
  const current = roles.filter(({ noteId }) => byId.get(noteId)?.data["current"] === true);
  const [job] = current;
  if (job && current.length === 1)
    lines.push([AT[field(job, "kind") ?? ""] ?? "You work at ", one(job, orgOf(job)), "."]);
  else if (roles.length > 0)
    lines.push([
      current.length > 0 ? "You work at " : "You've worked at ",
      ...some(current.length > 0 ? current : roles, "Role", orgOf),
      ".",
    ]);

  const [degree] = of("Education");
  if (degree) {
    const place = field(degree, "institution");
    const studying = byId.get(degree.noteId)?.data["current"] === true;
    lines.push([
      studying ? "You're studying " : "You studied ",
      one(degree, field(degree, "degree") ?? titleOf(degree)),
      place === undefined ? "." : ` at ${place}.`,
    ]);
  }

  const papers = of("Paper");
  const [paper] = papers;
  if (paper)
    lines.push(
      papers.length === 1
        ? ["You wrote ", one(paper, titleOf(paper)), "."]
        : [
            "You've written ",
            { text: `${papers.length}\u00a0papers`, ids: papers.map(({ noteId }) => noteId), all: "Paper" },
            ".",
          ],
    );

  const named = new Set(
    lines
      .slice(0, MOST - 1)
      .flatMap((parts) =>
        parts.flatMap((part) => (typeof part === "string" || part.all !== undefined ? [] : part.ids)),
      ),
  );
  const also = lively.filter(({ noteId }) => times.has(noteId) && !named.has(noteId)).slice(0, NAMED);
  if (used && also.length > 0) {
    const kept = lines.slice(0, MOST - 1);
    return [
      ...kept,
      [
        `${aiName(used.by)} ${kept.length > 0 ? "also " : ""}used `,
        ...listed(also.map((item) => one(item, titleOf(item)))),
        " this week.",
      ],
    ];
  }
  const [newest] = lively.toSorted((a, b) => (a.noteId < b.noteId ? 1 : -1));
  if (lines.length === 0 && newest)
    return [["The last thing you kept is ", one(newest, titleOf(newest)), "."]];
  return lines.slice(0, MOST);
}
