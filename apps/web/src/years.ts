import { isFields, isUlid, str, ulidTime } from "@kipi/core";
import type { Fields, Item, YamlValue } from "@kipi/core";

import { nameAndValue } from "./glance.ts";
import { fieldLabel, groupLabel, groupRank, plainly } from "./names.ts";

/** One thing on the timeline: something that lasted, something that happened, or a deadline still to come. */
export interface Moment {
  readonly kind: "span" | "day" | "deadline";
  readonly noteId: string;
  readonly name: string;
  /** Its dates in words. */
  readonly when: string;
  readonly from: number;
  /** Where it ends. The same as `from` for anything that took no time. */
  readonly to: number;
  /** It still goes on. */
  readonly going: boolean;
  /** Only its year is known, so nothing may say which month. */
  readonly loose: boolean;
  /** The note says its title isn't known, and the person is asked for it. */
  readonly untitled: boolean;
}

/** One place someone worked or studied, or one kind of thing that happened. */
export interface Row {
  readonly label: string;
  readonly of: "place" | "kind";
  /** What one thing on it is: "Paper" on the row of papers. */
  readonly each: string;
  /** What the row comes to, where its dots can't say it. */
  readonly sum: string;
  readonly moments: ReadonlyArray<Moment>;
}

export interface Years {
  readonly from: number;
  readonly to: number;
  readonly now: number;
  /** The latest year with something in it, which is the one shown first. */
  readonly latest: number;
  readonly rows: ReadonlyArray<Row>;
}

const DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/;

/** A stored date as a fraction of a year: 2025-07 is 2025.5. A month or a year alone counts from its start. */
export function yearOf(value: unknown): number | undefined {
  const date = DATE.exec(str(value) ?? "");
  if (!date) return undefined;
  const [, year, month = "01", day = "01"] = date;
  const at = Number(year) + (Number(month) - 1) / 12 + (Number(day) - 1) / 365;
  return Number.isFinite(at) ? at : undefined;
}

const yearOnly = (value: unknown) => /^\d{4}$/.test(str(value) ?? "");

/** An end as people mean it: "until August" is the whole of August. */
function endOf(value: unknown): number | undefined {
  const at = yearOf(value);
  const [, , month, day] = DATE.exec(str(value) ?? "") ?? [];
  return at === undefined ? undefined : at + (day ? 1 / 365 : month ? 1 / 12 : 1);
}

const said = (value: unknown) => plainly(str(value) ?? "");

/** The first of these a note has says when it happened. */
function dayOf(data: Fields): YamlValue | undefined {
  const { synced } = data;
  return [
    data["date"],
    data["published"],
    // A paper's own date is most often the one its DOI brought.
    isFields(synced) ? synced["published"] : undefined,
    data["accepted"],
    data["filed"],
  ].find((value) => yearOf(value) !== undefined);
}

const UNKNOWN = /^(?:unknown|untitled)$|\bnot (?:stated|known|given)$/i;
const NOTED = 2 / 365;

const isAward = (data: Fields) =>
  Array.isArray(data["tags"]) &&
  data["tags"].some((tag) => /^(?:award|prize|honou?r)s?$/i.test(str(tag) ?? ""));

/** A fact dated the day it was written down, such as a count of stars, says when it was true, not what happened. */
const isSnapshot = (noteId: string, at: number) =>
  isUlid(noteId) && Math.abs((yearOf(new Date(ulidTime(noteId)).toISOString()) ?? 0) - at) <= NOTED;

interface Found {
  readonly label: string;
  readonly each: string;
  readonly of: Row["of"];
  readonly rank: number;
  readonly first: boolean;
  readonly moment: Moment;
}

