import { isFields, isYamlList } from "./note.ts";
import type { Fields } from "./note.ts";
import { deepEqual } from "./patch.ts";
import type { YamlValue } from "./patch.ts";
import { PathError, pathKey } from "./paths.ts";
import type { TypeSpec } from "./schema.ts";

export type TypeDraft = Omit<TypeSpec, "version">;

const relation = { kind: "relation" } as const;
const sources = { kind: "list" } as const;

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

/** `apps/cli/src/hook.ts` keeps agents off these on disk, and its test fails when one is missing there. */
export const SENSITIVE_AREAS = [
  "facts/tests",
  "history",
  "identity",
  "health",
  "finance",
  "people",
  "letters",
  "diary",
];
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

export const sensitiveArea = (path: string): string | undefined =>
  SENSITIVE_AREAS.find((area) => within(path, area));

export const areaClass = (path: string): "normal" | "sensitive" =>
  sensitiveArea(path) !== undefined ? "sensitive" : "normal";

export const GRADE_FIELDS: ReadonlySet<string> = new Set([
  "cgpa",
  "gpa",
  "grade",
  "grades",
  "marks",
  "class_rank",
  "score",
]);

const gradeTarget = (data: Partial<Fields>): Partial<Fields> => {
  if (data["type"] !== "Settings" || data["kind"] !== "glossary") return data;
  const { terms, ...rest } = data;
  const values = isFields(terms)
    ? Object.fromEntries(Object.entries(terms).filter(([, value]) => !isWords(value)))
    : terms;
  return { ...rest, terms: values };
};

export const gradeFields = (data: Partial<Fields>): Array<string> => {
  const out = new Set<string>();
  collectGrades(gradeTarget(data), "", (path) => out.add(path));
  return [...out];
};

export const gradeOccurrences = (data: Partial<Fields>): Array<string> => {
  const out: Array<string> = [];
  collectGrades(gradeTarget(data), "", (path, slot, leaf) => {
    if (leaf !== undefined) out.push(`leaf:${leaf}`);
    else out.push(slot ? `${path}:${slot}` : path);
  });
  return out;
};

const GRADE_TYPES: ReadonlySet<string> = new Set(["Education", "TestScore"]);

/** The note's type when that type alone makes it sensitive, whatever its fields. */
export const gradeType = (data: Partial<Fields>): string | undefined => {
  const named = data["type"];
  return typeof named === "string" && GRADE_TYPES.has(named) ? named : undefined;
};

export const holdsGrades = (data: Partial<Fields>): boolean =>
  gradeType(data) !== undefined || gradeFields(data).length > 0;

/** Whether a new note at `path` is created sensitive, whatever class its writer asked for. */
export const startsSensitive = (data: Partial<Fields>, path: string): boolean =>
  sensitiveArea(path) !== undefined || data["type"] === "Diary" || holdsGrades(data);

const isWords = (value: unknown): boolean =>
  typeof value === "string" || (Array.isArray(value) && value.every((word) => typeof word === "string"));
const filled = (value: unknown) =>
  value !== null &&
  value !== undefined &&
  value !== "" &&
  !(Array.isArray(value) && value.length === 0) &&
  !(typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
const isGrade = (field: unknown) => typeof field === "string" && GRADE_FIELDS.has(field.toLowerCase());
const namesGrade = (field: unknown): field is string =>
  typeof field === "string" && field.split(/[.[\]]/).some(isGrade);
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
  value: YamlValue | Partial<Fields> | undefined,
  prefix: string,
  add: (path: string, slot?: (typeof VALUES)[number], leaf?: string) => void,
): void => {
  if (isYamlList(value)) {
    for (const item of value) collectGrades(item, prefix, add);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const named = value["field"];
  if (namesGrade(named)) {
    const field = named.toLowerCase();
    const path = prefix ? `${prefix}:${field}` : field;
    for (const key of VALUES) {
      if (Object.hasOwn(value, key) && filled(value[key])) add(path, key);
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

const SHARED = new Set(["title", "tags", "sources", "verified", "supersedes", "notes"]);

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

export function mergeType(
  base: TypeDraft | undefined,
  mine: TypeDraft,
  theirs: TypeDraft | undefined,
): { readonly merged: TypeDraft } | { readonly conflicts: ReadonlyArray<string> } {
  const conflicts: Array<string> = [];
  const pick = <T>(key: string, b: T, m: T, t: T): T => {
    if (deepEqual(m, t) || deepEqual(m, b)) return t;
    if (deepEqual(t, b)) return m;
    conflicts.push(key);
    return t;
  };

  const catalog = pick("catalog", base?.catalog, mine.catalog, theirs?.catalog);
  const folder = pick("folder", base?.folder, mine.folder, theirs?.folder);
  const held = pick("held", base?.held, mine.held, theirs?.held);
  const owner = pick("owner", base?.owner, mine.owner, theirs?.owner);
  const headline = pick("headline", base?.headline, mine.headline, theirs?.headline);
  const key = pick("key", base?.key, mine.key, theirs?.key);

  const original = new Map(Object.entries(base?.fields ?? {}));
  const proposed = new Map(Object.entries(mine.fields));
  const fields = new Map(Object.entries(theirs?.fields ?? {}));
  for (const name of new Set([...original.keys(), ...proposed.keys()])) {
    const value = pick(`fields.${name}`, original.get(name), proposed.get(name), fields.get(name));
    if (value === undefined) fields.delete(name);
    else fields.set(name, value);
  }

  if (conflicts.length > 0) return { conflicts };
  const merged: TypeDraft = { fields: Object.fromEntries(fields) };
  if (catalog !== undefined) merged.catalog = catalog;
  if (folder !== undefined) merged.folder = folder;
  if (held !== undefined) merged.held = held;
  if (owner !== undefined) merged.owner = owner;
  if (headline !== undefined) merged.headline = headline;
  if (key !== undefined) merged.key = key;
  return { merged };
}
