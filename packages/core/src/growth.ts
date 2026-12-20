// Structure that grows (docs/internals/03_record-format.md): where a new kind of info goes. An existing type first,
// then a vetted one from the shared catalog, and a type of the person's own only when it earns one; each type in
// the area that holds its kind of info, with that area's privacy class. Pure, so the record and a laptop agree.
import { deepEqual } from "./patch.ts";
import { PathError, pathKey } from "./paths.ts";
import type { TypeSpec } from "./schema.ts";

/** A type as an agent or the catalog describes it: everything but the `version`, which the record keeps. */
export type TypeDraft = Omit<TypeSpec, "version">;

const relation = { kind: "relation" } as const;
const sources = { kind: "list" } as const;

/**
 * Vetted types any record can take by id (`catalog: trip@2`): fields, relations and a headline people have
 * already thought through, so two people's trips are the same shape. Change an entry only by adding one with the
 * next version: records keep the entry they took.
 */
export const CATALOG: Readonly<Record<string, TypeDraft & { readonly name: string }>> = {
  "education@1": {
    name: "Education",
    held: true,
    folder: "facts/education",
    headline: "{degree} · {institution} · {start|year}–{end|year}",
    key: ["institution", "degree"],
    fields: {
      institution: { kind: "text", required: true, example: "Northvale University" },
      degree: { kind: "text", required: true, example: "BSc Computer Science" },
      start: { kind: "date" },
      end: { kind: "date", ask: "When did your {degree} at {institution} end?" },
      current: { kind: "boolean" },
      cgpa: { kind: "number", example: 3.82 },
      scale: { kind: "number", example: 4 },
      sources,
    },
  },
  "role@1": {
    name: "Role",
    held: true,
    folder: "facts/roles",
    headline: "{title} · {org} · {start|month}–{end|month}",
    key: ["org", "title", "start"],
    fields: {
      org: { kind: "text", required: true, example: "Acme Robotics" },
      kind: { values: ["internship", "job", "research", "volunteer"] },
      start: { kind: "date", required: true },
      end: { kind: "date", ask: "When did your role at {org} end?" },
      current: { kind: "boolean" },
      sources,
    },
  },
  "test-score@1": {
    name: "TestScore",
    held: true,
    folder: "facts/tests",
    headline: "{test} · {overall|1} · {date} · expires {expires|month}",
    key: ["test", "date"],
    fields: {
      test: {
        values: ["ielts-academic", "toefl-ibt", "gre", "gmat", "duolingo", "pte-academic"],
        required: true,
      },
      overall: { kind: "number", required: true, example: 8.0 },
      sections: { kind: "mapping", example: "{listening: 8.5, reading: 8.0}" },
      date: { kind: "date", required: true },
      expires: { kind: "date" },
      supersedes: relation,
      sources,
    },
  },
  "award@1": {
    name: "Award",
    held: true,
    folder: "facts/awards",
    headline: "{title} · {issuer} · {date|year}",
    key: ["issuer", "title", "date"],
    fields: {
      issuer: { kind: "text", required: true, example: "Northvale University" },
      date: { kind: "date", required: true },
      kind: { values: ["prize", "scholarship", "grant", "honor"] },
      amount: { kind: "text", example: "EUR 2,000" },
      sources,
    },
  },
  "volunteering@1": {
    name: "Volunteering",
    held: true,
    folder: "facts/volunteering",
    headline: "{title} · {org} · {start|month}–{end|month}",
    key: ["org", "start"],
    fields: {
      org: { kind: "text", required: true, example: "City Library" },
      start: { kind: "date", required: true },
      end: { kind: "date", ask: "When did you stop volunteering at {org}?" },
      current: { kind: "boolean" },
      hours: { kind: "number", example: 120 },
      sources,
    },
  },
  "talk@1": {
    name: "Talk",
    held: true,
    folder: "facts/talks",
    headline: "{title} · {event} · {date}",
    key: ["event", "date"],
    fields: {
      event: { kind: "text", required: true, example: "ACL 2024" },
      date: { kind: "date", required: true },
      kind: { values: ["talk", "poster", "panel", "workshop"] },
      city: { kind: "text" },
      for: relation,
      sources,
    },
  },
  "patent@1": {
    name: "Patent",
    held: true,
    folder: "facts/patents",
    headline: "{title} · {office} · {status} · {filed|year}",
    key: ["office", "number"],
    fields: {
      office: { kind: "text", required: true, example: "EPO" },
      number: { kind: "text", example: "EP1234567" },
      filed: { kind: "date", required: true },
      granted: { kind: "date" },
      status: { values: ["filed", "granted", "lapsed", "withdrawn"], required: true },
      sources,
    },
  },
  "course@1": {
    name: "Course",
    held: true,
    folder: "facts/courses",
    headline: "{title} · {provider} · {end|year}",
    key: ["provider", "title"],
    fields: {
      provider: { kind: "text", required: true, example: "Coursera" },
      start: { kind: "date" },
      end: { kind: "date" },
      grade: { kind: "text" },
      certificate: { kind: "text", example: "https://coursera.org/verify/ABC123" },
      sources,
    },
  },
  "trip@2": {
    name: "Trip",
    held: true,
    folder: "history/travel",
    headline: "{country} · {city} · {start|month}–{end|month} · {purpose}",
    key: ["country", "start"],
    fields: {
      country: { kind: "text", required: true, example: "Japan" },
      city: { kind: "text" },
      purpose: { values: ["study", "work", "conference", "tourism", "family", "transit"] },
      start: { kind: "date", required: true },
      end: { kind: "date", ask: "When did your trip to {country} end?" },
      for: relation,
      proved_by: relation,
    },
  },
  "address@1": {
    name: "Address",
    held: true,
    folder: "history/addresses",
    headline: "{city} · {country} · {start|month}–{end|month}",
    key: ["line", "start"],
    fields: {
      line: { kind: "text", required: true, example: "12 Lake Road" },
      city: { kind: "text", required: true },
      country: { kind: "text", required: true },
      start: { kind: "date", required: true },
      end: { kind: "date" },
      current: { kind: "boolean" },
    },
  },
  "gap@1": {
    name: "Gap",
    held: true,
    folder: "history/gaps",
    headline: "{start|month}–{end|month} · {reason}",
    key: ["start"],
    fields: {
      start: { kind: "date", required: true },
      end: { kind: "date" },
      reason: { kind: "text", required: true, example: "Family care" },
    },
  },
  "id-document@1": {
    name: "IdDocument",
    held: true,
    folder: "identity",
    headline: "{kind} · {issuer} · expires {expires}",
    key: ["kind", "issuer", "number"],
    fields: {
      kind: { values: ["passport", "national-id"], required: true },
      issuer: { kind: "text", required: true, example: "UTO" },
      // The number itself lives in the secrets vault; the note names it.
      number: { kind: "text", example: "secret:passport.uto.3f2a9c1b07de" },
      issued: { kind: "date" },
      expires: { kind: "date", ask: "When does your {kind} from {issuer} expire?" },
    },
  },
  "license@1": {
    name: "License",
    held: true,
    folder: "identity/licenses",
    headline: "{kind} · {issuer} · expires {expires}",
    key: ["kind", "issuer"],
    fields: {
      kind: { values: ["driving", "professional"], required: true },
      issuer: { kind: "text", required: true },
      number: { kind: "text", example: "secret:license.driving" },
      issued: { kind: "date" },
      expires: { kind: "date" },
    },
  },
  "visa@1": {
    name: "Visa",
    held: true,
    folder: "identity/visas",
    headline: "{country} · {kind} · expires {expires}",
    key: ["country", "issued"],
    fields: {
      country: { kind: "text", required: true, example: "Germany" },
      kind: { kind: "text", example: "student" },
      issued: { kind: "date", required: true },
      expires: { kind: "date", required: true },
      number: { kind: "text", example: "secret:visa.de" },
    },
  },
  "vaccination@1": {
    name: "Vaccination",
    held: true,
    folder: "health/vaccinations",
    headline: "{vaccine} · dose {dose} · {date}",
    key: ["vaccine", "dose"],
    fields: {
      vaccine: { kind: "text", required: true, example: "MMR" },
      dose: { kind: "number", example: 2 },
      date: { kind: "date", required: true },
      proved_by: relation,
    },
  },
  "funds-proof@1": {
    name: "FundsProof",
    held: true,
    folder: "finance",
    headline: "{kind} · {amount} {currency} · {date}",
    key: ["kind", "date"],
    fields: {
      kind: {
        values: ["bank-statement", "sponsorship", "scholarship", "loan", "blocked-account"],
        required: true,
      },
      amount: { kind: "number", required: true, example: 11904 },
      currency: { kind: "text", required: true, example: "EUR" },
      date: { kind: "date", required: true },
      proved_by: relation,
    },
  },
  "person@1": {
    name: "Person",
    folder: "people",
    headline: "{title} · {role} · {org}",
    fields: {
      role: { values: ["referee", "advisor", "family"], required: true },
      org: { kind: "text" },
      email: { kind: "text" },
    },
  },
};

