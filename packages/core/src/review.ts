// Overview and review (docs/product/features/review.md): a headline and a mark for every item, and the
// deterministic detectors that flag what looks wrong. Pure over parsed notes, so the site, the record's tools
// and a laptop copy all judge alike. Nothing here guesses: a flag names the stored values it compared, and a fix
// is offered only when the record itself says what the value should be.
import type { PatchOp, YamlValue } from "./patch.ts";
import { PathError, pathKey, resolveRelation } from "./paths.ts";
import { BOUNDS as BOUND_KEYS, BUILT_IN_TYPES, parseRequirement } from "./schema.ts";
import type { Manifest } from "./schema.ts";
import { isUlid } from "./ids.ts";
import { sameValue, valueAt } from "./question-value.ts";
import { sectionsOf } from "./sections.ts";
import { driftChecks } from "./profiles.ts";

/** Only visible notes and proposals enter review. */
export interface ReviewNote {
  readonly rev?: number;
  readonly body?: string;
  readonly pending?: ReadonlyArray<{ readonly id: string; readonly after: string }>;
  readonly id: string;
  readonly path: string;
  readonly data: Readonly<Record<string, unknown>>;
}

/** ✓ checked, ! looks wrong, ? unchecked or unproven, stale (checked over a year ago, or expiring soon), conflict. */
export type Mark = "checked" | "wrong" | "unproven" | "stale" | "conflict";

export type Detector =
  /** The note disagrees with what its own document says. */
  | "document"
  /** Two notes about the same item disagree. */
  | "conflict"
  /** Two notes are the same item. */
  | "duplicate"
  /** A value that can't be: an end before its start, a score above the test's maximum. */
  | "impossible"
  /** A fact with no document or source behind it. */
  | "proof"
  /** One name written two ways. */
  | "spelling"
  /** An item an open application relies on runs out before the date it must be valid on; the application too. */
  | "expired"
  /** An item runs out within `REMIND_DAYS[0]` days; each open application left relying on it alone too. */
  | "expiring"
  /** Checked, but over a year ago. */
  | "stale"
  /** One of the person's own profiles (LinkedIn, X, Google Scholar) says something else than the record. */
  | "drift"
  /** A saved link an open application relies on is gone (404 or 410 at its last check). */
  | "dead"
  /** A profile couldn't be read, or isn't shown to be the person's yet, so nothing was compared. */
  | "unchecked";

export interface Check {
  /** The note whose supersedes edge needs confirmation, possibly further back in history. */
  readonly decision?: string;
  readonly citations?: ReadonlyArray<string>;
  readonly proposal?: string;
  readonly question?: string;
  readonly noteId: string;
  readonly detector: Detector;
  readonly field?: string;
  /** What was found, from stored values: `transcript p2 says 3.71`. */
  readonly evidence: string;
  /** The other notes the evidence comes from. */
  readonly related: ReadonlyArray<string>;
  /** The fix the record itself suggests: set this field to this value. */
  readonly fix?: { readonly field: string; readonly value: YamlValue };
  /** For drift, the record's text to paste into the outside profile so it says the same. */
  readonly paste?: string;
}

export interface Item {
  readonly noteId: string;
  readonly path: string;
  readonly type: string;
  readonly headline: string;
  readonly mark: Mark;
  readonly checks: ReadonlyArray<Check>;
  /** The fields the person verified. */
  readonly verified: ReadonlyArray<string>;
  /** The person checked its body (`bodyVerified`). */
  readonly bodyVerified: boolean;
  /** The open applications that rely on this item. */
  readonly usedBy: ReadonlyArray<string>;
  /** A newer note supersedes this one: history, not current. */
  readonly superseded: boolean;
  /** One short line beside the headline: the first flag's evidence, or what proves it. */
  readonly aside: string;
}

export interface Overview {
  /** Grouped by type in the manifest's order, then by path. */
  readonly items: ReadonlyArray<Item>;
  readonly counts: Readonly<Record<Mark, number>> & { readonly items: number };
}

