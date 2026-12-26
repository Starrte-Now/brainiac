import { type } from "arktype";
import type { Type } from "arktype";
import { parse, parseDocument } from "yaml";

import { CATALOG } from "./growth.ts";
import { isUlid } from "./ids.ts";
import { str } from "./note.ts";
import type { Fields } from "./note.ts";
import { isRelationPath } from "./paths.ts";

export const FieldSpec = type({
  "kind?": "'text' | 'number' | 'boolean' | 'date' | 'relation' | 'list' | 'mapping' | 'requirements'",
  "values?": "string[] > 0",
  "required?": "boolean",
  "example?": "string | number | boolean",
  "ask?": "string",
});
type FieldSpec = typeof FieldSpec.infer;

const ID: FieldSpec = { kind: "text", required: true, example: "01JD7QA1ZK8M3V5X6Y7Z8A9BCD" };

const ManifestSpec = type({
  schema_version: "number.integer >= 1",
  types: {
    "[string]": {
      version: "number.integer >= 1",
      "catalog?": "string",
      "folder?": "string",
      "held?": "boolean",
      // In a company's record: a member's change to one waits for an owner, whatever the member's level.
      "owner?": "boolean",
      "headline?": "string",
      "key?": "string[]",
      fields: { "[string]": FieldSpec },
    },
  },
});
export type Manifest = typeof ManifestSpec.infer;
export type TypeSpec = Manifest["types"][string];

export class ManifestError extends Error {
  override readonly name = "ManifestError";
}

export function parseManifest(yaml: string): Manifest {
  const manifest = ManifestSpec(parse(yaml));
  if (manifest instanceof type.errors) throw new ManifestError(`okf-base.yaml: ${manifest.summary}`);
  return manifest;
}

export function setType(yaml: string, name: string, spec: TypeSpec | undefined): string {
  const doc = parseDocument(yaml === "" ? "schema_version: 1\ntypes: {}\n" : yaml);
  if (spec === undefined) doc.deleteIn(["types", name]);
  else doc.setIn(["types", name], doc.createNode(spec));
  return doc.toString();
}

export const BOUNDS = ["gte", "lte", "gt", "lt"] as const;

const RequirementCheck = type({
  type: "string > 0",
  "field?": "string > 0",
  "gte?": "number",
  "lte?": "number",
  "gt?": "number",
  "lt?": "number",
  "valid_on?": "string > 0",
  "count_gte?": "number.integer >= 1",
  "for?": "'this'",
  "[string]": "string | number | boolean",
}).narrow(
  (spec, ctx) =>
    spec.field !== undefined ||
    !BOUNDS.some((bound) => spec[bound] !== undefined) ||
    ctx.reject({ expected: "a check naming the field its bound compares, like field: overall" }),
);

const Requirement = type({
  need: "string > 0",
  check: RequirementCheck.or("'manual'").describe(
    "a typed check like {type: TestScore, field: overall, gte: 6.5}, or manual",
  ),
  "done?": "boolean",
}).narrow(
  (requirement, ctx) =>
    requirement.done === undefined ||
    requirement.check === "manual" ||
    ctx.reject({
      expected: "done only with check: manual, since a typed check passes on the record's notes",
    }),
);

export function parseRequirement(item: unknown): typeof Requirement.infer | { readonly invalid: string } {
  const requirement = Requirement(item);
  return requirement instanceof type.errors ? { invalid: requirement.summary } : requirement;
}

/** Whether a date, a month or a year is one the calendar has. */
export const isDay = (text: string) =>
  /^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(text) &&
  !Number.isNaN(Date.parse(text)) &&
  new Date(text).toISOString().startsWith(text);

/** Reminders and deadlines count days to these, so a month alone would be a date nobody is warned about. */
const NEEDS_DAY: ReadonlySet<string> = new Set(["expires", "deadline"]);
const WHOLE_DATE = type(/^\d{4}-\d{2}-\d{2}$/)
  .narrow(isDay)
  .describe("a whole date like 2026-11-02 (the last day, when only the month is known)");