/** The folders a record grows into, each with the class its notes take (docs/internals/03_record-format.md). */
const SENSITIVE_AREAS = ["facts/tests", "history", "identity", "health", "finance", "people", "letters"];
/** Folders that hold what Kipi itself keeps there; no type of the person's own goes in them. */
const RESERVED_FOLDERS: ReadonlyArray<string> = [
  "inbox",
  "questions",
  "unorganized",
  "settings",
  "documents/files",
];

const within = (path: string, folder: string) => {
  const [p, f] = [pathKey(path), pathKey(folder)];
  return p === f || p.startsWith(`${f}/`);
};

export function trimFolder(folder: string): string {
  let end = folder.length;
  while (end > 0 && folder[end - 1] === "/") end--;
  return folder.slice(0, end);
}

/** Validates a type's folder path (stripping trailing slashes, rejecting invalid or reserved folders). */
export function folderIssue(name: string, folder: string | undefined): string | undefined {
  if (folder === undefined) return `${name} needs a folder, like facts/music.`;
  const clean = trimFolder(folder);
  if (clean === "") return `${name} needs a folder, like facts/music.`;
  try {
    if (RESERVED_FOLDERS.some((reserved) => within(clean, reserved)))
      return `${folder} holds what Kipi keeps there; put ${name} in an area like facts/ or history/.`;
  } catch (error) {
    if (error instanceof PathError) return `${name}: ${error.message}`;
    throw error;
  }
  return undefined;
}