const YEAR_MS = 365 * 24 * 60 * 60_000;
/** Fields that hold structure, not a value someone could mistype. */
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
/** Requirement check keys that aren't field filters. */
const CHECK_KEYS = new Set(["type", "field", "gte", "lte", "gt", "lt", "valid_on", "count_gte", "for"]);
/** Pairs of dates where the second can't come before the first. */
const DATE_ORDER = [
  ["start", "end"],
  ["issued", "expires"],
  ["date", "expires"],
] as const;

/** What each test's scores can be: overall and section ranges, and the step bands move in. */
const TESTS: Readonly<
  Record<
    string,
    {
      readonly overall: readonly [number, number];
      readonly section: readonly [number, number];
      readonly step: number;
      /** The essay section, when it is scored on a scale of its own: its bounds and step. */
      readonly writing?: { readonly bounds: readonly [number, number]; readonly step: number };
    }
  >
> = {
  "ielts-academic": { overall: [0, 9], section: [0, 9], step: 0.5 },
  "ielts-general": { overall: [0, 9], section: [0, 9], step: 0.5 },
  "toefl-ibt": { overall: [0, 120], section: [0, 30], step: 1 },
  // Analytical Writing is scored 0 to 6 in half points, unlike Verbal and Quantitative.
  gre: { overall: [260, 340], section: [130, 170], step: 1, writing: { bounds: [0, 6], step: 0.5 } },
};

const str = (value: unknown) => (typeof value === "string" ? value : undefined);
const isDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value);
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const today = (now: number) => new Date(now).toISOString().slice(0, 10);
const DAY_MS = 24 * 60 * 60_000;

/**
 * How many days before an item expires the person hears about it (docs/product/features/applications.md), and on
 * the day itself: the record's alarm wakes at the start of each of these days (UTC), as dates are kept.
 */
export const REMIND_DAYS = [60, 30, 7, 0] as const;
/** Which reminder an item is in: 60 for 60 to 31 days left, 30, 7, and 0 on the day. */
export type Stage = (typeof REMIND_DAYS)[number];

/** Whole days from `now`'s day to the day `expires` names; negative once it has passed. */
const daysLeft = (expires: string, now: number) =>
  Math.round((Date.parse(expires.slice(0, 10)) - Date.parse(today(now))) / DAY_MS);

/** The reminder an item expiring on `expires` is in on `now`'s day, if it expires within 60 days or today. */
export function stageOf(expires: unknown, now: number): Stage | undefined {
  if (!isDate(expires)) return undefined;
  const left = daysLeft(expires, now);
  return left < 0 ? undefined : REMIND_DAYS.findLast((days) => left <= days);
}

/** When the next reminder for an item expiring on `expires` starts after `now`, if one is still to come. */
export function nextStageAt(expires: unknown, now: number): number | undefined {
  if (!isDate(expires)) return undefined;
  const day = Date.parse(expires.slice(0, 10));
  return REMIND_DAYS.map((days) => day - days * DAY_MS).find((at) => at > now);
}

/** The notes a reminder may name on `now`'s day: current (none supersedes them), expiring within 60 days or today. */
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

/** When an item that hasn't expired yet does, as a reminder says it: `2026-12-20, in 35 days`, or `today`. */
export function expiresIn(expires: string, now: number): string {
  const left = daysLeft(expires, now);
  return `${expires.slice(0, 10)}, ${left === 0 ? "today" : `in ${left} ${left === 1 ? "day" : "days"}`}`;
}

/** A value as a line of text shows it. */
export function show(value: unknown): string {
  if (Array.isArray(value)) return value.map(show).join(", ");
  if (isRecord(value))
    return Object.entries(value)
      .map(([key, v]) => `${key} ${show(v)}`)
      .join(", ");
  return String(value);
}

/** A finite number or a numeric string like `"8.0"`, never `null`, booleans, arrays or empty strings. */
const numeric = (value: unknown): number | undefined =>
  typeof value === "number"
    ? Number.isFinite(value)
      ? value
      : undefined
    : typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())
      ? Number(value)
      : undefined;

/** Equal as values: numbers as numbers, text ignoring case and spacing, collections item by item. */
function same(a: unknown, b: unknown): boolean {
  if (typeof a === "number" || typeof b === "number") {
    const [na, nb] = [numeric(a), numeric(b)];
    return na !== undefined && nb !== undefined && na === nb;
  }
  if (typeof a === "string" && typeof b === "string")
    return a.trim().replaceAll(/\s+/g, " ").toLowerCase() === b.trim().replaceAll(/\s+/g, " ").toLowerCase();
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => same(a[key], b[key]));
  }
  return a === b;
}

