import { createHash } from "node:crypto";

import { describe, expect, it } from "vite-plus/test";

import {
  areaClass,
  CATALOG,
  gradeFields,
  holdsGrades,
  mergeType,
  newTypeIssues,
  sensitiveArea,
} from "./growth.ts";
import type { TypeDraft } from "./growth.ts";
import { parseManifest, setType } from "./schema.ts";

const base: TypeDraft = { folder: "history/travel", fields: { country: { kind: "text" } } };

describe("mergeType", () => {
  it("takes what only one side changed, from both sides", () => {
    const mine = { ...base, fields: { ...base.fields, visa: { kind: "text" as const } } };
    const theirs = {
      ...base,
      headline: "{country}",
      fields: { ...base.fields, city: { kind: "text" as const } },
    };
    expect(mergeType(base, mine, theirs)).toEqual({
      merged: {
        folder: "history/travel",
        headline: "{country}",
        fields: { country: { kind: "text" }, city: { kind: "text" }, visa: { kind: "text" } },
      },
    });
  });

  it("keeps field order and removes a field even when its name exists on Object", () => {
    const original = { fields: { country: {}, constructor: {} } };
    const mine = { fields: { country: {}, visa: {} } };
    const theirs = { fields: { city: {}, ...original.fields } };
    const result = mergeType(original, mine, theirs);
    expect("merged" in result && Object.keys(result.merged.fields)).toEqual(["city", "country", "visa"]);
  });

  it("refuses the same field changed two ways, and never unions a field's values", () => {
    const values = (v: Array<string>) => ({ ...base, fields: { ...base.fields, purpose: { values: v } } });
    expect(mergeType(base, values(["study", "work"]), values(["study", "family"]))).toEqual({
      conflicts: ["fields.purpose"],
    });
    expect(mergeType(undefined, values(["study"]), values(["study"]))).toEqual({ merged: values(["study"]) });
  });
});

describe("newTypeIssues", () => {
  it("lets a type in with 3 fields of its own, or its own dates and a status", () => {
    expect(
      newTypeIssues("MusicGrade", {
        folder: "facts/music",
        fields: {
          board: { kind: "text" },
          grade: { kind: "number" },
          date: { kind: "date" },
          tags: { kind: "list" },
        },
      }),
    ).toEqual([]);
    expect(
      newTypeIssues("Residency", {
        folder: "history/residencies",
        fields: { start: { kind: "date" }, status: {} },
      }),
    ).toEqual([]);
    expect(
      newTypeIssues("MusicGrade", { folder: "facts/music", fields: { title: {}, tags: {}, grade: {} } })[0],
    ).toMatch(/1 field of its own.*Fact with tags/);
  });
});

describe("areaClass", () => {
  it("is the area's class, compared as the record compares paths", () => {
    expect(areaClass("History/Travel/jp.md")).toBe("sensitive");
    expect(areaClass("facts/tests/ielts.md")).toBe("sensitive");
    expect(areaClass("facts/roles/acme.md")).toBe("normal");
    expect(areaClass("historyx/a.md")).toBe("normal");
    expect(sensitiveArea("History/Travel/jp.md")).toBe("history");
    expect(sensitiveArea("facts/tests/ielts.md")).toBe("facts/tests");
    expect(sensitiveArea("facts/roles/acme.md")).toBeUndefined();
  });
});