/** The sensitive folder `path` sits in, if any (docs/internals/03_record-format.md). */
export const sensitiveArea = (path: string): string | undefined =>
  SENSITIVE_AREAS.find((area) => within(path, area));

/** The class a note placed at `path` takes: sensitive in a sensitive area, else normal. */
export const areaClass = (path: string): "normal" | "sensitive" =>
  sensitiveArea(path) !== undefined ? "sensitive" : "normal";

/** Front-matter fields that hold a grade, on any type (docs/internals/03_record-format.md, "Grades"). */
export const GRADE_FIELDS: ReadonlySet<string> = new Set([
  "cgpa",
  "gpa",
  "grade",
  "grades",
  "marks",
  "class_rank",
  "score",
]);

/** Unwraps glossary word-only terms so word mappings (`CGPA: GPA`) never count as grades. */
const gradeTarget = (data: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  if (data["type"] !== "Settings" || data["kind"] !== "glossary") return data;
  const { terms, ...rest } = data;
  // A term mapped to words is a word; one mapped to a number is a value, and a grade's under a grade's name.
  const values =
    typeof terms === "object" && terms !== null && !Array.isArray(terms)
      ? Object.fromEntries(Object.entries(terms).filter(([, value]) => !isWords(value)))
      : terms;
  return { ...rest, terms: values };
};

