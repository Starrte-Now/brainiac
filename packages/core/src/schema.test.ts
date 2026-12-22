import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { CATALOG } from "./growth.ts";
import {
  BUILT_IN_TYPES,
  ManifestError,
  NO_MANIFEST,
  parseManifest,
  STARTER_TYPES,
  validate,
} from "./schema.ts";

const manifest = parseManifest(`
schema_version: 1
types:
  TestScore:
    version: 1
    fields:
      test: {values: [ielts-academic, toefl-ibt], required: true}
      overall: {kind: number, required: true, example: 8.0}
      date: {kind: date, required: true}
      supersedes: {kind: relation}
  Fact:
    version: 1
    fields: {}
`);

const valid = {
  id: "01M6ADBH80DEGPEVAAVR2625V1",
  type: "TestScore",
  test: "ielts-academic",
  overall: 8,
  date: "2026-11-02",
};

describe("validate", () => {
  it("accepts a note that matches its type", () => {
    expect(validate(manifest, valid)).toEqual([]);
  });

  it("names the field, the allowed values and an example", () => {
    expect(validate(manifest, { ...valid, test: "ielts" })).toEqual([
      {
        field: "test",
        message: 'test must be "ielts-academic" or "toefl-ibt" (was "ielts"). Example: test: ielts-academic',
      },
    ]);
    expect(validate(manifest, { ...valid, overall: "8.0" })).toEqual([
      { field: "overall", message: "overall must be a number (was a string). Example: overall: 8" },
    ]);
    const [date] = validate(manifest, { ...valid, date: "2026-02-30" });
    expect(date?.message).toBe(
      'date must be a date like 2026-11-02, or 2026-11 or "2026" when the rest isn\'t known (was "2026-02-30"). Example: date: 2026-11-02',
    );
  });

  it("takes a month or a year for a date, and a whole one where days are counted to it", () => {
    for (const date of ["2026-11", "2026"]) expect(validate(manifest, { ...valid, date })).toEqual([]);
    for (const date of ["2026-13", "26", "2026-1"])
      expect(validate(manifest, { ...valid, date }), date).toHaveLength(1);
    expect(validate(NO_MANIFEST, { ...valid, expires: "2028-11" })[0]?.message).toMatch(/whole date/);
  });

  it("reports missing required fields and a bad id or relation", () => {
    const { overall: _, ...withoutOverall } = valid;
    expect(validate(manifest, withoutOverall)).toEqual([
      { field: "overall", message: "overall is required. Example: overall: 8" },
    ]);
    const issues = validate(manifest, { ...valid, id: "note-1", supersedes: "/etc/passwd" });
    expect(issues.map((issue) => issue.field)).toEqual(["id", "supersedes"]);
  });

  it("treats object built-ins as unknown types instead of crashing", () => {
    for (const type of ["constructor", "toString", "__proto__"]) {
      expect(validate(manifest, { ...valid, type }).map((issue) => issue.field)).toEqual(["type"]);
    }
  });

  it("knows the built-in inbox type without the manifest declaring it", () => {
    const item = { id: valid.id, type: "InboxItem", url: "https://example.org", attached_to: "../a.md" };
    expect(validate(manifest, item)).toEqual([]);
    expect(validate(manifest, { ...item, attached_to: "/etc/passwd" }).map((i) => i.field)).toEqual([
      "attached_to",
    ]);
  });

  it("lists every type the record has when the type is unknown: its own and the ones every record has", () => {
    const [issue, ...rest] = validate(manifest, { ...valid, type: "Trip" });
    expect(rest).toEqual([]);
    expect(issue?.field).toBe("type");
    for (const name of ["TestScore", "Fact", "Role", "Education", "Paper"])
      expect(issue?.message).toContain(`"${name}"`);
    expect(issue?.message).toMatch(/\(was "Trip"\)\. Example: type: TestScore$/);
  });

  it("lets a type the record doesn't have pass on its id alone, when the caller keeps such notes", () => {
    expect(
      validate(manifest, { ...valid, type: "Decision", decided: "2026-01-04" }, { undeclared: true }),
    ).toEqual([]);
    expect(
      validate(manifest, { type: "Decision" }, { undeclared: true }).map((issue) => issue.field),
    ).toEqual(["id"]);
    expect(
      validate(manifest, { ...valid, overall: "high" }, { undeclared: true }).map((issue) => issue.field),
    ).toEqual(["overall"]);
  });
});