describe("holdsGrades", () => {
  it("is every Education note, and any note with a grade field, nested or not", () => {
    expect(holdsGrades({ type: "Education", institution: "Northvale University" })).toBe(true);
    expect(gradeFields({ type: "Education", institution: "Northvale University" })).toEqual([]);
    expect(holdsGrades({ type: "Course", grade: "A" })).toBe(true);
    expect(gradeFields({ type: "Course", grade: "A" })).toEqual(["grade"]);
    expect(holdsGrades({ type: "MusicGrade", CGPA: 3.8 })).toBe(true);
    expect(gradeFields({ type: "MusicGrade", CGPA: 3.8 })).toEqual(["cgpa"]);
    expect(holdsGrades({ type: "Document", extracted: { cgpa: 3.82, scale: 4 } })).toBe(true);
    expect(gradeFields({ type: "Document", extracted: { cgpa: 3.82, scale: 4 } })).toEqual([
      "extracted.cgpa",
    ]);
    expect(holdsGrades({ type: "Fact", items: [{ class_rank: "3/120" }] })).toBe(true);
    expect(gradeFields({ type: "Fact", items: [{ class_rank: "3/120" }] })).toEqual(["items.class_rank"]);
    expect(holdsGrades({ type: "Course", grade: null, title: "ML" })).toBe(false);
    expect(holdsGrades({ type: "Fact", grades: [], marks: {} })).toBe(false);
    expect(holdsGrades({ type: "Draft", claims: [{ note: "x", field: "cgpa", value: 3.82 }] })).toBe(true);
    expect(gradeFields({ type: "Draft", claims: [{ note: "x", field: "cgpa", value: 3.82 }] })).toEqual([
      "claims:cgpa",
    ]);
    expect(holdsGrades({ type: "Role", sources: [{ id: "t", fields: ["cgpa"] }] })).toBe(false);
    expect(holdsGrades({ type: "Settings", kind: "glossary", terms: { CGPA: "GPA" } })).toBe(false);
    expect(holdsGrades({ type: "Settings", kind: "outputs", cgpa: 3.82 })).toBe(true);
    expect(holdsGrades({ type: "Settings", kind: "outputs", terms: { cgpa: 3.82 } })).toBe(true);
    expect(holdsGrades({ type: "Settings", kind: "glossary", terms: { CGPA: 3.82 } })).toBe(true);
    expect(holdsGrades({ type: "Settings", kind: "glossary", terms: [{ cgpa: 3.82 }] })).toBe(true);
    expect(holdsGrades({ type: "Draft", claims: [{ note: "x", field: "org", value: "Acme" }] })).toBe(false);
    expect(
      holdsGrades({ type: "Draft", claims: [{ note: "t", field: "extracted.cgpa", value: 3.82 }] }),
    ).toBe(true);
    expect(gradeFields({ type: "Question", about: "b.md", field: "cgpa", was: 3.8, status: "open" })).toEqual(
      ["cgpa"],
    );
    expect(holdsGrades({ type: "Question", about: "b.md", field: "cgpa", status: "open" })).toBe(false);
  });
});

describe("CATALOG", () => {
  it("holds types a manifest can hold, each named as its id says", () => {
    for (const [id, { name, ...draft }] of Object.entries(CATALOG)) {
      const yaml = setType("", name, { ...draft, version: 1, catalog: id });
      expect(parseManifest(yaml).types[name]?.catalog).toBe(id);
      expect(newTypeIssues(name, draft).every((issue) => issue.includes("catalog"))).toBe(true);
    }
  });
});

describe("setType", () => {
  it("rewrites only the type it sets, keeping the person's comments", () => {
    const yaml = "# my types\nschema_version: 1\ntypes:\n  Role: # jobs\n    version: 1\n    fields: {}\n";
    const next = setType(yaml, "Trip", { version: 1, fields: { country: { kind: "text" } } });
    expect(next).toContain("# my types");
    expect(next).toContain("# jobs");
    expect(Object.keys(parseManifest(next).types)).toEqual(["Role", "Trip"]);
    expect(parseManifest(setType(next, "Trip", undefined)).types).toEqual(parseManifest(yaml).types);
  });
});

// Records keep the catalog entry they took, so a shipped entry never changes: a change ships as `name@<next>`.
// Each entry is pinned by the start of its JSON's SHA-256; a new entry adds its line.
const SHIPPED: Record<string, string> = {
  "education@1": "b76a81997cbd2038",
  "role@1": "0ada34a3f366dc5e",
  "test-score@1": "ff2985b1e9bfc111",
  "award@1": "80cb0f8539669cd3",
  "volunteering@1": "86f0eca8f9ad103d",
  "talk@1": "758df2705086fea8",
  "patent@1": "54a6803943ad24c8",
  "course@1": "92feef2519d842cf",
  "trip@2": "4684ec25084712ea",
  "address@1": "88dafcdebb6f2f56",
  "gap@1": "d59c74f9a1f80be3",
  "id-document@1": "281d9a0454f22885",
  "license@1": "fffdf9bc7969480c",
  "visa@1": "31c2db2b83a2a1f0",
  "vaccination@1": "77559be0e1e7716e",
  "funds-proof@1": "406d7e1c74d7cf9f",
  "person@1": "21a81f1380d8a3ca",
};

const hash = (id: string) =>
  createHash("sha256").update(JSON.stringify(CATALOG[id])).digest("hex").slice(0, 16);

describe("shipped catalog entries", () => {
  it("never change", () => {
    const changed = Object.entries(SHIPPED)
      .filter(([id, pinned]) => id in CATALOG && hash(id) !== pinned)
      .map(([id]) => `${id}: records keep the entry they took; add ${id.split("@")[0]}@<next> instead`);
    expect(changed).toEqual([]);
  });

  it("are all pinned", () => {
    const unpinned = Object.keys(CATALOG)
      .filter((id) => !(id in SHIPPED))
      .map((id) => `"${id}": "${hash(id)}",`);
    expect(unpinned, "add these lines to SHIPPED").toEqual([]);
  });
});