const KINDS = {
  text: type("string"),
  number: type("number"),
  boolean: type("boolean"),
  date: type("string")
    .narrow(isDay)
    .describe('a date like 2026-11-02, or 2026-11 or "2026" when the rest isn\'t known'),
  relation: type("string")
    .narrow(isRelationPath)
    .describe("a relative path to a note, like ../people/dr-okafor.md"),
  list: type("unknown[]").describe("a list"),
  mapping: type("Record<string, unknown>").describe("a mapping of fields"),
  requirements: Requirement.array(),
} satisfies Record<NonNullable<FieldSpec["kind"]>, Type>;

const EXAMPLES = {
  text: "Some text",
  number: 8,
  boolean: true,
  date: "2026-11-02",
  relation: "../people/dr-okafor.md",
  list: "[a, b]",
  mapping: "{key: value}",
  requirements:
    "[{need: IELTS 6.5 or higher, check: {type: TestScore, test: ielts-academic, field: overall, gte: 6.5, valid_on: deadline}}]",
} satisfies Record<NonNullable<FieldSpec["kind"]>, string | number | boolean>;

function fromCatalog(id: string): TypeSpec {
  const entry = CATALOG[id];
  if (!entry) throw new Error(`The catalog has no ${id}.`);
  const { name: _name, ...spec } = entry;
  return { version: 1, ...spec, catalog: id };
}

export const STARTER_TYPES: Manifest["types"] = {
  Education: fromCatalog("education@1"),
  Role: fromCatalog("role@1"),
  TestScore: fromCatalog("test-score@1"),
};

/** What can type into a form for the person. A list, so a note can't put words of its own in a form's rules. */
export const FILL_WITH = [
  "OpenCode Browse",
  "Claude in Chrome",
  "my browser's own agent",
  "I copy it",
] as const;

