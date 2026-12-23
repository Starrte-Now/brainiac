import { str } from "@kipi/core";
import type { Fields, Item } from "@kipi/core";

import { nameAndValue } from "./glance.ts";

/** One thing on the timeline: something that lasted, something that happened, or a deadline still to come. */
export type Moment = { readonly noteId: string; readonly name: string; readonly from: number } & (
  | { readonly kind: "span"; readonly type: string; readonly to: number }
  | { readonly kind: "day" }
  | { readonly kind: "deadline" }
);

export interface Years {
  readonly from: number;
  readonly to: number;
  readonly moments: ReadonlyArray<Moment>;
}

/** A stored date as a fraction of a year: 2025-07 is 2025.5. A month or a year alone counts from its start. */
export function yearOf(value: unknown): number | undefined {
  const date = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(str(value) ?? "");
  if (!date) return undefined;
  const [, year, month = "01", day = "01"] = date;
  const at = Number(year) + (Number(month) - 1) / 12 + (Number(day) - 1) / 365;
  return Number.isFinite(at) ? at : undefined;
}

const happened = ["date", "published", "accepted", "filed"];

function momentOf(item: Item, data: Fields, today: number): Moment | undefined {
  const { noteId, type } = item;
  const name = nameAndValue(item.headline);
  const from = yearOf(data["start"]);
  const to = yearOf(data["end"]);
  if (from !== undefined) {
    // With no end and nothing saying it still goes on, all the record knows is when it began.
    if (to === undefined && data["current"] !== true) return { kind: "day", noteId, name, from };
    return { kind: "span", noteId, name, type, from, to: Math.max(to ?? today, from) };
  }
  const deadline = type === "Application" ? yearOf(data["deadline"]) : undefined;
  if (deadline !== undefined)
    return deadline < today ? undefined : { kind: "deadline", noteId, name, from: deadline };
  // A document's date is the paper's, and what it proves has a date of its own.
  if (type === "Document" || type === "IdDocument" || type === "Letter") return undefined;
  const day = happened.map((field) => yearOf(data[field])).find((at) => at !== undefined);
  return day === undefined ? undefined : { kind: "day", noteId, name, from: day };
}

/** The record laid out in time, whole years on both ends. Nothing while there's too little to draw. */
export function yearsOf(
  items: ReadonlyArray<Item>,
  dataOf: (noteId: string) => Fields | undefined,
  now: number,
): Years | undefined {
  const today = yearOf(new Date(now).toISOString()) ?? 0;
  const moments = items
    .flatMap((item) => {
      const data = item.superseded ? undefined : dataOf(item.noteId);
      return (data && momentOf(item, data, today)) ?? [];
    })
    .toSorted((a, b) => a.from - b.from);
  if (moments.length < 2) return undefined;
  const ends = moments.map((moment) => (moment.kind === "span" ? moment.to : moment.from));
  return {
    from: Math.floor(Math.min(...moments.map((moment) => moment.from), today)),
    to: Math.max(Math.ceil(Math.max(...ends, today)), Math.floor(today) + 1),
    moments,
  };
}

export interface Placed {
  readonly moment: Moment;
  /** Its name, or only what comes before the comma where the whole of it has no room. */
  readonly name: string;
  readonly lane: number;
  /** In pixels from the left edge. */
  readonly left: number;
  readonly width: number;
  /** The name goes inside a bar it fits in, and beside anything shorter. */
  readonly label: "inside" | "right" | "left";
  /** How wide the name can be before it's cut short. */
  readonly room: number;
}

const DOT = 14;
const GAP = 14;
const BESIDE = 8;

/** Puts each moment on the first line where neither it nor its name touches another. */
export function lanesOf(
  { from, to, moments }: Years,
  width: number,
  textWidth: (name: string) => number,
): ReadonlyArray<Placed> {
  const at = (year: number) => ((year - from) / (to - from)) * width;
  const taken: Array<Array<readonly [number, number]>> = [];
  return moments.map((moment) => {
    const left = at(moment.from);
    const size = moment.kind === "span" ? Math.max(at(moment.to) - left, DOT) : DOT;
    const inside = moment.kind === "span" ? size - 24 : 0;
    const right = width - left - size - BESIDE;
    const before = left - BESIDE;
    const names = [moment.name, moment.name.split(",")[0] ?? moment.name];
    const name = names.find((n) => textWidth(n) <= Math.max(inside, right, before)) ?? moment.name;
    const text = textWidth(name);
    const most = Math.max(inside, right, before);
    const label =
      text <= inside
        ? "inside"
        : text <= right
          ? "right"
          : text <= before
            ? "left"
            : most === inside
              ? "inside"
              : most === right
                ? "right"
                : "left";
    const room = Math.min(text, label === "inside" ? inside : label === "right" ? right : before);
    const start = label === "left" ? before - room : left;
    const end = left + size + (label === "right" ? BESIDE + room : 0);
    const free = taken.findIndex((lane) => lane.every(([a, b]) => end + GAP <= a || start >= b + GAP));
    const lane = free === -1 ? taken.length : free;
    (taken[lane] ??= []).push([start, end]);
    return { moment, name, lane, left, width: size, label, room };
  });
}
