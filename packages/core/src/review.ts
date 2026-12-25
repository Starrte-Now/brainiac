import { type as arktype } from "arktype";

import { betterType } from "./filing.ts";
import { isFields, isYamlList, str } from "./note.ts";
import type { Fields } from "./note.ts";
import type { PatchOp, YamlValue } from "./patch.ts";
import { PathError, pathKey, resolveRelation } from "./paths.ts";
import { BOUNDS as BOUND_KEYS, BUILT_IN_TYPES, parseRequirement } from "./schema.ts";
import type { Manifest } from "./schema.ts";
import { isUlid } from "./ids.ts";
import { empty, sameValue, valueAt } from "./question-value.ts";
import { sectionsOf } from "./sections.ts";
import { driftChecks, labelOfSite, siteSays } from "./profiles.ts";
import { breaches, rulesIn, ruleText } from "./rules.ts";
import type { Rule } from "./rules.ts";

export interface ReviewNote {
  readonly rev?: number;
  readonly body?: string;
  readonly pending?: ReadonlyArray<{ readonly id: string; readonly after: string }>;
  readonly id: string;
  readonly path: string;
  readonly data: Fields;
}

export type Mark = "checked" | "wrong" | "unproven" | "stale" | "conflict";

export type Detector =
  | "document"
  | "conflict"
  | "duplicate"
  | "impossible"
  | "proof"
  | "spelling"
  | "expired"
  | "expiring"
  | "stale"
  | "drift"
  | "dead"
  | "misfiled"
  | "rule"
  | "unchecked";

export interface Check {
  readonly decision?: string;
  readonly citations?: ReadonlyArray<string>;
  readonly proposal?: string;
  readonly question?: string;
  readonly noteId: string;
  readonly detector: Detector;
  readonly field?: string;
  readonly evidence: string;
  readonly related: ReadonlyArray<string>;
  readonly fix?: { readonly field: string; readonly value: YamlValue };
  readonly paste?: string;
}

export interface Item {
  readonly noteId: string;
  readonly path: string;
  readonly type: string;
  readonly headline: string;
  readonly mark: Mark;
  readonly checks: ReadonlyArray<Check>;
  readonly verified: ReadonlyArray<string>;
  readonly bodyVerified: boolean;
  readonly usedBy: ReadonlyArray<string>;
  readonly superseded: boolean;
  readonly aside: string;
}

export interface Overview {
  readonly items: ReadonlyArray<Item>;
  readonly counts: Readonly<Record<Mark, number>> & { readonly items: number };
}

const YEAR_MS = 365 * 24 * 60 * 60_000;
const STRUCTURAL = new Set([
  "id",
  "type",
  "title",
  "verified",
  "sources",
  "supersedes",
  "supersedes_rev",
  "proves",
  "requirements",
]);
const CHECK_KEYS = new Set(["type", "field", "gte", "lte", "gt", "lt", "valid_on", "count_gte", "for"]);
const DATE_ORDER = [
  ["start", "end"],
  ["issued", "expires"],
  ["date", "expires"],
] as const;

const TESTS: Readonly<
  Record<
    string,
    {
      readonly overall: readonly [number, number];
      readonly section: readonly [number, number];
      readonly step: number;
      readonly writing?: { readonly bounds: readonly [number, number]; readonly step: number };
    }
  >
> = {
  "ielts-academic": { overall: [0, 9], section: [0, 9], step: 0.5 },
  "ielts-general": { overall: [0, 9], section: [0, 9], step: 0.5 },
  "toefl-ibt": { overall: [0, 120], section: [0, 30], step: 1 },
  gre: { overall: [260, 340], section: [130, 170], step: 1, writing: { bounds: [0, 6], step: 0.5 } },
};

const isDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value);
/** A date, or as much of one as is known: 2025-07, or 2025. */
const isPeriod = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(value);
const today = (now: number) => new Date(now).toISOString().slice(0, 10);
const DAY_MS = 24 * 60 * 60_000;

const REMIND_DAYS = [60, 30, 7, 0] as const;
export type Stage = (typeof REMIND_DAYS)[number];

const daysLeft = (expires: string, now: number) =>
  Math.round((Date.parse(expires.slice(0, 10)) - Date.parse(today(now))) / DAY_MS);

export function stageOf(expires: unknown, now: number): Stage | undefined {
  if (!isDate(expires)) return undefined;
  const left = daysLeft(expires, now);
  return left < 0 ? undefined : REMIND_DAYS.findLast((days) => left <= days);
}

export function nextStageAt(expires: unknown, now: number): number | undefined {
  if (!isDate(expires)) return undefined;
  const day = Date.parse(expires.slice(0, 10));
  return REMIND_DAYS.map((days) => day - days * DAY_MS).find((at) => at > now);
}

export function remindable<T extends ReviewNote>(
  notes: ReadonlyArray<T>,
  now: number,
): Array<{ note: T; stage: Stage }> {
  const resolve = resolver(notes);
  const superseded = new Set(notes.flatMap((n) => [resolve(n, n.data["supersedes"])?.id ?? []].flat()));
  return notes.flatMap((note) => {
    const stage = superseded.has(note.id) ? undefined : stageOf(note.data["expires"], now);
    return stage === undefined ? [] : [{ note, stage }];
  });
}

export function expiresIn(expires: string, now: number): string {
  const left = daysLeft(expires, now);
  return `${expires.slice(0, 10)}, ${left === 0 ? "today" : `in ${left} ${left === 1 ? "day" : "days"}`}`;
}

export function show(value: unknown): string {
  if (Array.isArray(value)) return value.map(show).join(", ");
  if (typeof value === "object" && value !== null)
    return Object.entries(value)
      .map(([key, v]) => `${key} ${show(v)}`)
      .join(", ");
  return String(value);
}

const numeric = (value: unknown): number | undefined =>
  typeof value === "number"
    ? Number.isFinite(value)
      ? value
      : undefined
    : typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())
      ? Number(value)
      : undefined;

function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" || typeof b === "number") {
    const [na, nb] = [numeric(a), numeric(b)];
    return na !== undefined && nb !== undefined && na === nb;
  }
  if (typeof a === "string" && typeof b === "string")
    return a.trim().replaceAll(/\s+/g, " ").toLowerCase() === b.trim().replaceAll(/\s+/g, " ").toLowerCase();
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (
    typeof a === "object" &&
    a !== null &&
    typeof b === "object" &&
    b !== null &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const aMap = new Map(Object.entries(a));
    const bMap = new Map(Object.entries(b));
    const keys = new Set([...aMap.keys(), ...bMap.keys()]);
    return [...keys].every((key) => same(aMap.get(key), bMap.get(key)));
  }
  return a === b;
}