/**
 * The grade fields a note's front-matter holds (docs/internals/03_record-format.md, "Grades"), each by its path
 * (`grade`, `extracted.cgpa`, `claims:cgpa`), lowercased and deduplicated. Not `type: Education` itself, which is a
 * type rule, and not a glossary's `terms: {CGPA: GPA}`, which name words, not grades.
 */
export const gradeFields = (data: Readonly<Record<string, unknown>>): Array<string> => {
  const out = new Set<string>();
  collectGrades(gradeTarget(data), "", (path) => out.add(path));
  return [...out];
};

/**
 * Every grade occurrence in a note's front-matter, preserving multiplicity across array items, entries inside
 * grade containers (`grades: [3.8, 3.9]`, `marks: { math: 90, physics: 95 }`), and each filled value slot (`was`,
 * `suggested`, `answer`, `value`) separately. Used to detect newly added grades on a loosened note without
 * collapsing two items, two container entries, or a new Question answer onto an existing one.
 */
export const gradeOccurrences = (data: Readonly<Record<string, unknown>>): Array<string> => {
  const out: Array<string> = [];
  collectGrades(gradeTarget(data), "", (path, slot, leaf) => {
    if (leaf !== undefined) out.push(`leaf:${leaf}`);
    else out.push(slot ? `${path}:${slot}` : path);
  });
  return out;
};

/**
 * Whether a note holds grades, which the contract (§5) makes sensitive: every Education note, since its type is
 * where a CGPA, its scale and course marks live (in fields or in the body), and any note that sets a grade field,
 * at the top or nested (a transcript's `extracted: {cgpa: 3.82}`), or carries a grade's value under the field it
 * names: a draft's claim (`{field: extracted.cgpa, value: 3.82}`) or a question's `was`, `suggested` or `answer`.
 * Not a glossary's `terms: {CGPA: GPA}`, which name words, not grades; anything else counts, a Settings note's too.
 */
export const holdsGrades = (data: Readonly<Record<string, unknown>>): boolean =>
  data["type"] === "Education" || gradeFields(data).length > 0;

const isWords = (value: unknown): boolean =>
  typeof value === "string" || (Array.isArray(value) && value.every((word) => typeof word === "string"));
