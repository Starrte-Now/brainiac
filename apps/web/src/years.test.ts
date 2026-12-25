import type { Fields, Item } from "@kipi/core";
import { ulid } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { dayIn, layOut, linesOf, paged, widthsOf, yearOf, yearsOf } from "./years.ts";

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

const role = (org: string, headline: string, data: Fields) => ({
  type: "Role",
  headline: `${headline} · ${org}`,
  data: { org, ...data },
});
const paper = (headline: string, data: Fields) => ({ type: "Paper", headline, data });
const apply = (headline: string, deadline: string) => ({ type: "Application", headline, data: { deadline } });
const sat = (headline: string, date: string) => ({ type: "TestScore", headline, data: { date } });
const kinds = (years: ReturnType<typeof record>) =>
  years?.rows.map(({ label, moments }) => [label, moments.map(({ name, kind }) => `${kind} ${name}`)]);

describe("the years of a record", () => {
  it("reads a day, a month or a year", () => {
    expect(yearOf("2025")).toBe(2025);
    expect(yearOf("2025-07")).toBe(2025.5);
    expect(yearOf("2025-07-01")).toBe(2025.5);
    expect(yearOf("soon")).toBeUndefined();
    expect(yearOf(7)).toBeUndefined();
  });

  it("gives each place a row in the order they began, then what happened, then what's ahead", () => {
    const years = record({
      tum: { type: "Application", headline: "TUM MSc", data: { deadline: "2027-05-31" } },
      ielts: {
        type: "TestScore",
        headline: "ielts-academic · 8.0 · 2026-11-02",
        data: { date: "2026-11-02" },
      },
      lead: role("Acme Robotics", "Lead", { start: "2026-03", current: true }),
      intern: role("Acme Robotics", "Intern, Acme Robotics", { start: "2025-07", end: "2025-09" }),
      bsc: {
        type: "Education",
        headline: "BSc Computer Science · Northvale University · 2021–2025",
        data: { institution: "Northvale University", start: "2021-09-01", end: "2025-06-30" },
      },
      scan: { type: "Document", headline: "Transcript", data: { issued: "2019-01-01", date: "2019-01-01" } },
    });
    expect(kinds(years)).toEqual([
      ["Northvale University", ["span BSc Computer Science"]],
      ["Acme Robotics", ["span Intern", "span Lead"]],
      ["Tests", ["day IELTS Academic 8.0"]],
      ["Applying to", ["deadline TUM MSc"]],
    ]);
    expect([years?.from, years?.to, years?.latest]).toEqual([2021, 2028, 2026]);
  });

  it("dates a paper by its DOI when the note has no date of its own, and counts first authorship", () => {
    const years = record({
      a: paper("Leaf disease", { position: 1, synced: { published: "2025-06-27" } }),
      b: paper("Bird calls", { position: 2, published: "2026-01", synced: { published: "2026" } }),
      c: paper("In press", { position: 1 }),
    });
    expect(years?.rows).toMatchObject([
      {
        label: "Papers",
        sum: "2 out, 1 as first author",
        moments: [{ when: "27 June 2025" }, { when: "January 2026", loose: false }],
      },
    ]);
  });

  it("leaves out a fact dated the day it was written down, but never an award", () => {
    const at = Date.UTC(2026, 11, 20);
    const today = { date: "2026-12-20" };
    const years = record({
      [ulid(at)]: { type: "Fact", headline: "Stars on GitHub", data: { ...today, tags: ["stats"] } },
      [ulid(at + 1)]: { type: "Fact", headline: "Best poster", data: { ...today, tags: ["award"] } },
      [ulid(at + 2)]: { type: "Fact", headline: "Grade 8 piano", data: { date: "2024-05-02" } },
    });
    expect(kinds(years)).toEqual([
      ["Awards", ["day Best poster"]],
      ["Facts", ["day Grade 8 piano"]],
    ]);
  });

  it("says the next deadline and the last test beside their rows", () => {
    const years = record({
      far: apply("TUM MSc", "2027-05-31"),
      near: apply("Kestrel Scholarship", "2027-01-15"),
      old: sat("gre · 325", "2025-02-02"),
      latest: sat("ielts-academic · 8.0", "2026-11-02"),
    });
    expect(years?.rows.map(({ sum }) => sum)).toEqual([
      "Last: IELTS Academic 8.0",
      "Next: Kestrel Scholarship",
    ]);
  });

  it("asks for a title the note says isn't known", () => {
    const years = record({
      a: role("Acme Robotics", "Title not stated", { start: "2025-01", current: true }),
      b: role("Fjordlast", "Not known for his cooking, cook", { start: "2024-01", end: "2024-06" }),
    });
    expect(years?.rows.map(({ moments }) => moments[0])).toMatchObject([
      { untitled: false },
      { name: "Add a title", untitled: true },
    ]);
  });

  it("never invents an end: a role with none is only its first day, unless the note says it's current", () => {
    const years = record({
      past: role("Harbour General", "Nurse", { start: "2020-01" }),
      now: role("St Brannock's", "Ward manager", { start: "2022-01", current: true }),
    });
    expect(years?.rows.map(({ moments }) => moments[0])).toMatchObject([
      { kind: "day", when: "since January 2020" },
      { kind: "span", going: true, to: yearOf("2026-12-23"), when: "January 2022 to now" },
    ]);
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

  it("opens on the last year something happened, not on a new year that is still empty", () => {
    const years = record({
      a: role("Fjordlast", "Engineer", { start: "2019-04", current: true }),
      b: paper("Leaf disease", { published: "2024-06" }),
    });
    expect(years?.latest).toBe(2024);
  });
});

const wide = (text: string) => text.length * 7;
const draw = (notes: Parameters<typeof record>[0], open: number, width = 700) => {
  const years = record(notes);
  if (!years) throw new Error("nothing to draw");
  return layOut(years, open, width, wide);
};

describe("placing them", () => {
  it("fills the width, with the open year widest and every year reachable, however many there are", () => {
    const long = { from: 2010, to: 2027, now: 2026.9, latest: 2026, rows: [] };
    for (const width of [340, 700])
      for (const open of [2010, 2018, 2026]) {
        const years = widthsOf(long, open, width);
        expect(years.at(0)?.left).toBe(0);
        for (const [i, { left, width: own }] of years.entries())
          expect(left + own).toBeCloseTo(years[i + 1]?.left ?? width);
        expect(years.find(({ year }) => year === open)).toMatchObject({ named: true });
        expect(Math.max(...years.map((year) => year.width))).toBeGreaterThanOrEqual(width / 2);
        const named = years.filter((year) => year.named);
        for (const [i, { left }] of named.entries())
          expect((named[i + 1]?.left ?? Infinity) - left).toBeGreaterThanOrEqual(46);
      }
  });

  it("puts one job after another on one line, and jobs held together on their own", () => {
    const { rows } = draw(
      {
        intern: role("Acme", "Intern", { start: "2026-02", end: "2026-03" }),
        engineer: role("Acme", "Engineer", { start: "2026-03", end: "2026-08" }),
        tutor: role("Acme", "Tutor", { start: "2026-04", end: "2026-10" }),
      },
      2026,
    );
    expect(rows[0]?.lanes).toBe(2);
    const [intern, engineer, tutor] = rows[0]?.drawn ?? [];
    expect([intern?.lane, engineer?.lane, tutor?.lane]).toEqual([0, 0, 1]);
    // They share March, and meet in the middle of it rather than overlap.
    if (intern?.as !== "bar") throw new Error("not a bar");
    expect(intern.left + intern.width).toBeLessThanOrEqual(engineer?.left ?? 0);
  });

  it("names a bar in what fits: all of it, what comes before the comma, or nothing", () => {
    const notes = {
      a: role("Acme", "Team Lead, Platform and Deployments", { start: "2026-01", end: "2026-04" }),
      b: role("Fjordlast", "Engineer", { start: "2025-01", end: "2025-12" }),
    };
    const text = (open: number, width: number) => {
      const drawn = draw(notes, open, width).rows.flatMap((row) => row.drawn);
      return drawn.map((one) => (one.as === "bar" ? one.text : one.as));
    };
    expect(text(2026, 1200)).toEqual(["Engineer", "Team Lead, Platform and Deployments"]);
    expect(text(2026, 700)).toEqual(["Engineer", "Team Lead"]);
    expect(text(2025, 300)).toEqual(["Engineer", undefined]);
  });

  it("piles up a folded year, and stacks what's too close to stand side by side in the open one", () => {
    const notes = {
      a: paper("One", { published: "2025-12-19" }),
      b: paper("Two", { published: "2025-12-19" }),
      c: paper("Three", { published: "2026-03-01" }),
    };
    expect(draw(notes, 2026).rows[0]?.drawn).toMatchObject([
      { as: "pile", year: 2025, moments: [{ name: "One" }, { name: "Two" }] },
      { as: "dot", moment: { name: "Three" } },
    ]);
    expect(draw(notes, 2025).rows[0]?.drawn.map(({ as, lane }) => [as, lane])).toEqual([
      ["dot", 0],
      ["dot", 1],
      ["dot", 0],
    ]);
  });

  it("shrinks a pile to what its folded year has room for, so neighbours never overlap", () => {
    const notes = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => 2015 + i).flatMap((year) =>
        [1, 2].map((n) => [`${year}-${n}`, paper(`${year} ${n}`, { published: `${year}-0${n}` })]),
      ),
    );
    const piles = (width: number) =>
      draw(notes, 2026, width).rows.flatMap(({ drawn }) =>
        drawn.flatMap((one) => (one.as === "pile" ? [one] : [])),
      );
    expect(new Set(piles(1600).map(({ size }) => size))).toEqual(new Set(["dots"]));
    for (const [width, size, own] of [
      [700, "count", 20],
      [340, "dot", 13],
    ] as const) {
      const lefts = piles(width).map(({ left }) => left);
      expect(new Set(piles(width).map((one) => one.size))).toEqual(new Set([size]));
      for (const [i, left] of lefts.slice(1).entries()) expect(left - (lefts[i] ?? 0)).toBeGreaterThan(own);
    }
  });

  it("draws a year alone as the whole year, or a hollow dot where its name has no room", () => {
    const notes = {
      prize: { type: "Award", headline: "Best Thesis Poster", data: { date: "2026" } },
      job: role("Acme", "Engineer", { start: "2025-01", current: true }),
    };
    const drawn = (open: number) => draw(notes, open, 500).rows.at(-1)?.drawn;
    expect(drawn(2026)).toMatchObject([{ as: "year", text: "Best Thesis Poster" }]);
    expect(drawn(2025)).toMatchObject([{ as: "dot", moment: { loose: true } }]);
  });
});