export function verifiedPaths(data: Partial<Fields>): Array<string> {
  const block = data["verified"];
  if (!isFields(block)) return [];
  const fields = block["fields"];
  return isYamlList(fields) && fields.every((f) => typeof f === "string")
    ? [...fields]
    : Object.keys(data).filter((key) => key !== "verified");
}

export function verifiedFields(data: Partial<Fields>): Array<string> {
  return verifiedPaths(data).map((f) => f.split(".")[0] ?? f);
}

export function reviewFields(data: Partial<Fields>, manifest: Manifest | null): Array<string> {
  const spec = specOf(manifest, data);
  return Object.keys(data).filter((key) => {
    if (key === "synced" || STRUCTURAL.has(key)) return false;
    const kind = spec?.fields[key]?.kind;
    if (spec) return Object.hasOwn(spec.fields, key) && kind !== "list" && kind !== "relation";
    return !Array.isArray(data[key]);
  });
}

export function bodyVerified(data: Partial<Fields>): boolean {
  const block = data["verified"];
  return isFields(block) && block["body"] === true;
}

export function reviewsBody(data: Partial<Fields>, manifest: Manifest | null): boolean {
  return reviewFields(data, manifest).length === 0 || bodyVerified(data);
}

export function verifyOps(
  data: Partial<Fields>,
  manifest: Manifest | null,
  rev: number,
  now: number,
): Array<PatchOp> {
  const fields = reviewFields(data, manifest);
  const block = { by: "human", at: today(now), rev, fields };
  return [
    { op: "set", path: ["verified"], value: reviewsBody(data, manifest) ? { ...block, body: true } : block },
  ];
}

const specOf = (manifest: Manifest | null, data: Partial<Fields>) => {
  const type = str(data["type"]);
  if (type === undefined) return undefined;
  if (manifest && Object.hasOwn(manifest.types, type)) return manifest.types[type];
  return Object.hasOwn(BUILT_IN_TYPES, type) ? BUILT_IN_TYPES[type] : undefined;
};

export function fieldOf(data: Fields, field: string): YamlValue | undefined {
  const own = valueAt(data, field);
  return empty(own) ? valueAt(data, `synced.${field}`) : own;
}

const PLACEHOLDER = /\{([\w.]+)(?:\|(\w+))?\}/g;

const labelledTitle = (note: ReviewNote) => str(fieldOf(note.data, "title")) ?? note.path;

/** The parts of a type's headline that `note` can fill: one with an empty field is left out whole. */
function headlineParts(note: ReviewNote, manifest: Manifest | null): Array<string> {
  const template = specOf(manifest, note.data)?.headline;
  if (template === undefined) return [];
  return template
    .split(" · ")
    .filter((part) =>
      [...part.matchAll(PLACEHOLDER)].every(
        ([, field = ""]) => field === "title" || !empty(fieldOf(note.data, field)),
      ),
    );
}

export function headline(note: ReviewNote, manifest: Manifest | null): string {
  const title = labelledTitle(note);
  const parts = headlineParts(note, manifest).map((part) =>
    part.replaceAll(PLACEHOLDER, (_, field: string, format?: string) => {
      const value = field === "title" ? title : fieldOf(note.data, field);
      if (format === "year" && typeof value === "string" && /^\d{4}(?:-|$)/.test(value))
        return value.slice(0, 4);
      if (format === "month" && isDate(value)) return value.slice(0, 7);
      if (format !== undefined && /^\d$/.test(format) && typeof value === "number")
        return value.toFixed(Number(format));
      return show(value);
    }),
  );
  return parts.length > 0 ? parts.join(" · ") : title;
}

/** The fields `headline` shows, apart from the title, each with whether the note's verification covers it. */
export function headlineFields(
  note: ReviewNote,
  manifest: Manifest | null,
): Array<{ readonly field: string; readonly checked: boolean }> {
  const checked = verifiedPaths(note.data);
  const covered = (field: string) => checked.some((path) => field === path || field.startsWith(`${path}.`));
  const fields = headlineParts(note, manifest).flatMap((part) =>
    [...part.matchAll(PLACEHOLDER)].map(([, field = ""]) => field),
  );
  return [...new Set(fields)]
    .filter((field) => field !== "title")
    .map((field) => ({
      field,
      checked: covered(empty(valueAt(note.data, field)) ? `synced.${field}` : field),
    }));
}

export function resolver(notes: ReadonlyArray<ReviewNote>) {
  const byPath = new Map(notes.map((note) => [pathKey(note.path), note]));
  const byId = new Map(notes.map((note) => [note.id, note]));
  return (from: ReviewNote, relation: unknown): ReviewNote | undefined => {
    if (typeof relation !== "string") return undefined;
    if (isUlid(relation)) return byId.get(relation);
    try {
      const target = byPath.get(pathKey(resolveRelation(from.path, relation)));
      return target?.id === from.id ? undefined : target;
    } catch (error) {
      if (error instanceof PathError) return undefined;
      throw error;
    }
  };
}

const labelOf = (note: ReviewNote) => str(note.data["title"]) ?? note.path;
const listOf = (value: YamlValue | undefined): ReadonlyArray<YamlValue> =>
  isYamlList(value) ? value : value === undefined || value === null ? [] : [value];

export function detect(
  notes: ReadonlyArray<ReviewNote>,
  manifest: Manifest | null,
  now: number,
): Array<Check> {
  const resolve = resolver(notes);
  const superseded = new Set(
    notes.flatMap((note) => {
      const target = resolve(note, note.data["supersedes"]);
      return target ? [target.id] : [];
    }),
  );
  const verified = new Map(notes.map((note) => [note.id, new Set(verifiedFields(note.data))]));
  const checks: Array<Check> = [];
  const add = (check: Check) => {
    if (check.detector === "spelling" && check.field !== undefined)
      if (verified.get(check.noteId)?.has(check.field)) return;
    checks.push(check);
  };
  const current = notes.filter((note) => !superseded.has(note.id));

  for (const note of notes) {
    impossible(note, now, add);
  }
  const proven = new Set(
    notes.flatMap((doc) => listOf(doc.data["proves"]).flatMap((p) => resolve(doc, p)?.id ?? [])),
  );
  for (const note of current) {
    proof(note, proven, resolve, manifest, add);
    misfiled(note, manifest, add);
  }
  checks.push(...reviewEvidence(notes, manifest, now).checks);
  spellings(current, manifest, verified, add);
  expiries(notes, current, resolve, now, add);
  deadLinks(notes, current, resolve, now, add);
  for (const check of driftChecks(notes, now)) add(check);
  houseRules(current, manifest, add);
  const order = new Map(notes.map((note, i) => [note.id, i]));
  return checks.toSorted((a, b) => (order.get(a.noteId) ?? 0) - (order.get(b.noteId) ?? 0));
}

