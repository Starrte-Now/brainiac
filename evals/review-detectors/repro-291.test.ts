// Repro for #291: the review detectors eval holds no everyday case (a project decision, a newer source, an obsolete
// preference, a superseded decision; only an IELTS supersedes an older one), and the detectors don't flag two current Project notes that disagree.
// The first two tests pass on main and show the gap; the last fails on main and passes once #291 ships.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { parseNote } from "../../packages/core/src/index.ts";
import type { ReviewNote } from "../../packages/core/src/index.ts";
import { CASES, DETECT } from "./cases.ts";

const FIXTURES = join(import.meta.dirname, "../../fixtures/nadia");
const FIXTURE: ReadonlyArray<ReviewNote> = readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".md"))
  .toSorted()
  .map((path) => {
    const { data } = parseNote(readFileSync(join(FIXTURES, path), "utf8"));
    return { id: String(data["id"]), path, data };
  });

/** The notes a case adds or changes against the fixture. */
const touched = (notes: ReadonlyArray<ReviewNote>) =>
  notes.filter((note) => {
    const before = FIXTURE.find((n) => n.path === note.path);
    return !before || JSON.stringify(before.data) !== JSON.stringify(note.data);
  });

/** A current Project note titled BusKoi whose summary records a decision. */
const project = (id: string, summary: string): ReviewNote => ({
  id,
  path: `facts/projects/${id}.md`,
  data: { id, type: "Project", title: "BusKoi", summary },
});

describe("#291 everyday contradictions", () => {
  const changed = CASES.flatMap((c) => touched(c.record(FIXTURE)));

  it("seeds errors only in education, tests, roles, documents, people and profiles (current behaviour)", () => {
    const types = [...new Set(changed.map((n) => String(n.data["type"])))].toSorted();
    expect(types).toEqual(["Document", "Education", "Person", "Profile", "Role", "TestScore"]);
    expect(types).not.toContain("Project");
  });

  it("supersedes only test scores, never a decision (current behaviour)", () => {
    const superseding = changed.filter((n) => n.data["supersedes"] !== undefined);
    expect([...new Set(superseding.map((n) => n.data["type"]))]).toEqual(["TestScore"]);
  });

  it("flags two current Project notes that record different decisions (desired, fails on main)", () => {
    const notes = [
      ...FIXTURE,
      project("buskoi", "Decision: arrival times come from the operator's GPS feed."),
      project("buskoi-notes", "Decision: arrival times come from riders' phones, not the GPS feed."),
    ];
    const flagged = DETECT(notes).filter((c) => c.noteId.startsWith("buskoi"));
    expect(flagged.map((c) => c.detector)).toContain("conflict");
  });
});
