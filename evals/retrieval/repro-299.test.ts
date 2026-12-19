// Repro for #299: which everyday workflows the evals hold no case for today, and how the retrieval suite's answers
// spread over the record. Passes on main and shows the gap: when #299 ships, the empty workflows fill and this
// test's expectations change on purpose.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { CASES } from "./cases.ts";

const ROOT = join(import.meta.dirname, "../..");
/** Every eval's cases and records, and the browser scenarios: where a workflow's case would live. */
const SOURCES = [
  ...readdirSync(join(ROOT, "evals"), { recursive: true, encoding: "utf8" })
    .filter((f) => /(^|\/)(cases\.(ts|ndjson)|record\/.*\.md)$/.test(f))
    .map((f) => join("evals", f)),
  ...readdirSync(join(ROOT, "scripts/scenarios")).map((f) => join("scripts/scenarios", f)),
].filter((f) => !f.includes("repro-"));
const text = new Map(SOURCES.map((f) => [f, readFileSync(join(ROOT, f), "utf8")]));

/** #299's workflows, each by words its case or fixture note would have to use. */
const WORKFLOWS = {
  "project decision and correction": /Progress/,
  "household warranty": /warrant(y|ies)/i,
  "research method": /research method|methodology/i,
  "language preferences":
    /language preference|prefer(s|red)? (to (write|reply|answer)|.{0,20}(Bangla|English|Bengali))/i,
  routine: /\b(daily|weekly|morning|evening) routine\b/i,
  // "round trip" in a sign-in comment is not travel.
  travel: /\b(itinerary|ferry|flight|travel history|Trip)\b/,
  "work handoff": /hand(ing)? (it |this |work )?over|handover|colleague/i,
  "role-specific resume": /r[eé]sum[eé] for|CV for (a|the|my) .*(role|job|position)/i,
} as const;

/** A note's folder, one level deeper under facts/. */
const area = (path: string) =>
  path
    .split("/")
    .slice(0, path.startsWith("facts/") ? 2 : 1)
    .join("/");

describe("#299 everyday workflows in the evals", () => {
  it("has cases for the project workflow and one travel filing case only (current behaviour)", () => {
    const hits = Object.fromEntries(
      Object.entries(WORKFLOWS).map(([name, words]) => [
        name,
        [...text].filter(([, body]) => words.test(body)).map(([file]) => relative(".", file)),
      ]),
    );
    expect(hits).toEqual({
      "project decision and correction": [
        "evals/mcp-tool-use/cases.ts",
        "scripts/scenarios/agent-proposal.ts",
      ],
      "household warranty": [],
      "research method": [],
      "language preferences": [],
      routine: [],
      // One filing case: travel history saved as the catalog's Trip type. No case retrieves a trip or its rules.
      travel: ["evals/mcp-tool-use/cases.ndjson"],
      "work handoff": [],
      "role-specific resume": [],
    });
  });

  it("answers retrieval questions only from the student's admissions and career record (current behaviour)", () => {
    const answers = CASES.flatMap((c) => c.answers.map(area));
    const counts = Object.fromEntries(
      [...new Set(answers)].toSorted().map((a) => [a, answers.filter((x) => x === a).length]),
    );
    expect(CASES.length).toBe(66);
    expect(counts).toEqual({
      applications: 10,
      documents: 2,
      "facts/awards": 9,
      "facts/courses": 1,
      "facts/education": 7,
      "facts/papers": 7,
      "facts/projects": 2,
      "facts/roles": 17,
      "facts/skills.md": 3,
      "facts/talks": 1,
      "facts/tests": 5,
      "facts/visa-plan.md": 2,
      "file:cv-2024.pdf": 4,
      finance: 1,
      identity: 2,
      letters: 1,
      links: 2,
      people: 7,
      profiles: 3,
    });
  });
});