const filled = (value: unknown) =>
  value !== null &&
  value !== undefined &&
  value !== "" &&
  !(Array.isArray(value) && value.length === 0) &&
  !(typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
const isGrade = (field: unknown) => typeof field === "string" && GRADE_FIELDS.has(field.toLowerCase());
/** A field named by its path (`extracted.cgpa`, `grades[0].value`) is a grade's if any step of it is. */
const namesGrade = (field: unknown) => typeof field === "string" && field.split(/[.[\]]/).some(isGrade);
const VALUES = ["value", "was", "suggested", "answer"] as const;

const collectLeaves = (value: unknown, path: string, emit: (leafPath: string) => void): number => {
  if (!filled(value)) return 0;
  if (Array.isArray(value)) {
    let count = 0;
    for (const item of value) count += collectLeaves(item, path, emit);
    return count;
  }
  if (typeof value === "object" && value !== null) {
    let count = 0;
    for (const [k, inner] of Object.entries(value))
      count += collectLeaves(inner, `${path}.${k.toLowerCase()}`, emit);
    return count;
  }
  emit(path);
  return 1;
};

const collectGrades = (
  value: unknown,
  prefix: string,
  add: (path: string, slot?: (typeof VALUES)[number], leaf?: string) => void,
): void => {
  if (Array.isArray(value)) {
    for (const item of value) collectGrades(item, prefix, add);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  if ("field" in value && namesGrade(value.field)) {
    const field = String(value.field).toLowerCase();
    const path = prefix ? `${prefix}:${field}` : field;
    for (const key of VALUES) {
      if (key in value && filled((value as Record<string, unknown>)[key])) add(path, key);
    }
  }
  for (const [field, inner] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${field.toLowerCase()}` : field.toLowerCase();
    if (isGrade(field) && filled(inner)) {
      const leaves = collectLeaves(inner, path, (leaf) => add(path, undefined, leaf));
      if (leaves === 0) add(path);
    }
    collectGrades(inner, path, add);
  }
};

/** Fields that describe a note rather than being a type's own: they don't count toward earning a type. */
const SHARED = new Set(["title", "tags", "sources", "verified", "supersedes", "notes"]);

/**
 * Why a new type of the person's own (not from the catalog) can't be added, if it can't: its name, a catalog type
 * of that name, its folder, and the rule that a type earns its place with 3 fields of its own, or its own dates
 * and a status. Anything less stays a Fact with tags.
 */
export function newTypeIssues(name: string, draft: TypeDraft): Array<string> {
  const issues: Array<string> = [];
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name))
    issues.push(`${name}: a type's name is one word in PascalCase, like MusicGrade.`);
  const listed = Object.entries(CATALOG).find(([, entry]) => entry.name === name);
  if (listed)
    issues.push(`${name} is in the shared catalog: send catalog: "${listed[0]}" instead of its fields.`);
  const badFolder = folderIssue(name, draft.folder);
  if (badFolder) issues.push(badFolder);
  const own = Object.entries(draft.fields).filter(([field]) => !SHARED.has(field));
  const dated = own.some(([, spec]) => spec.kind === "date") && own.some(([field]) => field === "status");
  if (own.length < 3 && !dated)
    issues.push(
      `${name} has ${own.length} field${own.length === 1 ? "" : "s"} of its own: a new type needs 3, or its own dates and a status. Keep it a Fact with tags instead (create {type: "Fact", fields: {title, tags}}).`,
    );
  return issues;
}

/** A type's parts that merge on their own: each setting, and each field by name. */
function partsOf(spec: TypeDraft | undefined): Map<string, unknown> {
  const parts = new Map<string, unknown>();
  for (const [key, value] of Object.entries(spec ?? {})) {
    if (key === "version" || value === undefined) continue;
    if (key !== "fields") parts.set(key, value);
    else
      for (const [field, fieldSpec] of Object.entries(spec?.fields ?? {}))
        parts.set(`fields.${field}`, fieldSpec);
  }
  return parts;
}

/**
 * Three-way merge of one type, as the sync engine merges a note: `base` is the type the change was made from (absent
 * for a new one), `mine` the change, `theirs` the type now. A setting or field only one side changed takes that
 * side; both changing it alike is fine; both changing it differently (the same field with another kind or other
 * values, two headlines) is a conflict, never a union of the two.
 */
export function mergeType(
  base: TypeDraft | undefined,
  mine: TypeDraft,
  theirs: TypeDraft | undefined,
): { readonly merged: TypeDraft } | { readonly conflicts: ReadonlyArray<string> } {
  const [b, m, t] = [partsOf(base), partsOf(mine), partsOf(theirs)];
  const out = new Map(t);
  const conflicts: Array<string> = [];
  for (const key of new Set([...b.keys(), ...m.keys(), ...t.keys()])) {
    const [vb, vm, vt] = [b.get(key), m.get(key), t.get(key)];
    if (deepEqual(vm, vt) || deepEqual(vm, vb)) continue;
    if (!deepEqual(vt, vb)) conflicts.push(key);
    else if (vm === undefined) out.delete(key);
    else out.set(key, vm);
  }
  if (conflicts.length > 0) return { conflicts };
  const fields: TypeDraft["fields"] = {};
  const merged: Record<string, unknown> = {};
  for (const [key, value] of out) {
    if (key.startsWith("fields.")) Object.assign(fields, { [key.slice("fields.".length)]: value });
    else merged[key] = value;
  }
  // Built from parts that each came from a TypeDraft, so it is one.
  return { merged: { ...(merged as Omit<TypeDraft, "fields">), fields } };
}