describe("the types every record has", () => {
  it("starts each record with the catalog's Education, Role and TestScore as they are there, at version 1", () => {
    expect(Object.keys(STARTER_TYPES)).toEqual(["Education", "Role", "TestScore"]);
    for (const [name, spec] of Object.entries(STARTER_TYPES)) {
      const { name: entryName, ...entry } = CATALOG[spec.catalog ?? ""] ?? { name: "" };
      expect(entryName).toBe(name);
      expect(spec).toEqual({ version: 1, ...entry, catalog: spec.catalog });
      expect(BUILT_IN_TYPES[name]).toBe(spec);
    }
  });

  it("checks a note against the record's own type of a name, not the one every record starts with", () => {
    const gre = { ...valid, test: "gre" };
    expect(validate(NO_MANIFEST, gre)).toEqual([]);
    expect(validate(manifest, gre).map((issue) => issue.field)).toEqual(["test"]);
  });
});

const fieldsOf = (issues: ReadonlyArray<{ readonly field: string }>) =>
  issues.map((issue) => issue.field).toSorted();

describe("validate (property)", () => {
  const anyValue = fc.oneof(
    fc.constant(undefined),
    fc.constant(null),
    fc.integer({ min: -5, max: 400 }),
    fc.constantFrom("ielts-academic", "gre", "2026-11-02", "June 2024", "Acme Robotics", "", "../a.md"),
    fc.constant(["a"]),
    fc.constant({ a: 1 }),
  );
  const note = fc.record({
    id: fc.constantFrom("01M6ADBH80DEGPEVAAVR2625V1", "not-an-id", undefined),
    type: fc.constantFrom(
      "TestScore",
      "Fact",
      "Role",
      "Education",
      "Paper",
      "Decision",
      "testscore",
      undefined,
      5,
    ),
    test: anyValue,
    overall: anyValue,
    date: anyValue,
    org: anyValue,
    start: anyValue,
    institution: anyValue,
    degree: anyValue,
  });

  it("never finds more in a note when types the record doesn't have are let through, and the same when it has the type", () => {
    fc.assert(
      fc.property(fc.constantFrom(manifest, NO_MANIFEST), note, (types, data) => {
        const strict = validate(types, data);
        const lenient = validate(types, data, { undeclared: true });
        const declared =
          typeof data.type === "string" && Object.hasOwn({ ...BUILT_IN_TYPES, ...types.types }, data.type);
        const [actual, expected] = declared
          ? [lenient, strict]
          : [
              {
                lenientFields: fieldsOf(lenient),
                strictTypeIssues: fieldsOf(strict).filter((field) => field === "type"),
                lenientOnlyId: fieldsOf(lenient).every((field) => field === "id"),
              },
              {
                lenientFields: fieldsOf(strict).filter((field) => field !== "type"),
                strictTypeIssues: ["type"],
                lenientOnlyId: true,
              },
            ];
        expect(actual).toEqual(expected);
      }),
      { numRuns: 3000 },
    );
  });
});

describe("parseManifest", () => {
  it("names the setting that is wrong", () => {
    expect(() =>
      parseManifest("schema_version: 1\ntypes: {A: {version: 1, fields: {x: {kind: str}}}}"),
    ).toThrow(ManifestError);
    expect(() =>
      parseManifest("schema_version: 1\ntypes: {A: {version: 1, fields: {x: {kind: str}}}}"),
    ).toThrow(/types\.A\.fields\.x\.kind/);
  });
});