export const BUILT_IN_TYPES: Manifest["types"] = {
  ...STARTER_TYPES,
  Fact: {
    version: 1,
    held: true,
    folder: "facts",
    fields: {
      tags: { kind: "list", example: "[music, grade-exam]" },
      date: { kind: "date" },
    },
  },
  Me: { version: 1, fields: {} },
  Settings: {
    version: 1,
    folder: "settings",
    key: ["kind"],
    fields: {
      kind: {
        values: ["agents", "glossary", "views", "review", "outputs", "diary", "forms"],
        required: true,
      },
      terms: { kind: "mapping", example: "{CGPA: GPA, NTU: Northvale Technical University}" },
      never: {
        kind: "list",
        example: "[CEH, {say: Certified Ethical Hacker, unless: Team Matrix, because: it is a course}]",
      },
      fill_with: { values: [...FILL_WITH] },
    },
  },
  Document: {
    version: 1,
    folder: "documents",
    headline: "{title} · {kind} · issued {issued}",
    fields: {
      kind: { kind: "text", example: "transcript" },
      issuer: { kind: "text" },
      issued: { kind: "date" },
      expires: { kind: "date" },
      file: { kind: "text", example: "files/transcript-bsc.pdf" },
      proves: { kind: "list" },
      extracted: { kind: "mapping", example: "{cgpa: 3.82, scale: 4}" },
    },
  },
  Diary: {
    version: 1,
    folder: "diary",
    headline: "{title}",
    fields: {
      date: { kind: "date", required: true },
      took: {
        kind: "list",
        example: '[{line: "GRE for 16 January", note: ../facts/tests/gre-2027-01.md, said: "test date"}]',
      },
    },
  },
  InboxItem: {
    version: 1,
    folder: "inbox",
    fields: {
      url: { kind: "text", example: "https://example.org/award" },
      attached_to: { kind: "relation" },
    },
  },
  Question: {
    version: 1,
    folder: "questions",
    fields: {
      about: { kind: "relation" },
      field: { kind: "text" },
      why: { kind: "text" },
      status: { values: ["open", "answered", "not-applicable"], required: true },
      from: { values: ["filer"] },
    },
  },
  Project: {
    version: 1,
    held: true,
    folder: "facts/projects",
    fields: {
      role: { kind: "text", example: "Lead developer (team of 3)" },
      summary: { kind: "text" },
      sources: { kind: "list" },
      synced: { kind: "mapping", example: "{repo_id: R_kgDOJx, stars: 214}" },
    },
  },
  /** What someone worked on, month by month, kept by the work diary (packages/base/src/diary.ts). */
  WorkLog: {
    version: 1,
    folder: "facts/projects/log",
    headline: "{title} · {first} to {last}",
    fields: {
      repo: { kind: "text", example: "github.com/nadiakarim/buskoi" },
      project: { kind: "text" },
      first: { kind: "date", example: "2025-03" },
      last: { kind: "date", example: "2026-12" },
      stack: { kind: "list", example: "[TypeScript, react]" },
      links: { kind: "list", example: "[https://buskoi.example]" },
    },
  },
  ProjectClaim: {
    version: 1,
    held: true,
    folder: "facts/projects/claims",
    headline: "{attribution} · {claim} · {value} {unit} · {period}",
    fields: {
      project: ID,
      attribution: { values: ["personal", "team", "unknown"], required: true },
      claim: { kind: "text", required: true, example: "Built the map view" },
      value: { kind: "number" },
      unit: { kind: "text", example: "reports per week" },
      denominator: { kind: "text", example: "all trips in the sample" },
      period: { kind: "text", example: "March 2026" },
      source: { ...ID, required: false },
    },
  },
  Paper: {
    version: 1,
    held: true,
    folder: "facts/papers",
    headline: "{title} · {synced.venue} · {synced.published|year} · author {position}",
    key: ["doi"],
    fields: {
      doi: { kind: "text", example: "10.5555/12345678" },
      position: { kind: "number", example: 1, ask: "Which author are you on {title}? 1 is the first." },
      sources: { kind: "list" },
      synced: { kind: "mapping", example: "{doi: 10.5555/12345678, position: 2}" },
    },
  },
  Profile: {
    version: 1,
    folder: "profiles",
    fields: {
      site: { values: ["linkedin", "x", "scholar", "github", "orcid", "page", "other"], required: true },
      url: { kind: "text", required: true, example: "https://www.linkedin.com/in/nadia-karim" },
      name: { kind: "text" },
      headline: { kind: "text" },
      about: { kind: "text" },
      location: { kind: "text" },
      synced: { kind: "mapping", example: "{url: https://x.com/nadia, owned: true}" },
    },
  },
  Application: {
    version: 1,
    folder: "applications",
    headline: "{title} · {status} · deadline {deadline}",
    fields: {
      kind: { values: ["university", "scholarship", "job"], required: true },
      deadline: { kind: "date", required: true },
      portal: { kind: "text", example: "https://campus.tum.de" },
      portal_login: { kind: "text", example: "secret:portal.tum" },
      status: { values: ["researching", "preparing", "submitted", "interview", "decision"], required: true },
      requirements: { kind: "requirements" },
      packet: { kind: "list", example: "[{item: cv-v2.md, name: Karim_Nadia_CV.pdf}]" },
    },
  },
  Draft: {
    version: 1,
    folder: "applications",
    headline: "{title} · {kind}",
    fields: {
      kind: { values: ["cv", "resume", "sop", "cover-letter", "essay"], required: true },
      for: { kind: "relation", example: "application.md" },
      claims: {
        kind: "list",
        example: "[{note: ../../facts/education/bsc-northvale.md, field: cgpa, value: 3.82}]",
      },
    },
  },
  Person: {
    version: 1,
    folder: "people",
    headline: "{title} · {role} · {org}",
    fields: {
      role: { values: ["referee", "advisor", "family"], required: true },
      org: { kind: "text", example: "Northvale University, School of Computing" },
    },
  },
  Letter: {
    version: 1,
    folder: "letters",
    headline: "{title} · {status}",
    fields: {
      referee: { kind: "relation", required: true, example: "../people/dr-okafor.md" },
      for: {
        kind: "relation",
        required: true,
        example: "../applications/tum-msc-informatics-2027/application.md",
      },
      status: { values: ["to-ask", "requested", "sent", "received"], required: true },
    },
  },
  Link: {
    version: 1,
    folder: "links",
    headline: "{title}",
    fields: {
      url: { kind: "text", required: true, example: "https://www.daad.de/en/scholarships" },
      title: { kind: "text" },
      for: { kind: "relation", example: "../applications/tum-msc-informatics-2027/application.md" },
      synced: { kind: "mapping", example: "{url: https://www.daad.de/en/scholarships, status: live}" },
    },
  },
};