function found(item: Item, data: Fields, today: number): Found | undefined {
  const { noteId, type } = item;
  const place = str(data["org"]) ?? str(data["institution"]);
  const titled = nameAndValue(item.headline);
  const untitled = UNKNOWN.test(titled);
  // The row says where, so the name needn't.
  const name = untitled
    ? "Add a title"
    : place && titled.endsWith(`, ${place}`)
      ? titled.slice(0, -place.length - 2)
      : titled;
  const base = { noteId, name, untitled, going: false, loose: false };
  const first = data["position"] === 1;
  const from = yearOf(data["start"]);
  if (from !== undefined) {
    const row = { label: place ?? name, each: "", of: "place", rank: 0, first } as const;
    const going = data["current"] === true;
    const end = going ? today : endOf(data["end"]);
    const start = said(data["start"]);
    // With no end and nothing saying it still goes on, all the record knows is when it began.
    if (end === undefined)
      return {
        ...row,
        moment: {
          ...base,
          kind: "day",
          from,
          to: from,
          when: `since ${start}`,
          loose: yearOnly(data["start"]),
        },
      };
    const when = `${start} to ${going ? "now" : said(data["end"])}`;
    return {
      ...row,
      moment: {
        ...base,
        kind: "span",
        from,
        to: Math.max(Math.min(end, Math.max(today, from)), from),
        when,
        going,
      },
    };
  }
  const deadline = type === "Application" ? yearOf(data["deadline"]) : undefined;
  const kind = {
    label: groupLabel(type),
    each: fieldLabel(type.replaceAll(/(?<=[a-z])(?=[A-Z])/g, " ").toLowerCase()),
    of: "kind",
    rank: groupRank(type),
    first,
  } as const;
  if (deadline !== undefined)
    return deadline < today
      ? undefined
      : {
          ...kind,
          rank: Infinity,
          moment: {
            ...base,
            kind: "deadline",
            from: deadline,
            to: deadline,
            when: `due ${said(data["deadline"])}`,
          },
        };
  // A document's date is the paper's, and what it proves has a date of its own.
  if (type === "Document" || type === "IdDocument" || type === "Letter") return undefined;
  const day = dayOf(data);
  const at = yearOf(day);
  if (at === undefined) return undefined;
  const award = type === "Fact" && isAward(data);
  if (type === "Fact" && !award && isSnapshot(noteId, at)) return undefined;
  return {
    ...kind,
    ...(award && { label: groupLabel("Award"), each: "Award", rank: groupRank("Award") }),
    moment: { ...base, kind: "day", from: at, to: at, when: said(day), loose: yearOnly(day) },
  };
}

function sumOf(all: ReadonlyArray<Found>): string {
  const [next] = all;
  const last = all.at(-1);
  if (!next || !last || last.of === "place") return "";
  if (all.length === 1) return last.moment.name;
  if (next.moment.kind === "deadline") return `Next: ${next.moment.name}`;
  const first = all.filter((one) => one.first).length;
  return first > 0 ? `${all.length} out, ${first} as first author` : `Last: ${last.moment.name}`;
}

/** The record laid out in time, whole years on both ends. Nothing while there's too little to draw. */
export function yearsOf(
  items: ReadonlyArray<Item>,
  dataOf: (noteId: string) => Fields | undefined,
  at: number,
): Years | undefined {
  const now = yearOf(new Date(at).toISOString()) ?? 0;
  const all = items
    .flatMap((item) => {
      const data = item.superseded ? undefined : dataOf(item.noteId);
      return (data && found(item, data, now)) ?? [];
    })
    .toSorted((a, b) => a.moment.from - b.moment.from);
  if (all.length < 2) return undefined;
  const moments = all.map(({ moment }) => moment);
  // Places in the order they began, then what happened, then what's ahead.
  const rows = [...Map.groupBy(all, ({ of, label }) => `${of} ${label}`).values()]
    .toSorted(([a], [b]) => (a?.rank ?? 0) - (b?.rank ?? 0))
    .flatMap((row): Array<Row> => {
      const [one] = row;
      return one
        ? [
            {
              label: one.label,
              each: one.each,
              of: one.of,
              sum: sumOf(row),
              moments: row.map(({ moment }) => moment),
            },
          ]
        : [];
    });
  const thisYear = Math.floor(now);
  const eventful = moments
    .flatMap(({ from, to, going }) => (going ? [from] : [from, to]))
    .filter((t) => t <= now);
  return {
    from: Math.floor(Math.min(...moments.map(({ from }) => from), now)),
    to: Math.max(...moments.map(({ to }) => Math.floor(to) + 1), thisYear + 1),
    now,
    latest: eventful.length > 0 ? Math.floor(Math.max(...eventful)) : thisYear,
    rows,
  };
}