type Add = (check: Check) => void;

/** An agent's write that breaks a rule is refused. This finds what was there before the rule, or the person wrote. */
function houseRules(notes: ReadonlyArray<ReviewNote>, manifest: Manifest | null, add: Add) {
  for (const settings of notes) {
    const rules = rulesIn(settings.data);
    if (rules.length === 0) continue;
    for (const note of notes) {
      for (const { rule, field } of breaches(rules, note.data, note.body ?? "", manifest))
        add({
          noteId: note.id,
          detector: "rule",
          field,
          evidence: `Says ${ruleText(rule)}, which your rules never allow${because(rule)}`,
          related: [settings.id],
        });
      const synced = note.data["synced"];
      if (note.data["type"] !== "Profile" || !isFields(synced) || synced["url"] !== note.data["url"])
        continue;
      const site = labelOfSite(note.data["site"]);
      for (const rule of rules)
        if (siteSays(synced, rule))
          add({
            noteId: note.id,
            detector: "rule",
            evidence: `${site} says ${ruleText(rule)}, which your rules never allow${because(rule)}`,
            related: [settings.id],
          });
    }
  }
}

const because = (rule: Rule) => (rule.because === undefined ? "" : `: ${rule.because}`);
type Resolve = ReturnType<typeof resolver>;

/** Marking the note correct says a Fact is what it is, so that ends the flag. */
function misfiled(note: ReviewNote, manifest: Manifest | null, add: Add) {
  if (verifiedFields(note.data).length > 0 || bodyVerified(note.data)) return;
  const fit = betterType(note.path, note.data, manifest);
  if (fit)
    add({
      noteId: note.id,
      detector: "misfiled",
      field: "type",
      evidence: `Filed as a Fact, but ${fit.why}. Lists of every ${fit.type} leave it out`,
      related: [],
    });
}

function documents(note: ReviewNote, notes: ReadonlyArray<ReviewNote>, resolve: Resolve, add: Add) {
  const seen = new Set<string>();
  for (const source of listOf(note.data["sources"])) {
    if (!isFields(source)) continue;
    const doc = resolve(note, source["resource"]);
    const extracted = doc?.data["extracted"];
    if (!doc || !isFields(extracted)) continue;
    const page = source["page"];
    const where = `${labelOf(doc)}${typeof page === "number" ? ` p${page}` : ""}`;
    const sourceFields = source["fields"];
    const fields = isYamlList(sourceFields) ? sourceFields.filter((f) => typeof f === "string") : [];
    for (const field of fields.length > 0 ? fields : Object.keys(extracted)) {
      const said = extracted[field];
      const value = note.data[field];
      if (said === undefined || value === undefined || same(value, said) || seen.has(field)) continue;
      seen.add(field);
      add({
        noteId: note.id,
        detector: "document",
        field,
        evidence: `${where} says ${show(said)}`,
        related: [doc.id],
        fix: { field, value: said },
      });
    }
  }
  const expires = note.data["expires"];
  if (!isDate(expires) || seen.has("expires")) return;
  for (const doc of notes) {
    if (doc.id === note.id || !listOf(doc.data["proves"]).some((p) => resolve(doc, p)?.id === note.id))
      continue;
    const said = doc.data["expires"];
    if (!isDate(said) || said === expires) continue;
    add({
      noteId: note.id,
      detector: "document",
      field: "expires",
      evidence: `${labelOf(doc)} says it expires ${said}`,
      related: [doc.id],
      fix: { field: "expires", value: said },
    });
    return;
  }
}

function impossible(note: ReviewNote, now: number, add: Add) {
  const { data } = note;
  for (const [first, second] of DATE_ORDER) {
    const a = data[first];
    const b = data[second];
    if (isPeriod(a) && isPeriod(b) && b.slice(0, a.length) < a.slice(0, b.length))
      add({
        noteId: note.id,
        detector: "impossible",
        field: second,
        evidence: `${second} ${b} is before ${first} ${a}`,
        related: [],
      });
  }
  const cgpa = data["cgpa"];
  const scale = data["scale"];
  if (typeof cgpa === "number" && (cgpa < 0 || (typeof scale === "number" && cgpa > scale)))
    add({
      noteId: note.id,
      detector: "impossible",
      field: "cgpa",
      evidence:
        typeof scale === "number" && cgpa > scale
          ? `${cgpa} is above the scale of ${scale}`
          : `${cgpa} is below 0`,
      related: [],
    });
  const date = data["date"];
  if (
    data["type"] === "TestScore" &&
    typeof data["overall"] === "number" &&
    isDate(date) &&
    date.slice(0, 10) > today(now)
  )
    add({
      noteId: note.id,
      detector: "impossible",
      field: "date",
      evidence: `This score is dated ${date}, after today (${today(now)}). Check the test date.`,
      related: [],
    });
  const test = str(data["test"]);
  const range = test !== undefined && Object.hasOwn(TESTS, test) ? TESTS[test] : undefined;
  if (!range || test === undefined) return;
  const outside = (value: number, [lo, hi]: readonly [number, number], step = range.step) =>
    value < lo || value > hi || Math.abs(value / step - Math.round(value / step)) > 1e-9;
  const overall = data["overall"];
  const off = (value: number, bounds: readonly [number, number], step = range.step) =>
    `${value} isn't a ${test} score (${bounds[0]} to ${bounds[1]}${step < 1 ? ` in steps of ${step}` : ""})`;
  if (typeof overall === "number" && outside(overall, range.overall))
    add({
      noteId: note.id,
      detector: "impossible",
      field: "overall",
      evidence: off(overall, range.overall),
      related: [],
    });
  const sections = data["sections"];
  if (!isFields(sections)) return;
  const scaleOf = (section: string) =>
    range.writing && /writing|^awa$/i.test(section)
      ? range.writing
      : { bounds: range.section, step: range.step };
  const bad = Object.entries(sections).find(
    ([name, v]) => typeof v === "number" && outside(v, scaleOf(name).bounds, scaleOf(name).step),
  );
  if (bad)
    add({
      noteId: note.id,
      detector: "impossible",
      field: "sections",
      evidence: `${bad[0]} ${off(Number(bad[1]), scaleOf(bad[0]).bounds, scaleOf(bad[0]).step)}`,
      related: [],
    });
  // Only the 0–120 scale has an additive total. A 1–6 band is not a sum.
  if (test === "toefl-ibt" && !bad && typeof overall === "number" && overall > 6 && overall <= 120) {
    const parts = ["reading", "listening", "speaking", "writing"].map((key) => sections[key]);
    if (parts.every((v) => typeof v === "number")) {
      const total = parts.reduce((a, b) => a + b, 0);
      if (total !== overall)
        add({
          noteId: note.id,
          detector: "impossible",
          field: "overall",
          evidence: `The four sections total ${total}, but overall is ${overall}. Check the report.`,
          related: [],
        });
    }
  }
  // IELTS: the overall band is the mean of the four sections, rounded to the nearest half (a quarter rounds up).
  const values = Object.values(sections);
  if (
    test.startsWith("ielts") &&
    !bad &&
    typeof overall === "number" &&
    values.length === 4 &&
    values.every((v) => typeof v === "number")
  ) {
    const mean = values.reduce((sum: number, v) => sum + v, 0) / 4;
    const band = Math.round(mean * 2) / 2;
    if (band !== overall)
      add({
        noteId: note.id,
        detector: "impossible",
        field: "overall",
        evidence: `The sections average ${mean}, which is a band of ${band.toFixed(1)}`,
        related: [],
        fix: { field: "overall", value: band },
      });
  }
}

