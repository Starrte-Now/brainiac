import type { Fields, Item } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { lanesOf, yearOf, yearsOf } from "./years.ts";

const NOW = Date.UTC(2026, 11, 23);

const record = (
  notes: Record<string, { type: string; headline: string; superseded?: boolean; data: Fields }>,
) =>
  yearsOf(
    Object.entries(notes).map(([noteId, { type, headline, superseded = false }]): Item => ({
      noteId,
      path: `${noteId}.md`,
      type,
      headline,
      mark: "unproven",
      checks: [],
      verified: [],
      bodyVerified: false,
      usedBy: [],
      superseded,
      aside: "",
    })),
    (id) => notes[id]?.data,
    NOW,
  );

const role = (data: Fields) => ({ type: "Role", headline: "Engineer", data });

describe("the years of a record", () => {
  it("reads a day, a month or a year", () => {
    expect(yearOf("2025")).toBe(2025);
    expect(yearOf("2025-07")).toBe(2025.5);
    expect(yearOf("2025-07-01")).toBe(2025.5);
    expect(yearOf("soon")).toBeUndefined();
    expect(yearOf(7)).toBeUndefined();
  });

  it("draws what lasted, what happened and the deadline ahead, with its score in the name", () => {
    const years = record({
      bsc: {
        type: "Education",
        headline: "BSc Computer Science · Northvale University · 2021–2025",
        data: { start: "2021-09-01", end: "2025-06-30" },
      },
      ielts: {
        type: "TestScore",
        headline: "ielts-academic · 8.0 · 2026-11-02",
        data: { date: "2026-11-02" },
      },
      tum: { type: "Application", headline: "TUM MSc", data: { deadline: "2027-05-31" } },
      paper: { type: "Document", headline: "Transcript", data: { issued: "2019-01-01", date: "2019-01-01" } },
    });
    expect(years?.moments.map(({ kind, name }) => [kind, name])).toEqual([
      ["span", "BSc Computer Science"],
      ["day", "IELTS Academic 8.0"],
      ["deadline", "TUM MSc"],
    ]);
    expect([years?.from, years?.to]).toEqual([2021, 2028]);
  });

  it("never invents an end: a role with none is only its first day, unless the note says it's current", () => {
    const years = record({
      past: role({ start: "2020-01" }),
      now: role({ start: "2022-01", current: true }),
    });
    expect(years?.moments.map((moment) => moment.kind)).toEqual(["day", "span"]);
    expect(years?.moments[1]).toMatchObject({ to: yearOf("2026-12-23") });
  });

  it("leaves out a replaced score and a deadline that has passed, and stays away with one thing to show", () => {
    expect(
      record({
        old: { type: "TestScore", headline: "gre · 310", superseded: true, data: { date: "2024-01-01" } },
        late: { type: "Application", headline: "Late", data: { deadline: "2025-01-01" } },
        one: { type: "TestScore", headline: "gre · 325", data: { date: "2025-01-01" } },
      }),
    ).toBeUndefined();
  });
});

describe("placing them", () => {
  const years = {
    from: 2020,
    to: 2030,
    moments: [
      { kind: "span", noteId: "a", name: "Long", type: "Education", from: 2020, to: 2026 },
      { kind: "day", noteId: "b", name: "Meets it", from: 2024 },
      { kind: "day", noteId: "c", name: "At the edge", from: 2029.9 },
    ],
  } as const;

  it("gives touching things their own lines, and turns a name back from the edge", () => {
    const placed = lanesOf(years, 1000, () => 90);
    expect(placed.map(({ lane, label }) => [lane, label])).toEqual([
      [0, "inside"],
      [1, "right"],
      [0, "left"],
    ]);
  });

  it("shortens a name that fits on neither side to the room it has", () => {
    const [, meets] = lanesOf(years, 100, () => 90);
    expect(meets).toMatchObject({ label: "right", room: 38 });
    const role = {
      kind: "day",
      noteId: "r",
      name: "Ward Manager, St Brannock's Hospital",
      from: 2024,
    } as const;
    const [short] = lanesOf({ ...years, moments: [role] }, 200, (name) => name.length * 8);
    expect(short).toMatchObject({ name: "Ward Manager", label: "right" });
  });
});