/** The first of a list that fits, if any does. */
const fitting = (names: ReadonlyArray<string>, room: number, textWidth: (text: string) => number) =>
  names.find((name) => textWidth(name) <= room);

const MOST = 0.76;
const LEAST = 0.5;
const FOLDED = 64;
/** Room for a year's four figures, and air before the next. */
const FIGURES = 46;

export interface Year {
  readonly year: number;
  readonly left: number;
  readonly width: number;
  /** There's room to say which one it is. */
  readonly named: boolean;
}

/** The open year gets most of the width, and the others share the rest. */
export function widthsOf({ from, to }: Years, open: number, width: number): ReadonlyArray<Year> {
  const folded = to - from - 1;
  const wide =
    folded === 0 ? width : Math.min(Math.max(width - folded * FOLDED, width * LEAST), width * MOST);
  const narrow = folded === 0 ? 0 : (width - wide) / folded;
  const openLeft = (open - from) * narrow;
  let free = 0;
  return Array.from({ length: to - from }, (_, i) => {
    const year = from + i;
    const left = i * narrow + (year > open ? wide - narrow : 0);
    const isOpen = year === open;
    const named =
      isOpen ||
      (left >= free &&
        (year > open || left + FIGURES <= openLeft || openLeft === 0) &&
        left + FIGURES <= width + 8);
    if (named) free = left + FIGURES;
    return { year, left, width: isOpen ? wide : narrow, named };
  });
}

export type Drawn = { readonly left: number; readonly lane: number } & (
  | {
      readonly as: "bar" | "year";
      readonly moment: Moment;
      readonly width: number;
      /** What fits inside it, which may be nothing. */
      readonly text: string | undefined;
    }
  | { readonly as: "dot" | "flag"; readonly moment: Moment }
  | {
      readonly as: "pile";
      readonly year: number;
      readonly moments: ReadonlyArray<Moment>;
      /** A folded year may have room for dots with their count beside them, for the count alone, or for one dot. */
      readonly size: "dots" | "count" | "dot";
    }
);

const DOT = 13;
const PILE = 56;
const COUNT = 22;
const PAD = 11;
const TIGHT = 4;
/** Two jobs a month apart share that month: one is written as ending in it, the next as starting in it. */
const SHARED = 1.05 / 12;

/** The name of a job, or its first words, if its bar has room. */
function nameIn(moment: Moment, width: number, textWidth: (text: string) => number) {
  const names = [moment.name, shortly(moment)];
  return fitting(names, width - 2 * PAD, textWidth) ?? fitting(names, width - 2 * TIGHT, textWidth);
}
const shortly = ({ name }: Moment) => name.split(",")[0] ?? name;

function lasted(row: Row, at: (t: number) => number, textWidth: (text: string) => number): Array<Drawn> {
  const lanes: Array<{
    last: number;
    readonly moments: Array<{ moment: Moment; from: number; to: number }>;
  }> = [];
  for (const moment of row.moments) {
    const { from, to } = moment;
    const lane = lanes.find(({ last }) => last - from <= SHARED);
    if (!lane) {
      lanes.push({ last: to, moments: [{ moment, from, to }] });
      continue;
    }
    const before = lane.moments.at(-1);
    const overlap = lane.last - from;
    const start = overlap > 0 && to - from > overlap ? from + overlap / 2 : from;
    if (before && overlap > 0) before.to = start;
    lane.moments.push({ moment, from: start, to });
    lane.last = to;
  }
  return lanes.flatMap(({ moments }, lane) =>
    moments.map(({ moment, from, to }): Drawn => {
      const left = at(from);
      if (moment.kind !== "span") return { as: "dot", moment, lane, left };
      const width = Math.max(at(to) - left - (moment.going ? 0 : 2), 6);
      return { as: "bar", moment, lane, left, width, text: nameIn(moment, width, textWidth) };
    }),
  );
}

