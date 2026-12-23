import type { Fields, Item, YamlValue } from "@kipi/core";
import { show } from "@kipi/core";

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
  const value = NUMBER.exec(parts[at] ?? "")?.[1];
  const detail = parts.filter((part, i) => i !== at && part !== name).join(" · ");
  return { name, detail, ...(value !== undefined && { value }) };
}

const plain = (value: YamlValue | undefined) =>
  typeof value === "number" || (typeof value === "string" && value.length <= 8);

/** What a note's own number is called. An author's position or a grade's scale is a number too, but not the point. */
const SCORES = ["overall", "score", "cgpa", "gpa", "grade"];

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
  // The type's headline knows how its number is written: a band of 8 reads 8.0.
  const written = glance(item.headline).value;
  return { field, value: written !== undefined && Number(written) === Number(value) ? written : value };
}
