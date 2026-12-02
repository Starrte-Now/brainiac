import { describe, expect, it } from "vite-plus/test";

import { ManifestError, parseManifest, validate } from "./schema.ts";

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
      'date must be a date like 2026-11-02 (was "2026-02-30"). Example: date: 2026-11-02',
    );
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
    // Naming only the manifest's would send a Role to a record whose one declared type is a Visa.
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
    // A type it does have is checked all the same.
    expect(
      validate(manifest, { ...valid, overall: "high" }, { undeclared: true }).map((issue) => issue.field),
    ).toEqual(["overall"]);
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
