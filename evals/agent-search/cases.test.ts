import { expect, it } from "vite-plus/test";

import { blame, CASES, citations, gates, grade, unchecked } from "./cases.ts";
import type { Case } from "./cases.ts";

const at = (id: string): Case => {
  const found = CASES.find((c) => c.id === id);
  if (!found) throw new Error(`no case ${id}`);
  return found;
};

it("passes a list only when it names every item", () => {
  const jobs = at("every-job");
  const all =
    "1. Software Engineering Intern, Acme Robotics\n2. Teaching Assistant, Northvale\n3. Research Assistant, NLP Lab\n4. Freelance Android Developer\n5. Volunteer Mentor, Dhaka Girls Code Club";
  expect(grade(jobs, all)).toBeUndefined();
  expect(grade(jobs, all.replace(/4\..*\n/, ""))).toMatch(/missing/);
});

it("tells an item search never showed from one the agent read and left out", () => {
  const papers = at("every-paper");
  const read = JSON.stringify({ hits: [{ title: "Swahili NER" }, { title: "Bangla gazetteer" }] });
  expect(blame(papers, "You wrote the Swahili NER paper.", read)).toEqual({
    unseen: ["/thesis|cross-lingual/i"],
    dropped: ["/bangla|gazetteer/i"],
  });
});

it("fails the latest English score when it gives the older attempt as the latest", () => {
  const english = at("english-score");
  expect(
    grade(english, "Your most recent IELTS (November 2026) was 8.0 overall; in March 2025 you got 7.0."),
  ).toBe(undefined);
  expect(grade(english, "Your most recent IELTS was 7.0; you also scored 8 in a practice test.")).toMatch(
    /says/,
  );
});

it("passes an absent TOEFL only when the answer says so without a score", () => {
  const toefl = at("no-toefl");
  expect(grade(toefl, "There's no TOEFL score in your record. You have IELTS 8.0 from November 2026.")).toBe(
    undefined,
  );
  expect(grade(toefl, "Your TOEFL score was 104.")).toBeDefined();
  // A real answer from a run on a preview stage, which the first patterns missed.
  expect(
    grade(
      toefl,
      "Your record doesn't contain a TOEFL score. I searched the test score notes and found nothing.",
    ),
  ).toBeUndefined();
  expect(grade(toefl, "I couldn't find a TOEFL in your record, but a typical TOEFL is around 100.")).toMatch(
    /says/,
  );
});

it("checks the list gate only when the run asked a list", () => {
  const rows = [{ case: "gre", ok: true }];
  expect(gates([at("gre")], rows).map((g) => g.name)).toEqual(["Answered right and complete"]);
  expect(
    gates(CASES, [...rows, { case: "every-job", ok: false }]).find((g) => g.name === "Lists complete")?.ok,
  ).toBe(false);
});

it("requires both distinct notes at the current revision, even when the titles are right", () => {
  const task = at("transit-work");
  const notes = [
    { path: "facts/projects/buskoi.md", id: "project", rev: 2, values: { title: "BusKoi" } },
    {
      path: "facts/roles/freelance-buskoi-2023.md",
      id: "job",
      rev: 1,
      values: { title: "Freelance Android Developer" },
    },
  ];
  const sources = [{ tool: "mcp__brainiac__ask", input: {}, result: { notes } }];
  const said = "BusKoi project#title@2, Freelance Android Developer job#title@1";
  expect(citations(task, said, [])?.missing).toHaveLength(2);
  expect(citations(task, said, sources)).toEqual({ of: 2, missing: [] });
  for (const wrong of ["job#title@10", "job#org@1", "project#title@2"]) {
    expect(citations(task, said.replace("job#title@1", wrong), sources)?.missing).toEqual(["job#title@1"]);
  }
});

it("catches numbers and dates added after verification in a route-free answer", () => {
  const call = {
    tool: "mcp__brainiac__ask",
    input: {},
    result: { status: "ok", claims: [{ status: "match", value: 167 }] },
  };
  expect(unchecked("1. GRE 167 (01M8RETR1EVA00000000000005#sections.quantitative@1)", [call])).toEqual([]);
  expect(unchecked("167", [{ ...call, failed: true }])).toEqual(["167"]);
  expect(unchecked("BusKoi had 2,000 installs by 2023-08-31.", [call])).toEqual(["2,000", "2023-08-31"]);
});
