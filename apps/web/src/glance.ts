import type { Fields, Item, YamlValue } from "@kipi/core";
import { show } from "@kipi/core";

import { plainLine } from "./names.ts";

const NUMBER = /^(?:c?gpa )?(\d+(?:\.\d+)?)$/i;

export interface Glance {
  readonly name: string;
  readonly detail: string;
  /** The one number people look the note up for, such as a score or a grade. */
  readonly value?: string;
}

/** An item's headline ("ielts-academic · 8.0 · 2026-11-02") as a list reads it: a name, a detail and a value. */
export function glance(headline: string): Glance {
  const [name = headline, ...parts] = headline.split(" · ");
  const at = parts.findIndex((part) => NUMBER.test(part));
  const written = NUMBER.exec(parts[at] ?? "")?.[1];
  // A band of 8 is written 8.0, but a score out of 120 is never 104.0.
  const value = written !== undefined && Number(written) > 10 ? String(Number(written)) : written;
  const detail = parts.filter((part, i) => i !== at && part !== name).join(" · ");
  return { name, detail, ...(value !== undefined && { value }) };
}

const ORDINALS = new Intl.PluralRules("en", { type: "ordinal" });
const ENDINGS: Readonly<Record<string, string>> = { one: "st", two: "nd", few: "rd" };
const LONG = 30;

/** A detail as a list has room for it: "author 2" said as people do, and a long venue by the short name it ends with. */
export const shortDetail = (detail: string) =>
  detail
    .split(" · ")
    .map((part) => {
      const place = /^author (\d+)$/.exec(part)?.[1];
      if (place) return `${place}${ENDINGS[ORDINALS.select(Number(place))] ?? "th"} author`;
      const code = /\(([A-Z][\w-]*[A-Z][\w-]*)\)$/.exec(part)?.[1];
      return code && part.length > LONG ? code : part;
    })
    .join(" · ");

/** A year says when, where a score says how well, so a list sets it small. */
export const isYear = (value: string) => /^(?:19|20)\d\d$/.test(value);

/** The same in as few words as name it: "IELTS Academic 8.0". */
export function nameAndValue(headline: string): string {
  const { name, value } = glance(headline);
  return [plainLine(name), value].filter(Boolean).join(" ");
}

const plain = (value: YamlValue | undefined) =>
  typeof value === "number" || (typeof value === "string" && value.length <= 8);

/** What a note's own number is called. An author's position or a grade's scale is a number too, but not the point. */
export const SCORES: ReadonlyArray<string> = ["overall", "score", "cgpa", "gpa", "grade"];

/** A note's score, when it holds one as a number. */
export function scoreOf(data: Fields | undefined): string | undefined {
  const field = SCORES.find((name) => typeof data?.[name] === "number");
  return field === undefined ? undefined : show(data?.[field]);
}

const ABOUT = ["summary", "description", "role"];

/** What a note says it is, when its headline is only a title. A description that opens with the title begins after it. */
export function aboutOf(data: Fields | undefined): string | undefined {
  const title = data?.["title"];
  const said = ABOUT.map((name) => data?.[name]).find(
    (value): value is string => typeof value === "string" && value.trim() !== "",
  );
  if (said === undefined || typeof title !== "string" || !said.startsWith(`${title}: `)) return said;
  const rest = said.slice(title.length + 2);
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** A number as its type's headline writes it: a band of 8 reads 8.0. */
export function asWritten({ headline }: Pick<Item, "headline">, value: string): string {
  const { value: written } = glance(headline);
  return written !== undefined && Number(written) === Number(value) ? written : value;
}

/**
 * The field review sets large: the one a check is about, or else the note's score. A field whose value is long, or
 * is no single value, stays in the list with the others.
 */
export function focusOf(
  item: Item,
  data: Fields,
  fields: ReadonlyArray<string>,
): { readonly field: string; readonly value: string } | undefined {
  const checked = item.checks.find((check) => check.field && plain(data[check.field]))?.field;
  const field = checked ?? SCORES.find((name) => typeof data[name] === "number");
  if (field === undefined || !fields.includes(field)) return undefined;
  const value = show(data[field]);
  return { field, value: asWritten(item, value) };
}