const letters = (text: string) => text.length * 8;

describe("the years on a phone", () => {
  const years = record({
    lab: role("Lantern Lab", "Co-founder & Operations Director", { start: "2024-10", current: true }),
    intern: role("Northvale Transit", "Intern, Data", { start: "2026-02", end: "2026-02" }),
    lead: role("Northvale Transit", "Lead", { start: "2026-04", end: "2026-11" }),
    leaf: paper("Leaf disease", { published: "2025-06-27" }),
    bird: paper("Bird calls", { published: "2026-01" }),
    bus: paper("Night buses", { published: "2026-11-18" }),
    prize: { type: "Fact", headline: "Poster prize", data: { date: "2026", tags: ["award"] } },
    tum: apply("TUM MSc", "2027-05-31"),
  });
  const page = (year: number) => {
    if (!years) throw new Error("no years");
    return paged(years, year, 360, letters);
  };

  const said = (year: number) =>
    page(year)
      .places.filter(({ here }) => here)
      .map(({ row, drawn, unsaid }) => [
        row.label,
        unsaid,
        drawn.map((one) => ("text" in one ? one.text : undefined)),
      ]);

  it("lists what happened in the open year from the latest, and says how many of each kind", () => {
    const { listed, counts } = page(2026);
    expect(listed.map(({ moment, each }) => [dayIn(moment), moment.name, each])).toEqual([
      ["18 Nov", "Night buses", "Paper"],
      ["Jan", "Bird calls", "Paper"],
      ["2026", "Poster prize", "Award"],
    ]);
    expect(counts).toEqual([
      ["Papers", "Paper", 2],
      ["Awards", "Award", 1],
    ]);
    expect(page(2027).listed.map(({ moment, each }) => [dayIn(moment), each])).toEqual([
      ["31 May", "Application"],
    ]);
    expect([page(2024).levels, page(2025).levels]).toEqual([0, 1]);
  });

  it("keeps the places of the open year, and says beside them the jobs with no room for a name", () => {
    // Only the end of 2024 is on its page, which is too little for the name the whole of 2025 has room for.
    expect(said(2024)).toEqual([["Lantern Lab", "Co-founder & Operations Director", [undefined]]]);
    expect(said(2025)).toEqual([["Lantern Lab", "", ["Co-founder & Operations Director"]]]);
    expect(said(2026).at(-1)).toEqual(["Northvale Transit", "Intern, Feb", [undefined, "Lead"]]);
  });

  it("draws the whole record in as few lines as hold it", () => {
    expect(years && linesOf(years).map(({ moment, line }) => [moment.name, line])).toEqual([
      ["Co-founder & Operations Director", 0],
      ["Intern, Data", 1],
      ["Lead", 1],
    ]);
  });
});
