import { createHash } from "node:crypto";

import { deepEqual } from "@kipi/core";
import type { YamlValue } from "@kipi/core";
import { type } from "arktype";

export type FilterValue =
  | YamlValue
  | undefined
  | ReadonlyArray<FilterValue>
  | { readonly [key: string]: FilterValue };

export type FilterMap = { readonly [key: string]: FilterValue };

export const isFilterMap = (value: FilterValue): value is FilterMap =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isFilterList = (value: FilterValue): value is ReadonlyArray<FilterValue> => Array.isArray(value);

const Condition = type({
  "+": "reject",
  "eq?": "unknown",
  "in?": "unknown[]",
  "gte?": "string | number",
  "lte?": "string | number",
  "exists?": "boolean",
  "has?": "unknown",
  "text?": "string",
});
type Condition = typeof Condition.infer;

export const Where = type({ "[string]": Condition });

export interface Row {
  readonly id: string;
  readonly data: FilterMap;
  readonly text: string;
}

export interface Filter {
  readonly where?: Readonly<Record<string, Condition>>;
  readonly text?: string;
}

export interface Page extends Filter {
  readonly type?: string;
  readonly sort?: ReadonlyArray<string>;
  readonly limit?: number;
  readonly cursor?: string;
}

const YEAR = /^\d{4}$/;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i;

const precision = (value: string) =>
  YEAR.test(value)
    ? "year"
    : MONTH.test(value)
      ? "month"
      : DAY.test(value)
        ? "day"
        : DATE_TIME.test(value)
          ? "time"
          : undefined;

function instant(value: string): number | undefined {
  const kind = precision(value);
  if (kind === undefined) return undefined;
  let iso =
    kind === "year"
      ? `${value}-01-01`
      : kind === "month"
        ? `${value}-01`
        : value.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (kind === "time" && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(iso)) iso += "Z";
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

const fold = (text: string) => text.normalize("NFKC").toLowerCase();
export const STRIPPED_DIACRITICS =
  /[\u0300-\u0304\u0306-\u030C\u030F\u0311\u031B\u0323-\u0328\u032D\u032E\u0330\u0331]/g;
const loose = (text: string) =>
  fold(text)
    .replaceAll(/(?![\0-\u007F])\p{Script=Latin}/gu, (letter) =>
      letter.normalize("NFD").replaceAll(STRIPPED_DIACRITICS, "").normalize("NFC"),
    )
    .replaceAll(STRIPPED_DIACRITICS, "");

function valuesAt(data: FilterMap, path: string): Array<Exclude<FilterValue, undefined | null>> {
  let values: Array<FilterValue> = [data];
  for (const key of path.split(".")) {
    values = values.flatMap((value) => {
      if (isFilterList(value))
        return /^\d+$/.test(key) ? [value[Number(key)]] : value.map((v) => fieldAt(v, key));
      return [fieldAt(value, key)];
    });
  }
  const leaves = values.flatMap((value) => (isFilterList(value) ? [...value] : [value]));
  return leaves.filter(
    (value): value is Exclude<FilterValue, undefined | null> => value !== undefined && value !== null,
  );
}

const fieldAt = (value: FilterValue, key: string): FilterValue =>
  isFilterMap(value) && Object.hasOwn(value, key) ? value[key] : undefined;

function equal(value: unknown, operand: unknown): boolean {
  if (typeof value === "string" && typeof operand === "string") {
    const a = instant(value);
    const b = instant(operand);
    if (a !== undefined && b !== undefined) {
      const [pa, pb] = [precision(value), precision(operand)];
      if ((pa === "year" || pa === "month" || pb === "year" || pb === "month") && pa !== pb) return false;
      return compareDates(value, operand) === 0;
    }
    return fold(value) === fold(operand);
  }
  return deepEqual(value, operand);
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function compareDates(value: string, operand: string): number | undefined {
  const a = instant(value);
  const b = instant(operand);
  if (a === undefined || b === undefined) return undefined;
  if (precision(operand) !== "time" || precision(value) !== "time") {
    return day(a) < day(b) ? -1 : day(a) > day(b) ? 1 : 0;
  }
  return Math.sign(a - b);
}

function compare(value: unknown, operand: string | number): number | undefined {
  if (typeof value === "number" && typeof operand === "number") return Math.sign(value - operand);
  if (typeof value !== "string" || typeof operand !== "string") return undefined;
  const dates = compareDates(value, operand);
  if (dates !== undefined) return dates;
  if (instant(value) !== undefined || instant(operand) !== undefined) return undefined;
  const [a, b] = [fold(value), fold(operand)];
  return a < b ? -1 : a > b ? 1 : 0;
}

export function checkFilter(filter: Filter): string | undefined {
  for (const [field, condition] of Object.entries(filter.where ?? {})) {
    if (field === "") return "A where key must name a field.";
    const operators = Object.keys(condition);
    if (operators.length === 0)
      return `where.${field} names no operator. Use eq, in, gte, lte, exists, has or text.`;
    if ([condition.eq, condition.has, ...(condition.in ?? [])].some((v) => v === null))
      return `where.${field} compares with null. A missing or null field matches only {"exists": false}.`;
  }
  return undefined;
}

function satisfies(values: ReadonlyArray<unknown>, condition: Condition): boolean {
  const { eq, gte, lte, exists, has, text } = condition;
  if (exists !== undefined && exists !== values.length > 0) return false;
  if (eq !== undefined && !values.some((v) => equal(v, eq))) return false;
  if (condition.in && !values.some((v) => condition.in?.some((option) => equal(v, option)))) return false;
  if (
    (gte !== undefined || lte !== undefined) &&
    !values.some(
      (v) =>
        (gte === undefined || (compare(v, gte) ?? -1) >= 0) &&
        (lte === undefined || (compare(v, lte) ?? 1) <= 0),
    )
  )
    return false;
  if (
    has !== undefined &&
    !values.some(
      (v) =>
        equal(v, has) ||
        (typeof has === "string" && typeof v === "object" && v !== null && Object.hasOwn(v, has)),
    )
  )
    return false;
  if (text !== undefined) {
    const words = loose(text).split(/\s+/).filter(Boolean);
    const strings = values.filter((v) => typeof v === "string" || typeof v === "number").map(String);
    if (!strings.some((s) => words.every((word) => loose(s).includes(word)))) return false;
  }
  return true;
}

export function matches(row: Row, filter: Filter): boolean {
  for (const [field, condition] of Object.entries(filter.where ?? {}))
    if (!satisfies(valuesAt(row.data, field), condition)) return false;
  if (filter.text !== undefined) {
    const words = loose(filter.text).split(/\s+/).filter(Boolean);
    const haystack = loose(row.text);
    if (!words.every((word) => haystack.includes(word))) return false;
  }
  return true;
}

type Key = readonly [rank: number, value: number | string] | null;

function keyOf(value: unknown): Key {
  if (value === undefined) return null;
  if (typeof value === "number") return [0, value];
  if (typeof value === "string") {
    const ms = instant(value);
    return ms === undefined ? [2, fold(value)] : [1, ms];
  }
  if (typeof value === "boolean") return [3, value ? 1 : 0];
  return [4, JSON.stringify(value)];
}

function compareKeys(a: Key, b: Key, descending: boolean): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  const order = a[0] !== b[0] ? a[0] - b[0] : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
  return descending ? -order : order;
}

interface Position {
  readonly keys: ReadonlyArray<Key>;
  readonly id: string;
}

const DEFAULT_SORT = ["-date"];

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

const queryHash = (page: Page) =>
  createHash("sha256")
    .update(canonicalJson([page.type ?? null, page.where ?? null, page.text ?? null, page.sort ?? null]))
    .digest("base64url")
    .slice(0, 16);

const Cursor = type({ q: "string", keys: "unknown[]", id: "string" });

function readCursor(cursor: string, page: Page, sorts: number): Position | string {
  const wrong = "That cursor doesn't belong to this query. Drop it to start from the first page.";
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return wrong;
  }
  const position = Cursor(parsed);
  if (position instanceof type.errors || position.q !== queryHash(page) || position.keys.length !== sorts)
    return wrong;
  const keys = position.keys.map((key): Key | undefined => {
    if (key === null) return null;
    if (!Array.isArray(key) || key.length !== 2 || typeof key[0] !== "number") return undefined;
    const value: unknown = key[1];
    return typeof value === "number" || typeof value === "string" ? [key[0], value] : undefined;
  });
  if (keys.some((key) => key === undefined)) return wrong;
  return { keys: keys.filter((key) => key !== undefined), id: position.id };
}