function happened(
  row: Row,
  years: ReadonlyArray<Year>,
  open: number,
  at: (t: number) => number,
  textWidth: (text: string) => number,
): Array<Drawn> {
  return years.flatMap(({ year, left, width }): Array<Drawn> => {
    const inside = row.moments.filter(({ from }) => Math.floor(from) === year);
    if (year !== open && inside.length > 1) {
      const size = width >= PILE ? "dots" : width >= COUNT ? "count" : "dot";
      const x = size === "dots" ? left + 10 : left + width / 2;
      return [{ as: "pile", year, moments: inside, size, left: x, lane: 0 }];
    }
    const [only] = inside;
    const room = width - 12;
    if (only?.loose && inside.length === 1 && textWidth(only.name) <= room - 2 * PAD)
      return [{ as: "year", moment: only, left: left + 6, width: room, lane: 0, text: only.name }];
    return stacked(inside, { year, left, width }, at);
  });
}

/** The dots of a year. Things too close to stand side by side stack up. */
function stacked(
  moments: ReadonlyArray<Moment>,
  { year, left, width }: Pick<Year, "year" | "left" | "width">,
  at: (t: number) => number,
): Array<Drawn> {
  // Where each level is free again.
  const levels: Array<number> = [];
  return moments
    .map((moment) => ({ moment, x: at(moment.loose ? year + 0.5 : moment.from) }))
    .toSorted((a, b) => a.x - b.x)
    .map(({ moment, x }): Drawn => {
      const middle = Math.min(Math.max(x, left + DOT / 2 + 2), left + width - DOT / 2 - 2);
      const level = levels.findIndex((free) => middle >= free);
      const lane = level === -1 ? levels.length : level;
      levels[lane] = middle + DOT + 2;
      return { as: moment.kind === "deadline" ? "flag" : "dot", moment, left: middle, lane };
    });
}

const lanesOf = (drawn: ReadonlyArray<Drawn>) => Math.max(...drawn.map(({ lane }) => lane + 1), 1);

export interface Laid {
  readonly row: Row;
  readonly drawn: ReadonlyArray<Drawn>;
  readonly lanes: number;
}

/** Where everything goes, in pixels from the left edge, with one year open. */
export function layOut(
  years: Years,
  open: number,
  width: number,
  textWidth: (text: string) => number,
): { readonly years: ReadonlyArray<Year>; readonly now: number; readonly rows: ReadonlyArray<Laid> } {
  const widths = widthsOf(years, open, width);
  const at = (t: number) => {
    const year = widths[Math.floor(t) - years.from];
    return year ? year.left + (t - year.year) * year.width : width;
  };
  return {
    years: widths,
    now: at(years.now),
    rows: years.rows.map((row) => {
      const drawn =
        row.of === "place" ? lasted(row, at, textWidth) : happened(row, widths, open, at, textWidth);
      return { row, drawn, lanes: lanesOf(drawn) };
    }),
  };
}

/** What a page keeps clear at its left edge, where names stay as the bars under them go by. */
const EDGE = 24;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The months of a year something took: "Feb to Mar". */
function monthsIn({ from, to }: Moment, year: number): string {
  const first = MONTHS[Math.floor((Math.max(from, year) - year) * 12 + 1e-6)];
  const last = MONTHS[Math.ceil((Math.min(to, year + 1) - year) * 12 - 1e-6) - 1];
  return first === last || last === undefined ? `${first}` : `${first} to ${last}`;
}

/** A date whose year is already said: "18 November 2026" is "18 Nov". */
export const dayIn = ({ when, loose }: Moment) =>
  when
    .replace(/^due /, "")
    .replace(/(?<=\D) \d{4}$/, "")
    .replace(/([A-Z][a-z]{2})[a-z]+/, loose ? "$&" : "$1");

