import { describe, expect, it } from "vite-plus/test";

import { recordMap } from "./map.ts";
import type { ReviewNote } from "./review.ts";

const note = (n: number, path: string, data: ReviewNote["data"]): ReviewNote => ({
  id: `01M8AAAAAAAAAAAAAAAAAAAA${String(n).padStart(2, "0")}`,
  path,
  data,
});
const linesOf = (notes: ReadonlyArray<ReviewNote>, limit?: number) =>
  recordMap(notes, null, limit)
    .text.split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => line.split(" | ", 1).join(""));

describe("recordMap", () => {
  it("says which shown values nobody checked", () => {
    const role = { type: "Role", title: "Intern", org: "Acme", start: "2025-07-01" };
    const range = { ...role, end: "2025-09-30" };
    expect(
      linesOf([
        note(1, "facts/roles/a.md", role),
        note(2, "facts/roles/b.md", { ...range, verified: { fields: ["org", "end"] } }),
        note(3, "facts/roles/c.md", { ...range, verified: { fields: ["org", "start", "end"] } }),
        note(4, "facts/skills.md", { type: "Fact", title: "Skills" }),
        note(5, "facts/checked.md", { type: "Fact", title: "Checked", verified: { body: true } }),
        note(6, "settings/agents.md", { type: "Settings", title: "Rules" }),
      ]).toSorted(),
    ).toEqual([
      "- Checked",
      "- Intern · Acme (unchecked)",
      "- Intern · Acme · 2025-07–2025-09",
      "- Intern · Acme · 2025-07–2025-09 (unchecked: start)",
      "- Rules",
      "- Skills (unchecked)",
    ]);
  });

  it("is the same whatever order the notes come in", () => {
    const notes = Array.from({ length: 60 }, (_, i) =>
      note(i, `facts/f${i}.md`, { type: i % 3 ? "Fact" : "Odd", title: `Fact ${i}`, date: "2026-01-01" }),
    );
    expect(recordMap(notes.toReversed(), null, 3_000)).toEqual(recordMap(notes, null, 3_000));
  });
});