const SourceEntry = arktype({ resource: "string", "page?": "unknown" });

/** A source that lives outside the record: a web page, or where something was said, like a chat. */
export const outsideRecord = (target: string) => /^(?!file:)[a-z][a-z0-9+.-]+:\S/i.test(target);

export function sourceReference(source: unknown) {
  let resource: string;
  let page: unknown;
  if (typeof source === "string") {
    resource = source;
  } else {
    const entry = SourceEntry(source);
    if (entry instanceof arktype.errors) return;
    resource = entry.resource;
    page = entry.page;
  }
  const match = /^([^#]+)#([^@]+)@([1-9]\d*)$/.exec(resource);
  const cite = match?.[1] && isUlid(match[1]) ? match : undefined;
  const file = /^file:([a-f0-9]{64})#p(\d+)$/.exec(resource);
  return {
    target: cite?.[1] ?? resource,
    field: cite?.[2],
    rev: cite ? Number(cite[3]) : undefined,
    sha: file?.[1],
    page: file ? Number(file[2]) : typeof page === "number" ? page : undefined,
  };
}

function proof(
  note: ReviewNote,
  proven: ReadonlySet<string>,
  resolve: Resolve,
  manifest: Manifest | null,
  add: Add,
) {
  if (note.data["type"] === "ProjectClaim") {
    const missing = (field: string, evidence: string) =>
      add({ noteId: note.id, detector: "proof", field, evidence, related: [] });
    if (resolve(note, note.data["project"])?.data["type"] !== "Project")
      missing("project", "Project unavailable");
    if (note.data["attribution"] === "unknown")
      missing("attribution", "Whose contribution or result was this?");
    const source = resolve(note, note.data["source"]);
    if (!source || source.id === note.id) missing("source", "No available source backs this claim");
    return;
  }
  if (!specOf(manifest, note.data)?.held || note.data["file"] !== undefined) return;
  const sources = listOf(note.data["sources"])
    .map(sourceReference)
    .filter((source) => source !== undefined);
  const broken = sources.find(
    (source) => !source.sha && !outsideRecord(source.target) && !resolve(note, source.target),
  );
  if (broken) {
    add({
      noteId: note.id,
      detector: "proof",
      field: "sources",
      evidence: `Its source ${show(broken.target)} isn't in the record`,
      related: [],
    });
    return;
  }
  if (sources.some((source) => !source.sha)) return;
  const type = str(note.data["type"]);
  if (!sources.length && !(manifest && type && Object.hasOwn(manifest.types, type))) return;
  if (!proven.has(note.id))
    add({
      noteId: note.id,
      detector: "proof",
      evidence: sources.length
        ? "Open the cited file to check that it is available"
        : "No document or source backs it",
      related: [],
    });
}

function stale(note: ReviewNote, now: number, add: Add) {
  const block = note.data["verified"];
  const date = note.data["date"];
  if (
    !isFields(block) &&
    (note.data["type"] === "Settings" || note.data["type"] === "Preference") &&
    isDate(date) &&
    now - Date.parse(date) > YEAR_MS
  ) {
    add({
      noteId: note.id,
      detector: "stale",
      field: "date",
      evidence: `Preference dated ${date}, over a year ago. Is it still current?`,
      related: [],
    });
  }
  const at = isFields(block) ? block["at"] : undefined;
  if (isDate(at) && now - Date.parse(at) > YEAR_MS)
    add({
      noteId: note.id,
      detector: "stale",
      evidence: `Checked ${at.slice(0, 10)}, over a year ago`,
      related: [],
    });
}

function reportConflicts(
  note: ReviewNote,
  other: ReviewNote,
  comparable: ReadonlyArray<string>,
  verified: ReadonlyMap<string, ReadonlySet<string>>,
  add: Add,
) {
  for (const field of comparable) {
    const a = note.data[field];
    const b = other.data[field];
    if (a === undefined || b === undefined || same(a, b)) continue;
    const pair: ReadonlyArray<readonly [ReviewNote, ReviewNote, YamlValue]> = [
      [note, other, b],
      [other, note, a],
    ];
    for (const [self, them, theirs] of pair)
      add({
        noteId: self.id,
        detector: "conflict",
        field,
        evidence: `${labelOf(them)} says ${show(theirs)}`,
        related: [them.id],
        ...(verified.get(them.id)?.has(field) && { fix: { field, value: theirs } }),
      });
  }
}

function sameItems(
  notes: ReadonlyArray<ReviewNote>,
  manifest: Manifest | null,
  verified: ReadonlyMap<string, ReadonlySet<string>>,
  add: Add,
) {
  const groups = new Map<string, Array<ReviewNote>>();
  for (const note of notes) {
    const key = specOf(manifest, note.data)?.key;
    if (!key || key.length === 0) continue;
    const values = key.map((field) => note.data[field]);
    if (values.some((v) => v === undefined || v === null || v === "")) continue;
    const id = JSON.stringify([
      note.data["type"],
      ...values.map((v) => (typeof v === "string" ? fold(v) : v)),
    ]);
    groups.set(id, [...(groups.get(id) ?? []), note]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const ranked = group.toSorted(
      (a, b) => (verified.get(b.id)?.size ?? 0) - (verified.get(a.id)?.size ?? 0),
    );
    const [first, ...rest] = ranked;
    if (!first) continue;
    const spec = specOf(manifest, first.data);
    const comparable = Object.keys(spec?.fields ?? {}).filter((field) => {
      const kind = spec?.fields[field]?.kind;
      return (
        !STRUCTURAL.has(field) && kind !== "list" && kind !== "relation" && !(spec?.key ?? []).includes(field)
      );
    });
    for (const [i, note] of ranked.entries())
      for (const other of ranked.slice(i + 1)) reportConflicts(note, other, comparable, verified, add);
    for (const note of rest) {
      const differs = comparable.some((field) => {
        const a = note.data[field];
        const b = first.data[field];
        return a !== undefined && b !== undefined && !same(a, b);
      });
      if (!differs)
        add({
          noteId: note.id,
          detector: "duplicate",
          evidence: `Same item as ${labelOf(first)}`,
          related: [first.id],
        });
    }
  }
}

const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");

function nearlySame(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let prev2: Array<number> = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost * 2);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d = Math.min(d, (prev2[j - 2] ?? 0) + 1);
      row.push(d);
    }
    prev2 = prev;
    prev = row;
  }
  return (prev[b.length] ?? 2) <= 1;
}