/** The fields a note's `verified` block names; every field when it names none (as approvals read it). */
export function verifiedPaths(data: Readonly<Record<string, unknown>>): Array<string> {
  const block = data["verified"];
  if (!isRecord(block)) return [];
  const fields = block["fields"];
  return Array.isArray(fields) && fields.every((f) => typeof f === "string")
    ? fields
    : Object.keys(data).filter((key) => key !== "verified");
}

/** Overview marks roll up to the top-level field. Citations use the exact paths instead. */
export function verifiedFields(data: Readonly<Record<string, unknown>>): Array<string> {
  return verifiedPaths(data).map((f) => f.split(".")[0] ?? f);
}

/** The fields one review covers: the type's own values, never its structure. */
export function reviewFields(
  data: Readonly<Record<string, unknown>>,
  manifest: Manifest | null,
): Array<string> {
  const spec = specOf(manifest, data);
  return Object.keys(data).filter((key) => {
    // A person checks the record's values, not a connector's snapshot of another site.
    if (key === "synced" || STRUCTURAL.has(key)) return false;
    const kind = spec?.fields[key]?.kind;
    if (spec) return Object.hasOwn(spec.fields, key) && kind !== "list" && kind !== "relation";
    return !Array.isArray(data[key]);
  });
}

/**
 * Whether the person checked the note's markdown body. A note with no value fields (a `Fact` that is all prose)
 * shows its body on the review card, so Correct writes `body: true` in `verified`, and approvals guard the body
 * from then. A flag of its own rather than a name in `fields`, so no front-matter field can pass for the body.
 */
export function bodyVerified(data: Readonly<Record<string, unknown>>): boolean {
  const block = data["verified"];
  return isRecord(block) && block["body"] === true;
}

/**
 * Whether Correct checks the note's body, so its review card shows it: the note has no value fields, or its body
 * was checked before (it has gained a value field since), whose check Correct renews.
 */
export function reviewsBody(data: Readonly<Record<string, unknown>>, manifest: Manifest | null): boolean {
  return reviewFields(data, manifest).length === 0 || bodyVerified(data);
}

/**
 * The edit "Correct" makes: `verified` for the fields shown, and for the body when the card shows it
 * (`reviewsBody`), at the revision the person saw. `fields` stays a list, empty for a body alone, since a block
 * without one covers every field. Inside a review session the record lets it through on the session's one
 * signature (contract §4).
 */
export function verifyOps(
  data: Readonly<Record<string, unknown>>,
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

const specOf = (manifest: Manifest | null, data: Readonly<Record<string, unknown>>) => {
  const type = str(data["type"]);
  if (type === undefined) return undefined;
  if (manifest && Object.hasOwn(manifest.types, type)) return manifest.types[type];
  return Object.hasOwn(BUILT_IN_TYPES, type) ? BUILT_IN_TYPES[type] : undefined;
};

/**
 * One line for an item from its type's `headline` template: `{field}` is the value, `{field|year}` its year,
 * `{field|month}` its month, `{field|1}` a number to one decimal. Parts are separated by ` · `; a part with a
 * missing value is left out, so a headline never shows a blank or a guess. No template: the title.
 */
const pathIn = (data: Readonly<Record<string, unknown>>, field: string): unknown =>
  field.split(".").reduce<unknown>((at, key) => (isRecord(at) ? at[key] : undefined), data);

/**
 * A field's value; for one the person left empty, what a connector found for it in the note's `synced:` block (a
 * paper's author position, matched by ORCID iD). The person's own value always wins.
 */
export function fieldOf(data: Readonly<Record<string, unknown>>, field: string): unknown {
  const own = pathIn(data, field);
  return own === undefined || own === null || own === "" ? pathIn(data, `synced.${field}`) : own;
}

export function headline(note: ReviewNote, manifest: Manifest | null): string {
  const title = str(fieldOf(note.data, "title")) ?? note.path;
  const template = specOf(manifest, note.data)?.headline;
  if (template === undefined) return title;
  const parts = template.split(" · ").flatMap((part) => {
    let missing = false;
    const filled = part.replaceAll(/\{([\w.]+)(?:\|(\w+))?\}/g, (_, field: string, format?: string) => {
      // `{synced.venue}` reaches into a mapping, such as the block a connector fills.
      const value = field === "title" ? title : fieldOf(note.data, field);
      if (value === undefined || value === null || value === "") {
        missing = true;
        return "";
      }
      // A registry's date may be only a month or a year (`2026-03`, `2026`).
      if (format === "year" && typeof value === "string" && /^\d{4}(?:-|$)/.test(value))
        return value.slice(0, 4);
      if (format === "month" && isDate(value)) return value.slice(0, 7);
      if (format !== undefined && /^\d$/.test(format) && typeof value === "number")
        return value.toFixed(Number(format));
      return show(value);
    });
    return missing ? [] : [filled];
  });
  return parts.length > 0 ? parts.join(" · ") : title;
}

/** Finds notes by relation (a path relative to the note, or an id), as the record resolves them. */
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
const listOf = (value: unknown): ReadonlyArray<unknown> =>
  Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];