const ULID = type("string").narrow(isUlid).describe("a ULID (26 characters, 0-9 and A-Z without I, L, O, U)");

export interface Issue {
  readonly field: string;
  readonly message: string;
}

export const NO_MANIFEST: Manifest = { schema_version: 1, types: {} };

export function validate(
  manifest: Manifest,
  data: Partial<Fields>,
  { undeclared = false }: { readonly undeclared?: boolean } = {},
): Array<Issue> {
  const issues = [check("id", ID, data["id"], ULID)];
  const noteType = data["type"];
  const types = { ...BUILT_IN_TYPES, ...manifest.types };
  const typeNames = [...new Set([...Object.keys(manifest.types), ...Object.keys(BUILT_IN_TYPES)])];
  const spec = typeof noteType === "string" && Object.hasOwn(types, noteType) ? types[noteType] : undefined;
  if (!spec && undeclared) return issues.filter((issue) => issue !== undefined);
  if (!spec) {
    const choice: FieldSpec = {
      values: typeNames.length > 0 ? typeNames : ["(none declared)"],
      required: true,
    };
    issues.push(check("type", choice, noteType));
    return issues.filter((issue) => issue !== undefined);
  }
  for (const [field, fieldSpec] of Object.entries(spec.fields)) {
    const reference = spec === BUILT_IN_TYPES["ProjectClaim"] && (field === "project" || field === "source");
    const kind = reference
      ? ULID
      : fieldSpec.kind === "date" && NEEDS_DAY.has(field)
        ? WHOLE_DATE
        : undefined;
    issues.push(check(field, fieldSpec, data[field], kind));
  }
  if (spec === BUILT_IN_TYPES["ProjectClaim"]) {
    const unit = (str(data["unit"]) ?? "").trim();
    if (typeof data["value"] === "number" && !unit)
      issues.push({ field: "unit", message: "Give the unit for this result." });
    if (/percent|%/i.test(unit) && !(str(data["denominator"]) ?? "").trim())
      issues.push({ field: "denominator", message: "What is this percentage of?" });
  }
  return issues.filter((issue) => issue !== undefined);
}

function check(field: string, spec: FieldSpec, value: unknown, kind = kindOf(spec)): Issue | undefined {
  const example = spec.example ?? spec.values?.[0] ?? EXAMPLES[spec.kind ?? "text"];
  const hint = `Example: ${field}: ${String(example)}`;
  if (value === undefined || value === null) {
    return spec.required ? { field, message: `${field} is required. ${hint}` } : undefined;
  }
  const result = kind(value);
  return result instanceof type.errors
    ? { field, message: `${field} ${result.summary}. ${hint}` }
    : undefined;
}

function kindOf(spec: FieldSpec): Type {
  return spec.values ? type.enumerated(...spec.values) : KINDS[spec.kind ?? "text"];
}