interface Name {
  readonly value: string;
  readonly folded: string;
  readonly words: ReadonlyArray<string>;
}

/** A name taken apart once. Every name is compared with every other, so doing it for each pair is most of the work. */
const nameOf = (value: string): Name => ({
  value,
  folded: fold(value),
  words: value
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean),
});

function oneName(a: Name, b: Name): boolean {
  if (a.folded === b.folded) return a.folded.length > 0;
  if (a.words.length !== b.words.length) return false;
  const at = a.words.findIndex((word, i) => word !== b.words[i]);
  if (at < 0 || a.words.some((word, i) => i > at && word !== b.words[i])) return false;
  const [x = "", y = ""] = [a.words[at], b.words[at]];
  return x.length >= 5 && y.length >= 5 && x[0] === y[0] && !/\d/.test(x + y) && nearlySame(x, y);
}

interface SpellingUse {
  readonly note: ReviewNote;
  readonly field: string;
  readonly value: string;
}

function reportSpellingPair(
  a: string,
  b: string,
  spellingsOf: ReadonlyMap<string, ReadonlyArray<SpellingUse>>,
  verified: ReadonlyMap<string, ReadonlySet<string>>,
  add: Add,
) {
  const usesA = spellingsOf.get(a) ?? [];
  const usesB = spellingsOf.get(b) ?? [];
  const checkedA = usesA.some((u) => verified.get(u.note.id)?.has(u.field));
  const checkedB = usesB.some((u) => verified.get(u.note.id)?.has(u.field));
  const winner =
    usesA.length !== usesB.length
      ? usesA.length > usesB.length
        ? a
        : b
      : checkedA !== checkedB
        ? checkedA
          ? a
          : b
        : undefined;
  for (const [mine, theirs, other] of [
    [usesA, usesB, b],
    [usesB, usesA, a],
  ] as const) {
    const fixable = winner !== undefined && winner !== mine[0]?.value;
    if (winner !== undefined && !fixable) continue;
    for (const use of mine)
      add({
        noteId: use.note.id,
        detector: "spelling",
        field: use.field,
        evidence: `${labelOf(theirs[0]?.note ?? use.note)} spells it ${other}`,
        related: [...new Set(theirs.map((u) => u.note.id))],
        ...(fixable && { fix: { field: use.field, value: other } }),
      });
  }
}

