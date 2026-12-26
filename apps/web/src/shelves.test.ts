import { overview } from "@kipi/core";
import type { Fields, QuestionNote } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { atHand, nextDeadline, shelvesOf } from "./shelves.ts";

const NOW = Date.UTC(2026, 11, 26, 9);
let made = 0;
const note = (type: string, data: Fields, path = `facts/${type}-${made}.md`): QuestionNote => {
  const id = `01M6AF${String(++made).padStart(20, "0")}`;
  return { id, path, rev: 1, class: "normal", data: { id, type, ...data } };
};
const ielts = (date: string, overall: number, extra: Fields = {}, path?: string) =>
  note("TestScore", { title: `IELTS ${date}`, test: "ielts-academic", overall, date, ...extra }, path);
const application = (title: string, deadline: string, extra: Fields = {}) =>
  note("Application", { title, kind: "university", status: "preparing", deadline, ...extra });
const NEEDS_IELTS = {
  requirements: [
    { need: "IELTS 6.5", check: { type: "TestScore", test: "ielts-academic", field: "overall", gte: 6.5 } },
  ],
};
const hands = (notes: ReadonlyArray<QuestionNote>) => atHand(overview(notes, null, NOW).items, notes, NOW);

describe("the shelves", () => {
  it("puts every kind on one shelf, one Kipi doesn't know on the last, and leaves out the empty ones", () => {
    const notes = [
      note("Role", { title: "Tutor", org: "Library", start: "2024-01" }),
      note("Decision", { title: "Germany first" }),
      ielts("2026-11-02", 8),
      note("Education", { title: "BSc", degree: "BSc", institution: "Northvale" }),
    ];
    const shelves = shelvesOf(overview(notes, null, NOW).items);
    expect(shelves.map(({ label, count }) => [label, count])).toEqual([
      ["Study", 2],
      ["Work", 1],
      ["Everything else", 1],
    ]);
    expect(shelves[0]?.kinds.map(([type]) => type)).toEqual(["Education", "TestScore"]);
  });
});

describe("the facts at hand", () => {
  it("leads with what open applications ask for, and says how many", () => {
    const degree = note("Education", {
      title: "BSc",
      degree: "BSc",
      institution: "Northvale",
      end: "2026-12",
      cgpa: 3.82,
    });
    const score = ielts("2026-11-02", 8);
    const [first, second, third] = hands([
      degree,
      score,
      application("TUM", "2027-05-31", NEEDS_IELTS),
      application("Delft", "2027-04-01", NEEDS_IELTS),
    ]);
    expect(first).toMatchObject({
      noteId: score.id,
      label: "IELTS Academic",
      value: "8.0",
      said: "Used by 2 applications",
    });
    expect(second).toMatchObject({ noteId: degree.id, label: "CGPA", value: "3.82" });
    expect(third).toMatchObject({
      label: "Next deadline",
      value: "1 Apr",
      copies: "1 April 2027",
      said: "Delft",
    });
  });

  it("never hands over a score that was replaced", () => {
    const old = ielts("2025-03-02", 7, {}, "facts/tests/old.md");
    const now = ielts("2026-11-02", 8, { supersedes: "old.md" }, "facts/tests/new.md");
    expect(hands([old, now]).map(({ noteId }) => noteId)).toEqual([now.id]);
  });

  it("passes over a deadline that has gone by, and an application already sent", () => {
    const notes = [
      application("Past", "2026-12-25"),
      application("Sent", "2026-12-28", { status: "submitted" }),
      application("Today", "2026-12-26"),
    ];
    expect(nextDeadline(notes, NOW)).toMatchObject({ title: "Today", days: 0 });
    expect(hands(notes)).toHaveLength(1);
  });

  it("is empty for a record with no numbers and no deadlines", () => {
    expect(hands([note("Project", { title: "BusKoi" })])).toEqual([]);
  });
});