export function paginate<R extends Row>(
  rows: ReadonlyArray<R>,
  page: Page,
): { readonly rows: Array<R>; readonly next: string | null } | { readonly error: string } {
  const sort = (page.sort ?? DEFAULT_SORT).map((spec) => ({
    field: spec.replace(/^[-+]/, ""),
    descending: spec.startsWith("-"),
  }));
  if (sort.some((s) => s.field === "")) return { error: "A sort entry must name a field, like -date." };
  const positionOf = (row: R): Position => ({
    keys: sort.map((s) => keyOf(valuesAt(row.data, s.field)[0])),
    id: row.id,
  });
  const order = (a: Position, b: Position) => {
    for (const [i, s] of sort.entries()) {
      const c = compareKeys(a.keys[i] ?? null, b.keys[i] ?? null, s.descending);
      if (c !== 0) return c;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };
  let after: Position | undefined;
  if (page.cursor !== undefined) {
    const read = readCursor(page.cursor, page, sort.length);
    if (typeof read === "string") return { error: read };
    after = read;
  }
  const sorted = rows
    .filter((row) => matches(row, page))
    .map((row) => ({ row, position: positionOf(row) }))
    .filter(({ position }) => after === undefined || order(position, after) > 0)
    .toSorted((a, b) => order(a.position, b.position));
  const limit = page.limit ?? 20;
  const taken = sorted.slice(0, limit);
  const last = taken.at(-1);
  const next =
    sorted.length > limit && last
      ? Buffer.from(JSON.stringify({ q: queryHash(page), ...last.position })).toString("base64url")
      : null;
  return { rows: taken.map(({ row }) => row), next };
}