function spellings(
  notes: ReadonlyArray<ReviewNote>,
  manifest: Manifest | null,
  verified: ReadonlyMap<string, ReadonlySet<string>>,
  add: Add,
) {
  const uses: Array<SpellingUse> = [];
  for (const note of notes) {
    const spec = specOf(manifest, note.data);
    if (!spec) continue;
    for (const [field, fieldSpec] of Object.entries(spec.fields)) {
      const value = note.data[field];
      if ((fieldSpec.kind ?? "text") !== "text" || fieldSpec.values || typeof value !== "string") continue;
      if (STRUCTURAL.has(field) || /^secret:|:\/\//.test(value) || /\d{4,}/.test(value)) continue;
      uses.push({ note, field, value });
    }
  }
  const spellingsOf = new Map<string, Array<SpellingUse>>();
  for (const use of uses) {
    const same = spellingsOf.get(use.value);
    if (same) same.push(use);
    else spellingsOf.set(use.value, [use]);
  }
  const names = [...spellingsOf.keys()].map(nameOf);
  for (const [i, a] of names.entries())
    for (const b of names.slice(i + 1)) {
      if (oneName(a, b)) reportSpellingPair(a.value, b.value, spellingsOf, verified, add);
    }
}

const BOUNDS = {
  gte: (value: number, bound: number) => value >= bound,
  lte: (value: number, bound: number) => value <= bound,
  gt: (value: number, bound: number) => value > bound,
  lt: (value: number, bound: number) => value < bound,
} satisfies Record<(typeof BOUND_KEYS)[number], (value: number, bound: number) => boolean>;
const BOUND_WORDS = { gte: "at least", lte: "at most", gt: "over", lt: "under" } satisfies Record<
  keyof typeof BOUNDS,
  string
>;

function meetsBounds(note: ReviewNote, check: Fields): boolean {
  const field = check["field"];
  if (typeof field !== "string") return true;
  const value = valueAt(note.data, field);
  return Object.entries(BOUNDS).every(([key, holds]) => {
    const bound = check[key];
    return typeof bound !== "number" || (typeof value === "number" && holds(value, bound));
  });
}

const isOpen = (note: ReviewNote) =>
  note.data["type"] === "Application" && note.data["status"] !== "decision";

export function usedBy(notes: ReadonlyArray<ReviewNote>, now: number): Map<string, Array<string>> {
  const resolve = resolver(notes);
  const superseded = new Set(notes.flatMap((n) => [resolve(n, n.data["supersedes"])?.id ?? []].flat()));
  const current = notes.filter((n) => !superseded.has(n.id));
  const used = new Map<string, Array<string>>();
  for (const { application, matches } of requirements(notes, current, resolve, now))
    for (const match of matches)
      used.set(match.id, [...new Set([...(used.get(match.id) ?? []), application.id])]);
  return used;
}

export interface Requirement {
  readonly need: string;
  readonly status: "met" | "missing";
  readonly by: ReadonlyArray<string>;
  readonly why?: string;
}

const filtersOf = (check: Partial<Fields>) => Object.entries(check).filter(([key]) => !CHECK_KEYS.has(key));

export function requirementsOf(
  application: ReviewNote,
  notes: ReadonlyArray<ReviewNote>,
  now: number,
): Array<Requirement> {
  const resolve = resolver(notes);
  const superseded = new Set(notes.flatMap((n) => [resolve(n, n.data["supersedes"])?.id ?? []].flat()));
  const current = notes.filter((n) => !superseded.has(n.id));
  return listOf(application.data["requirements"]).map((item): Requirement => {
    const requirement = parseRequirement(item);
    if ("invalid" in requirement) {
      const need = isFields(item) ? str(item["need"]) : undefined;
      return {
        need: need ?? show(item),
        status: "missing",
        by: [],
        why: `Its check can't run: ${requirement.invalid}`,
      };
    }
    const { need, check } = requirement;
    if (check === "manual")
      return requirement.done
        ? { need, status: "met", by: [] }
        : { need, status: "missing", by: [], why: "Not ticked yet: the person marks it done (done: true)" };
    const forThis = (note: ReviewNote) =>
      check.for !== "this" || resolve(note, note.data["for"])?.id === application.id;
    const candidates = current.filter(
      (note) =>
        note.data["type"] === check.type &&
        forThis(note) &&
        filtersOf(check).every(([key, want]) => same(note.data[key], want)),
    );
    const wanted = check.count_gte ?? 1;
    const many = wanted > 1 ? `, ${wanted} needed` : "";
    if (candidates.length === 0) {
      const filters = filtersOf(check).map(([key, want]) => `${key} ${show(want)}`);
      const what = [check.type, ...(filters.length > 0 ? [`with ${filters.join(", ")}`] : [])];
      if (check.for === "this") what.push("for this application");
      return { need, status: "missing", by: [], why: `No ${what.join(" ")}${many}` };
    }
    const dated = check.valid_on === undefined ? today(now) : application.data[check.valid_on];
    if (!isDate(dated))
      return {
        need,
        status: "missing",
        by: [],
        why: `${labelOf(application)} has no ${check.valid_on} to check it on`,
      };
    const on = dated.slice(0, 10);
    const reasons: Array<string> = [];
    const valid = candidates.filter((note) => {
      const field = check.field;
      const value = field === undefined ? undefined : valueAt(note.data, field);
      const short = BOUND_KEYS.filter((key) => {
        const bound = check[key];
        return bound !== undefined && !(typeof value === "number" && BOUNDS[key](value, bound));
      });
      if (field !== undefined && short.length > 0) {
        const needs = short.map((key) => `${BOUND_WORDS[key]} ${show(check[key])}`).join(" and ");
        reasons.push(
          `${labelOf(note)}: ${field} ${value === undefined ? "missing" : show(value)}, needs ${needs}`,
        );
        return false;
      }
      const expires = note.data["expires"];
      if (isDate(expires) && expires.slice(0, 10) < on) {
        reasons.push(
          `${labelOf(note)}: expires ${expires.slice(0, 10)}, before ${check.valid_on ?? "today"} ${on}`,
        );
        return false;
      }
      return true;
    });
    if (valid.length >= wanted) return { need, status: "met", by: valid.map((note) => note.id) };
    const counted = valid.length > 0 ? [`${valid.length} of ${wanted} needed`] : [];
    return { need, status: "missing", by: [], why: [...counted, ...reasons].join("; ") };
  });
}

export function meetsEdges(
  notes: ReadonlyArray<ReviewNote>,
  now: number,
): Array<{ readonly from: string; readonly to: string }> {
  return notes
    .filter((note) => note.data["type"] === "Application")
    .flatMap((application) =>
      [...new Set(requirementsOf(application, notes, now).flatMap((r) => r.by))].map((from) => ({
        from,
        to: application.id,
      })),
    );
}

function* requirements(
  notes: ReadonlyArray<ReviewNote>,
  current: ReadonlyArray<ReviewNote>,
  resolve: Resolve,
  now: number,
) {
  for (const application of notes.filter(isOpen))
    for (const requirement of listOf(application.data["requirements"])) {
      const check = isFields(requirement) ? requirement["check"] : undefined;
      if (!isFields(check) || typeof check["type"] !== "string") continue;
      const matches = current.filter(
        (note) =>
          note.data["type"] === check["type"] &&
          meetsBounds(note, check) &&
          Object.entries(check).every(([key, want]) => {
            if (key === "for")
              return want !== "this" || resolve(note, note.data["for"])?.id === application.id;
            return CHECK_KEYS.has(key) || same(note.data[key], want);
          }),
      );
      const validOn = str(check["valid_on"]);
      const on =
        validOn !== undefined && isDate(application.data[validOn]) ? application.data[validOn] : undefined;
      yield {
        application,
        requirement,
        matches,
        on: on ?? today(now),
        named: on !== undefined ? validOn : undefined,
      };
    }
}

function expiries(
  notes: ReadonlyArray<ReviewNote>,
  current: ReadonlyArray<ReviewNote>,
  resolve: Resolve,
  now: number,
  add: Add,
) {
  const expired = new Set<string>();
  for (const { application, matches, on, named } of requirements(notes, current, resolve, now)) {
    const expiring = matches.flatMap((note) => {
      const expires = note.data["expires"];
      return isDate(expires) ? [{ note, expires }] : [];
    });
    if (expiring.length === 0 || expiring.length < matches.length) continue;
    const picked = expiring.toSorted((a, b) => b.expires.localeCompare(a.expires))[0];
    if (!picked) continue;
    const latest = picked.note;
    const expires = picked.expires.slice(0, 10);
    if (expires < on) {
      expired.add(latest.id);
      add({
        noteId: latest.id,
        detector: "expired",
        field: "expires",
        evidence: `Expires ${expires}, before ${labelOf(application)}${named ? `'s ${named}` : ""} ${on}`,
        related: [application.id],
      });
      add({
        noteId: application.id,
        detector: "expired",
        field: "requirements",
        evidence: `Relies on ${labelOf(latest)}, which ${named ? `expires ${expires}, before its ${named} ${on}` : `expired ${expires}`}`,
        related: [latest.id],
      });
    } else if (named === undefined && stageOf(expires, now) !== undefined)
      add({
        noteId: application.id,
        detector: "expiring",
        field: "requirements",
        evidence: `Relies on ${labelOf(latest)}, which expires ${expiresIn(expires, now)}`,
        related: [latest.id],
      });
  }
  for (const note of current) {
    const expires = note.data["expires"];
    if (expired.has(note.id) || !isDate(expires) || stageOf(expires, now) === undefined) continue;
    add({
      noteId: note.id,
      detector: "expiring",
      field: "expires",
      evidence: `Expires ${expiresIn(expires, now)}`,
      related: [],
    });
  }
}

function deadLinks(
  notes: ReadonlyArray<ReviewNote>,
  current: ReadonlyArray<ReviewNote>,
  resolve: Resolve,
  now: number,
  add: Add,
) {
  const relies = new Map<ReviewNote, Set<ReviewNote>>();
  const rely = (link: ReviewNote, application: ReviewNote) =>
    relies.set(link, (relies.get(link) ?? new Set()).add(application));
  for (const { application, matches } of requirements(notes, current, resolve, now))
    for (const match of matches) if (match.data["type"] === "Link") rely(match, application);
  for (const link of current) {
    const application = link.data["type"] === "Link" ? resolve(link, link.data["for"]) : undefined;
    if (application && isOpen(application)) rely(link, application);
  }
  for (const [link, applications] of relies) {
    const synced = link.data["synced"];
    if (!isFields(synced) || synced["url"] !== link.data["url"]) continue;
    const apps = [...applications];
    const names = apps.map(labelOf);
    const who = `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)} rely` : `${names[0]} relies`} on it`;
    const related = apps.map((app) => app.id);
    const checked = typeof synced["checked"] === "string" ? synced["checked"].slice(0, 10) : undefined;
    if (synced["status"] === "dead")
      add({
        noteId: link.id,
        detector: "dead",
        field: "url",
        evidence: `Gone (${show(synced["code"])}) when checked${checked ? ` ${checked}` : ""}, and ${who}`,
        related,
      });
    else if (synced["status"] === "unchecked")
      add({
        noteId: link.id,
        detector: "unchecked",
        field: "url",
        evidence: `Couldn't be checked: ${show(synced["why"])}, and ${who}`,
        related,
      });
  }
}