/** Every check on the record, note by note in path order. */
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
    // A name or value the person checked on this note isn't flagged for disagreeing with another note.
    if (check.detector === "spelling" && check.field !== undefined)
      if (verified.get(check.noteId)?.has(check.field)) return;
    checks.push(check);
  };
  const current = notes.filter((note) => !superseded.has(note.id));

  for (const note of notes) {
    impossible(note, now, add);
  }
  for (const note of current) {
    proof(note, notes, resolve, manifest, add);
  }
  checks.push(...reviewEvidence(notes, manifest, now).checks);
  spellings(current, manifest, verified, add);
  expiries(notes, current, resolve, now, add);
  deadLinks(notes, current, resolve, now, add);
  for (const check of driftChecks(notes)) add(check);
  const order = new Map(notes.map((note, i) => [note.id, i]));
  return checks.toSorted((a, b) => (order.get(a.noteId) ?? 0) - (order.get(b.noteId) ?? 0));
}

type Add = (check: Check) => void;
type Resolve = ReturnType<typeof resolver>;

/**
 * Note vs its own document: each source names a document and the fields it proves; the document's `extracted`
 * mapping is what it says. A document that proves the note and expires must expire when the note does.
 */
function documents(note: ReviewNote, notes: ReadonlyArray<ReviewNote>, resolve: Resolve, add: Add) {
  const seen = new Set<string>();
  for (const source of listOf(note.data["sources"])) {
    if (!isRecord(source)) continue;
    const doc = resolve(note, source["resource"]);
    const extracted = doc?.data["extracted"];
    if (!doc || !isRecord(extracted)) continue;
    const page = source["page"];
    const where = `${labelOf(doc)}${typeof page === "number" ? ` p${page}` : ""}`;
    const fields = Array.isArray(source["fields"])
      ? source["fields"].filter((f) => typeof f === "string")
      : [];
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
        fix: { field, value: said as YamlValue },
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

/** Values that can't be: dates out of order, a grade above its scale, a score outside what the test gives. */
function impossible(note: ReviewNote, now: number, add: Add) {
  const { data } = note;
  for (const [first, second] of DATE_ORDER) {
    const a = data[first];
    const b = data[second];
    if (isDate(a) && isDate(b) && b < a)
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
  if (!isRecord(sections)) return;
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

/** Relative document links and the revision or page references returned by agents. */
export function sourceReference(source: unknown) {
  const entry = isRecord(source) ? source : undefined;
  const resource = typeof source === "string" ? source : entry?.["resource"];
  if (typeof resource !== "string") return;
  const page = entry?.["page"];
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

/** A held fact (an achievement, a score, a role) with nothing behind it. */
function proof(
  note: ReviewNote,
  notes: ReadonlyArray<ReviewNote>,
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
  const broken = sources.find((source) => !source.sha && !resolve(note, source.target));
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
  // Review notes alone cannot establish that a file hash still resolves in the vault.
  if (sources.some((source) => !source.sha)) return;
  // Built-in `Fact` is the catch-all for miscellaneous notes with no `sources` field; require a backing
  // document only when the person's manifest explicitly declares `Fact`.
  if (note.data["type"] === "Fact" && !(manifest && Object.hasOwn(manifest.types, "Fact"))) return;
  const proven = notes.some((doc) => listOf(doc.data["proves"]).some((p) => resolve(doc, p)?.id === note.id));
  if (!proven)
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
    !isRecord(block) &&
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
  const at = isRecord(block) ? block["at"] : undefined;
  if (isDate(at) && now - Date.parse(at) > YEAR_MS)
    add({
      noteId: note.id,
      detector: "stale",
      evidence: `Checked ${at.slice(0, 10)}, over a year ago`,
      related: [],
    });
}

/**
 * Note vs note: notes of a type whose manifest `key` values match are one item. Differing values are a conflict
 * (fixed to the other note's value only when the person verified it there); identical ones are duplicates.
 */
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
    // The note the person verified most of is the one the others are measured against.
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
      for (const other of ranked.slice(i + 1))
        for (const field of comparable) {
          const a = note.data[field];
          const b = other.data[field];
          if (a === undefined || b === undefined || same(a, b)) continue;
          const pair: Array<[ReviewNote, ReviewNote, unknown]> = [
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
              ...(verified.get(them.id)?.has(field) && { fix: { field, value: theirs as YamlValue } }),
            });
        }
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

/** Case, accents, spacing and punctuation folded away. */
const fold = (text: string) =>
  text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");

/** Missing, extra or transposed letter. A substitution alone can name another place. */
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

/**
 * Two spellings of one name: the same once case, accents and punctuation are folded, or one word apart by a
 * single typo. Only a word of five letters or more, starting with the same letter and holding no digits, may
 * differ, so "BSc" and "MSc", or "2021" and "2022", are never one name.
 */
function oneName(a: string, b: string): boolean {
  if (a === b) return false;
  if (fold(a) === fold(b)) return fold(a).length > 0;
  const wa = a
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const wb = b
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (wa.length !== wb.length) return false;
  const differing = wa.flatMap((word, i) => (word === wb[i] ? [] : [[word, wb[i] ?? ""] as const]));
  if (differing.length !== 1) return false;
  const [[x, y] = ["", ""]] = differing;
  return x.length >= 5 && y.length >= 5 && x[0] === y[0] && !/\d/.test(x + y) && nearlySame(x, y);
}

/**
 * Names written two ways across the record's text fields (an institution, an employer, an issuer). The spelling
 * most notes use wins, then a verified one; a tie between unverified spellings flags each with no fix.
 */
function spellings(
  notes: ReadonlyArray<ReviewNote>,
  manifest: Manifest | null,
  verified: ReadonlyMap<string, ReadonlySet<string>>,
  add: Add,
) {
  const uses: Array<{ note: ReviewNote; field: string; value: string }> = [];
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
  const spellingsOf = new Map<string, typeof uses>();
  for (const use of uses) spellingsOf.set(use.value, [...(spellingsOf.get(use.value) ?? []), use]);
  const names = [...spellingsOf.keys()];
  for (const [i, a] of names.entries())
    for (const b of names.slice(i + 1)) {
      if (!oneName(a, b)) continue;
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
        if (winner !== undefined && winner !== mine[0]?.value) {
          for (const use of mine)
            add({
              noteId: use.note.id,
              detector: "spelling",
              field: use.field,
              evidence: `${labelOf(theirs[0]?.note ?? use.note)} spells it ${other}`,
              related: [...new Set(theirs.map((u) => u.note.id))],
              fix: { field: use.field, value: other },
            });
        }
        if (winner === undefined)
          for (const use of mine)
            add({
              noteId: use.note.id,
              detector: "spelling",
              field: use.field,
              evidence: `${labelOf(theirs[0]?.note ?? use.note)} spells it ${other}`,
              related: [...new Set(theirs.map((u) => u.note.id))],
            });
      }
    }
}

const BOUNDS = {
  gte: (value: number, bound: number) => value >= bound,
  lte: (value: number, bound: number) => value <= bound,
  gt: (value: number, bound: number) => value > bound,
  lt: (value: number, bound: number) => value < bound,
} satisfies Record<(typeof BOUND_KEYS)[number], unknown>;
/** A bound as the person reads it: `at least 6.5`. */
const BOUND_WORDS = { gte: "at least", lte: "at most", gt: "over", lt: "under" } satisfies Record<
  keyof typeof BOUNDS,
  string
>;

/** A requirement check's `field` meets its bounds (`gte: 6.5`): a score too low never stands in for one that counts. */
function meetsBounds(note: ReviewNote, check: Readonly<Record<string, unknown>>): boolean {
  const field = check["field"];
  if (typeof field !== "string") return true;
  const value = pathIn(note.data, field);
  return Object.entries(BOUNDS).every(([key, holds]) => {
    const bound = check[key];
    return typeof bound !== "number" || (typeof value === "number" && holds(value, bound));
  });
}

const isOpen = (note: ReviewNote) =>
  note.data["type"] === "Application" && note.data["status"] !== "decision";

/** The current notes an open application's requirement check matches, for every open application. */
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

/** One requirement of an application, judged on the current notes by `requirementsOf`. */
export interface Requirement {
  readonly need: string;
  /** met: its check passes on stored values, or the person ticked a manual one. */
  readonly status: "met" | "missing";
  /** The notes that meet it, in path order. */
  readonly by: ReadonlyArray<string>;
  /** Why it isn't met, from stored values: `IELTS Academic, March 2025: overall 7, needs at least 7.5`. */
  readonly why?: string;
}

/** A requirement check's keys besides the field filters, such as `test: ielts-academic`. */
const filtersOf = (check: Readonly<Record<string, unknown>>) =>
  Object.entries(check).filter(([key]) => !CHECK_KEYS.has(key));

/**
 * Each requirement of `application`, met or missing, decided only by its typed check over `notes` (the ones the
 * reader may see) as of `now`: never from the words of its `need`. A superseded note meets nothing; an item
 * counts only while valid on the application's `valid_on` date (today without one), so an application whose
 * `valid_on` date is missing meets nothing rather than guess one.
 */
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
      const need = isRecord(item) ? str(item["need"]) : undefined;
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
      const value = field === undefined ? undefined : pathIn(note.data, field);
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

/**
 * The record's `meets` edges (docs/internals/record-format.md, "The knowledge graph"): from each note that meets a
 * requirement of an application to the application, only while the check passes on `notes`.
 */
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
      const check = isRecord(requirement) ? requirement["check"] : undefined;
      if (!isRecord(check) || typeof check["type"] !== "string") continue;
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
      const validOn = check["valid_on"];
      const on =
        typeof validOn === "string" && isDate(application.data[validOn])
          ? application.data[validOn]
          : undefined;
      yield {
        application,
        requirement,
        matches,
        on: on ?? today(now),
        named: on !== undefined ? String(validOn) : undefined,
      };
    }
}

/**
 * Expiry, flagged on the item and on each open application that relies on it. An item a requirement relies on
 * (no match without an expiry beside it) that runs out before the date it must be valid on is `expired`, on both.
 * Otherwise an item that runs out within `REMIND_DAYS[0]` days is `expiring`, the reminder the record's alarm also
 * emails, and so is each application whose requirement it is the last to meet on today's date.
 */
function expiries(
  notes: ReadonlyArray<ReviewNote>,
  current: ReadonlyArray<ReviewNote>,
  resolve: Resolve,
  now: number,
  add: Add,
) {
  const expired = new Set<string>();
  for (const { application, matches, on, named } of requirements(notes, current, resolve, now)) {
    const expiring = matches.filter((note) => isDate(note.data["expires"]));
    if (expiring.length === 0 || expiring.length < matches.length) continue;
    const latest = expiring.toSorted((a, b) =>
      String(b.data["expires"]).localeCompare(String(a.data["expires"])),
    )[0];
    if (!latest) continue;
    const expires = String(latest.data["expires"]).slice(0, 10);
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
      // Valid on the date its check names, the application is safe; one checked on today's date isn't for long.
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

/**
 * A saved link an open application relies on, through a requirement check or the link's own `for`, that was gone
 * at its last health check, or couldn't be checked. A link nothing relies on is only the person's bookmark.
 */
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
    // A block filled for another address says nothing about this one: it is checked again on its own.
    if (!isRecord(synced) || synced["url"] !== link.data["url"]) continue;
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
]);

/** Going out of date: checked long ago, or running out soon. */
const DATED = new Set<Detector>(["stale", "expiring"]);

/** How bad a check is: a conflict, then a value that looks wrong, then staleness, then missing proof. */
const rankOf = (check: Check) =>
  check.detector === "conflict" ? 0 : WRONG.has(check.detector) ? 1 : DATED.has(check.detector) ? 2 : 3;

function markOf(
  checks: ReadonlyArray<Check>,
  verified: ReadonlyArray<string>,
  body: boolean,
  data: Readonly<Record<string, unknown>>,
): Mark {
  if (checks.some((c) => c.detector === "conflict")) return "conflict";
  if (checks.some((c) => WRONG.has(c.detector))) return "wrong";
  if (checks.some((c) => DATED.has(c.detector))) return "stale";
  if (verified.length === 0 && !body) return "unproven";
  // An outside check that couldn't run doesn't undo the person's own: they checked what the record says.
  const synced = data["synced"];
  const unreadProfile =
    data["type"] === "Profile" &&
    isRecord(synced) &&
    typeof synced["unchecked"] === "string" &&
    synced["unchecked"].trim() !== "";
  if (checks.some((c) => c.detector === "proof" || (c.detector === "unchecked" && !unreadProfile)))
    return "unproven";
  return "checked";
}

/** Every typed note as an item with its headline, mark and checks, grouped by type, and the counts per mark. */
export function overview(notes: ReadonlyArray<ReviewNote>, manifest: Manifest | null, now: number): Overview {
  // Inbox items and questions are waiting work, not items of the record.
  const typed = notes.filter(
    (note) =>
      typeof note.data["type"] === "string" &&
      note.data["type"] !== "InboxItem" &&
      note.data["type"] !== "Question",
  );
  const resolve = resolver(notes);
  const checks = detect(notes, manifest, now);
  const used = usedBy(notes, now);
  const superseded = new Set(typed.flatMap((n) => [resolve(n, n.data["supersedes"])?.id ?? []].flat()));
  const order = Object.keys(manifest?.types ?? {});
  const rank = (type: string) => (order.includes(type) ? order.indexOf(type) : order.length);
  const items = typed
    .map((note): Item => {
      // Worst first, so the line beside the headline names what the mark is for.
      const mine = checks.filter((c) => c.noteId === note.id).toSorted((a, b) => rankOf(a) - rankOf(b));
      const verified = verifiedFields(note.data);
      const body = bodyVerified(note.data);
      const [flag] = mine;
      return {
        noteId: note.id,
        path: note.path,
        type: String(note.data["type"]),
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
      (a, b) => rank(a.type) - rank(b.type) || a.type.localeCompare(b.type) || a.path.localeCompare(b.path),
    );
  // History isn't counted: it's neither checked nor waiting to be.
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
  const [source] = listOf(note.data["sources"]).filter(isRecord);
  const doc = source && resolve(note, source["resource"]);
  if (!source || !doc) return "";
  const page = source["page"];
  return `proof: ${labelOf(doc)}${typeof page === "number" ? ` p${page}` : ""}`;
}

const SEVERITY: Record<Mark, number> = { conflict: 0, wrong: 1, stale: 2, unproven: 3, checked: 4 };

/**
 * What review mode walks, worst first: flags, then what an open application relies on, then the rest. Checked
 * items and history (a superseded note) are left out.
 */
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
    isRecord(checked) && isDate(checked["at"]) && `checked ${checked["at"].slice(0, 10)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Only compare explicit project decisions or Progress, never arbitrary differences in the rest of a body. */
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
  const repo = (n: ReviewNote) => (isRecord(n.data["synced"]) ? n.data["synced"]["repo_id"] : undefined);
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

/** The evidence a fresh answer needs, without running fuzzy spelling or application checks on each read. */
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
        isRecord(n.data["extracted"]) &&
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
  // An edit deep in the history belongs on the surviving decision, not a card hidden from review.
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