export interface Listed {
  readonly moment: Moment;
  readonly each: string;
}

export interface Paged {
  readonly now: number;
  readonly places: ReadonlyArray<
    Laid & {
      /** Someone was there in the open year. */
      readonly here: boolean;
      /** The jobs whose bars have no room for their names. */
      readonly unsaid: string;
    }
  >;
  /** Every year's dots, so the next year's are there as it is swiped in. */
  readonly dots: ReadonlyArray<Drawn>;
  /** How high the open year's dots stack. None, if nothing happened. */
  readonly levels: number;
  /** What happened in the open year, the most of a kind first, and all of it from the latest. */
  readonly counts: ReadonlyArray<readonly [label: string, each: string, many: number]>;
  readonly listed: ReadonlyArray<Listed>;
}

/** The same record on a phone, where a year is a page as wide as the screen and a swipe turns it. */
export function paged(years: Years, open: number, width: number, textWidth: (text: string) => number): Paged {
  const at = (t: number) => (t - years.from) * width;
  const [pageLeft, pageRight] = [at(open), at(open + 1)];
  const inOpen = ({ from, to, kind }: Moment) =>
    kind === "span" ? from < open + 1 && to > open : Math.floor(from) === open;
  const things = years.rows.filter(({ of }) => of === "kind");
  const happening = things.flatMap(({ moments }) => moments);
  const dots = Array.from({ length: years.to - years.from }, (_, i) => years.from + i).flatMap((year) =>
    stacked(
      happening.filter(({ from }) => Math.floor(from) === year),
      { year, left: at(year), width },
      at,
    ),
  );
  const openDots = dots.filter((drawn) => drawn.as !== "pile" && inOpen(drawn.moment));
  return {
    now: at(years.now),
    places: years.rows
      .filter(({ of }) => of === "place")
      .map((row) => {
        const drawn = lasted(row, at, textWidth).map((one): Drawn => {
          if (one.as !== "bar" || !inOpen(one.moment)) return one;
          // Only the part of the bar on this page can say its name.
          const room = Math.min(one.left + one.width, pageRight) - Math.max(one.left, pageLeft + EDGE);
          return { ...one, text: nameIn(one.moment, room, textWidth) };
        });
        const here = drawn.flatMap((one) =>
          one.as !== "pile" && inOpen(one.moment)
            ? [{ moment: one.moment, named: "text" in one && one.text !== undefined }]
            : [],
        );
        const unsaid = here.filter(({ named }) => !named).map(({ moment }) => moment);
        return {
          row,
          drawn,
          lanes: lanesOf(drawn),
          here: here.length > 0,
          unsaid: unsaid
            .map((moment) =>
              here.length === 1 ? moment.name : `${shortly(moment)}, ${monthsIn(moment, open)}`,
            )
            .join("; "),
        };
      }),
    dots,
    levels: openDots.length > 0 ? lanesOf(openDots) : 0,
    counts: things
      .map(({ label, each, moments }) => [label, each, moments.filter(inOpen).length] as const)
      .filter(([, , many]) => many > 0)
      .toSorted(([, , a], [, , b]) => b - a),
    listed: things
      .flatMap(({ each, moments }) => moments.filter(inOpen).map((moment) => ({ moment, each })))
      .toSorted((a, b) => b.moment.from - a.moment.from),
  };
}

const MOST_LINES = 6;

/** Everything that lasted, in as few lines as hold it, for a picture of the whole record. */
export function linesOf({ rows }: Years): ReadonlyArray<{ readonly moment: Moment; readonly line: number }> {
  const lines: Array<number> = [];
  return rows
    .flatMap(({ moments }) => moments)
    .filter(({ kind }) => kind === "span")
    .toSorted((a, b) => a.from - b.from)
    .map((moment) => {
      const free = lines.findIndex((last) => last - moment.from <= SHARED);
      const line = Math.min(free === -1 ? lines.length : free, MOST_LINES - 1);
      lines[line] = Math.max(moment.to, lines[line] ?? 0);
      return { moment, line };
    });
}