const WRONG = new Set<Detector>([
  "document",
  "duplicate",
  "impossible",
  "spelling",
  "expired",
  "drift",
  "dead",
  "misfiled",
  "rule",
]);

const DATED = new Set<Detector>(["stale", "expiring"]);

const rankOf = (check: Check) =>
  check.detector === "conflict" ? 0 : WRONG.has(check.detector) ? 1 : DATED.has(check.detector) ? 2 : 3;

function markOf(
  checks: ReadonlyArray<Check>,
  verified: ReadonlyArray<string>,
  body: boolean,
  data: Fields,
): Mark {
  if (checks.some((c) => c.detector === "conflict")) return "conflict";
  if (checks.some((c) => WRONG.has(c.detector))) return "wrong";
  if (checks.some((c) => DATED.has(c.detector))) return "stale";
  if (verified.length === 0 && !body) return "unproven";
  const synced = data["synced"];
  const unreadProfile =
    data["type"] === "Profile" &&
    isFields(synced) &&
    typeof synced["unchecked"] === "string" &&
    synced["unchecked"].trim() !== "";
  if (checks.some((c) => c.detector === "proof" || (c.detector === "unchecked" && !unreadProfile)))
    return "unproven";
  return "checked";
}

/** What came in, what was asked and what was written down on a day: none of it is a fact to check. */
const NOT_ITEMS: ReadonlySet<string> = new Set(["InboxItem", "Question", "WorkLog", "Diary"]);

export function overview(notes: ReadonlyArray<ReviewNote>, manifest: Manifest | null, now: number): Overview {
  const typed = notes.flatMap((note) => {
    const type = str(note.data["type"]);
    return type !== undefined && !NOT_ITEMS.has(type) ? [{ note, type }] : [];
  });
  const resolve = resolver(notes);
  const checks = detect(notes, manifest, now);
  const checksOf = Map.groupBy(checks, (check) => check.noteId);
  const used = usedBy(notes, now);
  const superseded = new Set(
    typed.flatMap(({ note: n }) => [resolve(n, n.data["supersedes"])?.id ?? []].flat()),
  );
  const order = Object.keys(manifest?.types ?? {});
  const rank = (type: string) => (order.includes(type) ? order.indexOf(type) : order.length);
  const items = typed
    .map(({ note, type }): Item => {
      const mine = (checksOf.get(note.id) ?? []).toSorted((a, b) => rankOf(a) - rankOf(b));
      const verified = verifiedFields(note.data);
      const body = bodyVerified(note.data);
      const [flag] = mine;
      return {
        noteId: note.id,
        path: note.path,
        type,
        headline: headline(note, manifest),
        mark: markOf(mine, verified, body, note.data),
        checks: mine,
        verified,
        bodyVerified: body,
        usedBy: used.get(note.id) ?? [],
        superseded: superseded.has(note.id),
        aside: flag?.evidence ?? (superseded.has(note.id) ? "superseded" : proofOf(note, resolve)),
      };
    })
    .toSorted(
      (a, b) =>
        rank(a.type) - rank(b.type) ||
        a.type.localeCompare(b.type) ||
        a.path.localeCompare(b.path, undefined, { numeric: true }),
    );
  const counts = { items: 0, checked: 0, wrong: 0, unproven: 0, stale: 0, conflict: 0 };
  for (const item of items)
    if (!item.superseded) {
      counts.items++;
      counts[item.mark]++;
    }
  return { items, counts };
}

function proofOf(note: ReviewNote, resolve: Resolve): string {
  if (note.data["type"] === "ProjectClaim") {
    const source = resolve(note, note.data["source"]);
    return source && source.id !== note.id ? "proof: " + labelOf(source) : "";
  }
  const [source] = listOf(note.data["sources"]).filter(isFields);
  const doc = source && resolve(note, source["resource"]);
  if (!source || !doc) return "";
  const page = source["page"];
  return `proof: ${labelOf(doc)}${typeof page === "number" ? ` p${page}` : ""}`;
}

