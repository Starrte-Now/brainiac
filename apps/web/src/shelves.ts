import { requirementsOf, str } from "@kipi/core";
import type { Item, QuestionNote } from "@kipi/core";

import { glance, SCORES, scoreOf } from "./glance.ts";
import { choiceLabel, fieldLabel, groupRank, plainly, plainLine } from "./names.ts";

/** The record in five parts someone can take in at a glance. What a kind isn't named here for goes on the last. */
const SHELVES = [
  { label: "Applying to", types: ["Application", "Draft", "Letter", "Person"] },
  {
    label: "Study",
    types: ["Education", "TestScore", "Course", "Certificate", "Paper", "Talk", "Award"],
  },
  { label: "Work", types: ["Role", "Volunteering", "Project", "Patent"] },
  {
    label: "You",
    types: [
      "Me",
      "Document",
      "IdDocument",
      "Visa",
      "License",
      "Profile",
      "Address",
      "Trip",
      "Vaccination",
      "FundsProof",
    ],
  },
  { label: "Everything else", types: [] },
] as const satisfies ReadonlyArray<{ readonly label: string; readonly types: ReadonlyArray<string> }>;

export type Kinds = ReadonlyArray<readonly [type: string, items: ReadonlyArray<Item>]>;

export interface Shelf {
  readonly label: string;
  readonly kinds: Kinds;
  readonly count: number;
}

const shelfOf = (type: string) =>
  SHELVES.find(({ types }) => types.some((one) => one === type))?.label ?? SHELVES[4].label;

/** Every shelf with something on it, each kind in the order a person tells it, and what was replaced after what counts. */
export function shelvesOf(items: ReadonlyArray<Item>): ReadonlyArray<Shelf> {
  const current = items.toSorted((a, b) => Number(a.superseded) - Number(b.superseded));
  const kinds: Kinds = [...Map.groupBy(current, ({ type }) => type)].toSorted(
    ([a], [b]) => groupRank(a) - groupRank(b),
  );
  return SHELVES.flatMap(({ label }) => {
    const mine = kinds.filter(([type]) => shelfOf(type) === label);
    const count = mine.reduce((sum, [, list]) => sum + list.length, 0);
    return count === 0 ? [] : [{ label, kinds: mine, count }];
  });
}

const DAY_MS = 86_400_000;
const today = (now: number) =>
  new Date(now - new Date(now).getTimezoneOffset() * 60_000).toISOString().slice(0, 10);

/** Still being worked towards. One sent off or decided asks for nothing. */
const underWay = ({ data }: QuestionNote) =>
  data["type"] === "Application" &&
  !["submitted", "interview", "decision"].includes(str(data["status"]) ?? "");

export interface Deadline {
  readonly noteId: string;
  readonly title: string;
  readonly date: string;
  readonly days: number;
}

/** The deadline that comes first, of what isn't sent yet. */
export function nextDeadline(notes: ReadonlyArray<QuestionNote>, now: number): Deadline | undefined {
  const from = today(now);
  const [first] = notes
    .filter(underWay)
    .flatMap(({ id, data }) => {
      const date = str(data["deadline"]);
      return date !== undefined && date >= from
        ? [{ noteId: id, title: str(data["title"]) ?? "", date }]
        : [];
    })
    .toSorted((a, b) => a.date.localeCompare(b.date));
  return first && { ...first, days: Math.round((Date.parse(first.date) - Date.parse(from)) / DAY_MS) };
}

/** A fact ready to go into a form. */
export interface AtHand {
  readonly noteId: string;
  readonly label: string;
  readonly value: string;
  /** What is copied, where the page shows it shorter. */
  readonly copies: string;
  readonly said: string;
}

const HANDS = 3;

const labelOf = ({ data }: QuestionNote) => {
  const test = str(data["test"]);
  if (test !== undefined) return choiceLabel(test);
  const field = SCORES.find((name) => typeof data[name] === "number");
  return field === undefined ? "" : fieldLabel(field);
};

/**
 * The few facts someone most likely came for: the numbers their open applications ask for, then their other numbers,
 * newest first, and the next deadline. One that was replaced is never handed over.
 */
export function atHand(
  items: ReadonlyArray<Item>,
  notes: ReadonlyArray<QuestionNote>,
  now: number,
): ReadonlyArray<AtHand> {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const uses = new Map<string, number>();
  for (const application of notes.filter(underWay))
    for (const id of new Set(requirementsOf(application, notes, now).flatMap(({ by }) => by)))
      uses.set(id, (uses.get(id) ?? 0) + 1);
  const next = nextDeadline(notes, now);
  const numbers = items
    .flatMap((item) => {
      const note = byId.get(item.noteId);
      const score = scoreOf(note?.data);
      if (note === undefined || score === undefined || item.superseded) return [];
      const { name, detail, value = score } = glance(item.headline);
      const used = uses.get(item.noteId) ?? 0;
      const when = str(note.data["date"]) ?? str(note.data["end"]) ?? "";
      const said =
        used > 0
          ? `Used by ${used} ${used === 1 ? "application" : "applications"}`
          : note.data["test"] === undefined
            ? plainLine(name)
            : plainLine(detail.split(" · ")[0] ?? "");
      return [
        { used, when, hand: { noteId: item.noteId, label: labelOf(note), value, copies: value, said } },
      ];
    })
    .toSorted((a, b) => b.used - a.used || b.when.localeCompare(a.when))
    .slice(0, next ? HANDS - 1 : HANDS)
    .map(({ hand }) => hand);
  if (!next) return numbers;
  const copies = plainly(next.date);
  return [
    ...numbers,
    // The year goes without saying while there's less than one to go.
    {
      noteId: next.noteId,
      label: "Next deadline",
      value: next.days < 330 ? copies.replace(/ (\w{3})\w* \d{4}$/, " $1") : copies,
      copies,
      said: next.title,
    },
  ];
}