const SEVERITY: Record<Mark, number> = { conflict: 0, wrong: 1, stale: 2, unproven: 3, checked: 4 };

export function reviewQueue(items: ReadonlyArray<Item>): Array<Item> {
  const tier = (item: Item) =>
    item.mark === "conflict" || item.mark === "wrong" ? 0 : item.usedBy.length > 0 ? 1 : 2;
  return items
    .filter((item) => !item.superseded && item.mark !== "checked")
    .toSorted((a, b) => tier(a) - tier(b) || SEVERITY[a.mark] - SEVERITY[b.mark]);
}

const progress = (body = "") =>
  sectionsOf(body).sections.find((section) => section.heading === "Progress")?.text;
const excerpt = (value: string) => (value.length > 180 ? value.slice(0, 177) + "…" : value);
function sourceLabel(note: ReviewNote) {
  const checked = note.data["verified"];
  const date = note.data["date"] ?? note.data["issued"];
  return [
    note.path,
    note.rev !== undefined && `r${note.rev}`,
    isDate(date) && date.slice(0, 10),
    isFields(checked) && isDate(checked["at"]) && `checked ${checked["at"].slice(0, 10)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function projects(notes: ReadonlyArray<ReviewNote>, add: Add) {
  const groups = new Map<string, Array<ReviewNote>>();
  for (const note of notes) {
    if (note.data["type"] !== "Project") continue;
    const current = progress(note.body);
    for (const proposal of note.pending ?? []) {
      const next = progress(proposal.after);
      if (!current || same(current, next)) continue;
      add({
        noteId: note.id,
        detector: "conflict",
        field: "body",
        related: [],
        proposal: proposal.id,
        evidence: `Saved Progress (${bodyVerified(note.data) ? "body checked" : "body unverified"}): ${excerpt(current)}. Waiting proposal (not applied): ${next ? excerpt(next) : "removes Progress"}. Check which is current.`,
      });
    }
    const title = str(note.data["title"])?.trim().replaceAll(/\s+/g, " ").toLowerCase();
    if (!title) continue;
    const group = groups.get(title) ?? [];
    group.push(note);
    groups.set(title, group);
  }
  const repo = (n: ReviewNote) => (isFields(n.data["synced"]) ? n.data["synced"]["repo_id"] : undefined);
  for (const group of groups.values()) {
    for (const note of group) {
      for (const field of ["summary", "body"]) {
        const claim = (n: ReviewNote) =>
          field === "body" ? progress(n.body) : str(n.data["summary"])?.match(/^decision:\s*.+/im)?.[0];
        const mine = claim(note);
        if (!mine) continue;
        const other = group.find(
          (n) =>
            n !== note &&
            !(repo(n) && repo(note) && repo(n) !== repo(note)) &&
            claim(n) &&
            !same(mine, claim(n)),
        );
        if (!other) continue;
        add({
          noteId: note.id,
          detector: "conflict",
          field,
          related: [other.id],
          evidence: `Same project title, different ${field === "body" ? "Progress" : "decisions"}. Check whether they disagree. ${excerpt(mine)} ↔ ${excerpt(claim(other) ?? "")}`,
        });
      }
    }
  }
}

export function reviewEvidence(notes: ReadonlyArray<ReviewNote>, manifest: Manifest | null, now: number) {
  const resolve = resolver(notes);
  const byId = new Map(notes.map((n) => [n.id, n]));
  const supersededBy = new Map<string, string>();
  const questions = new Map<string, string>();
  for (const note of notes) {
    const old = resolve(note, note.data["supersedes"]);
    if (old) supersededBy.set(old.id, note.id);
    if (note.data["type"] === "Question" && note.data["status"] === "open") {
      const about = resolve(note, note.data["about"]);
      const field = str(note.data["field"]);
      if (about && (!field || sameValue(valueAt(about.data, field), note.data["was"])))
        questions.set(`${about.id}.${field ?? ""}`, note.id);
    }
  }
  const current = notes.filter((n) => !supersededBy.has(n.id));
  const verified = new Map(current.map((n) => [n.id, new Set(verifiedFields(n.data))]));
  const checks: Array<Check> = [];
  const add = (check: Check) => {
    const note = byId.get(check.noteId);
    if (!note) return;
    const field = check.field ?? "verified";
    const sources = [note, ...check.related.flatMap((id) => byId.get(id) ?? [])];
    const question = questions.get(`${note.id}.${field}`) ?? questions.get(`${note.id}.`);
    const citations = sources.flatMap((n, i) => {
      if (n.rev === undefined) return [];
      let claim = field;
      if (i && check.decision && n.id !== check.decision) claim = "title";
      if (
        i &&
        check.detector === "document" &&
        isFields(n.data["extracted"]) &&
        Object.hasOwn(n.data["extracted"], field)
      )
        claim = `extracted.${field}`;
      return [`${n.id}#${claim}@${n.rev}`];
    });
    const evidence =
      citations.length && check.detector !== "duplicate"
        ? `${check.evidence} (${sources.map(sourceLabel).join(" / ")})`
        : check.evidence;
    checks.push({
      ...check,
      evidence,
      ...(question && { question }),
      ...(citations.length && { citations }),
    });
  };
  for (const note of current) {
    documents(note, notes, resolve, add);
    stale(note, now, add);
  }
  for (const note of notes) {
    const old = resolve(note, note.data["supersedes"]);
    const expected = note.data["supersedes_rev"];
    if (!old || old.rev === undefined || typeof expected !== "number" || old.rev === expected) continue;
    let currentId = note.id;
    const seen = new Set<string>();
    while (!seen.has(currentId)) {
      seen.add(currentId);
      const next = supersededBy.get(currentId);
      if (!next) break;
      currentId = next;
    }
    add({
      noteId: currentId,
      detector: "conflict",
      field: "supersedes",
      decision: note.id,
      related: currentId === note.id ? [old.id] : [old.id, note.id],
      evidence:
        "The superseded note changed after review. Check the latest revision before relying on this decision.",
    });
  }
  sameItems(current, manifest, verified, (check) => {
    if (check.field && verified.get(check.noteId)?.has(check.field) && !check.fix) return;
    add(check);
  });
  projects(current, add);
  return { checks, supersededBy };
}
