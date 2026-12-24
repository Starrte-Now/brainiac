import { describe, expect, it } from "vite-plus/test";

import { LAYOUT, writeEvents } from "../apps/worker/src/telemetry.ts";
import type { Dataset } from "../apps/worker/src/telemetry.ts";
import { findings, parseRows, summarize } from "./search-stats.ts";

function row(
  kind: keyof typeof LAYOUT,
  blobs: Readonly<Record<string, string>>,
  doubles: Readonly<Record<string, number>>,
  weight = 1,
) {
  const layout = LAYOUT[kind];
  return {
    blob1: kind,
    ...Object.fromEntries(layout.blobs.map((name, i) => [`blob${i + 2}`, blobs[name] ?? ""])),
    ...Object.fromEntries(layout.doubles.map((name, i) => [`double${i + 1}`, doubles[name] ?? 0])),
    _sample_interval: weight,
  };
}

const search = (doubles: Readonly<Record<string, number>>, blobs: Readonly<Record<string, string>> = {}) =>
  row(
    "search",
    { tool: "search", mode: "hybrid", embed: "ok", script: "latin", client: "claude.ai", ...blobs },
    { words: 3, scored: 3, hits: 4, hitsWords: 4, tokens: 900, ...doubles },
  );

describe("search-stats", () => {
  it("reads back what the record writes, column for column", () => {
    const points: Array<Parameters<Dataset["writeDataPoint"]>[0]> = [];
    const dataset: Dataset = { writeDataPoint: (point) => void points.push(point) };
    const trace = {
      words: 2,
      scored: 1,
      absent: 1,
      pairs: 40,
      keyword: 3,
      embedded: 9,
      compared: 40,
      vectors: "loaded" as const,
      near: 2,
      far: 5,
      reads: 0,
    };
    writeEvents(
      dataset,
      "record-1",
      [
        {
          kind: "search",
          tool: "ask",
          results: {
            mode: "hybrid",
            hits: [{ noteId: "n1", score: 1, snippet: "", matched: "meaning" }],
            totalHits: 1,
            neighbors: [],
            trace,
            whys: [],
            meaning: new Map([["n1", { rank: 1, z: 1.2 }]]),
          },
          spent: {
            results: new Map([["n1", 3_000]]),
            parts: { hits: 3_000, meaning: 3_000, kinds: 0, me: 0, linked: 500, fixed: 501 },
            total: 4_001,
            cut: new Map(),
          },
        },
        {
          kind: "followUp",
          tool: "get",
          after: "ask",
          next: true,
          ms: 900,
          found: 0,
          missed: 2,
          missedIds: ["n2", "n3"],
          searchedAt: 0,
          missedWhy: [{ fate: "far", rank: 7, meaning: { rank: 9, z: 0.4 } }, { fate: "kinds" }],
        },
      ],
      { embed: "ok", embedMs: 80, question: "আমার IELTS স্কোর", client: "claude.ai" },
    );
    const rows = points.map((point) => ({
      ...Object.fromEntries(point.blobs.map((blob, i) => [`blob${i + 1}`, blob])),
      ...Object.fromEntries(point.doubles.map((double, i) => [`double${i + 1}`, double])),
    }));
    const { searches, follows, costs } = parseRows(rows);
    expect(searches).toEqual([
      {
        tool: "ask",
        mode: "hybrid",
        embed: "ok",
        script: "mixed",
        client: "claude.ai",
        ...trace,
        hits: 1,
        hitsWords: 0,
        hitsSome: 0,
        hitsMeaning: 1,
        hitsBoth: 0,
        neighbors: 0,
        chars: 4_001,
        tokens: 1_001,
        embedMs: 80,
        weight: 1,
      },
    ]);
    expect(costs).toEqual([
      {
        tool: "ask",
        client: "claude.ai",
        chars: 4_001,
        hits: 3_000,
        meaning: 3_000,
        kinds: 0,
        me: 0,
        linked: 500,
        fixed: 501,
        zMeaningMin: 1.2,
        weight: 1,
      },
    ]);
    expect(follows).toEqual([
      {
        tool: "get",
        after: "ask",
        next: "next",
        client: "claude.ai",
        layout: "2",
        found: 0,
        missed: 2,
        ms: 900,
        explained: 1,
        missedFar: 1,
        missedLimit: 0,
        missedBudget: 0,
        missedUnranked: 0,
        missedNovector: 0,
        missedKinds: 1,
        missedGone: 0,
        weight: 1,
      },
    ]);
  });

  it("reads columns by their layout names and weighs each row by its sample interval", () => {
    const { searches, follows } = parseRows([
      search({ hits: 0, hitsWords: 0 }, { script: "bengali" }),
      row(
        "followUp",
        { tool: "get", after: "search", next: "next", client: "cli" },
        { found: 1, missed: 2 },
        5,
      ),
    ]);
    expect([searches[0]?.script, searches[0]?.hits, follows[0]?.missed, follows[0]?.weight]).toEqual([
      "bengali",
      0,
      2,
      5,
    ]);
  });

  it("finds a script whose searches come back empty, and misses agents reach another way", () => {
    const rows = [
      ...Array.from({ length: 30 }, () => search({})),
      ...Array.from({ length: 25 }, () => search({ hits: 0, hitsWords: 0 }, { script: "bengali" })),
      row("followUp", { tool: "get", after: "search", next: "next" }, { found: 10, missed: 20 }),
    ];
    const summary = summarize(parseRows(rows));
    expect([summary.byScript["latin"]?.empty, summary.byScript["bengali"]?.empty]).toEqual([0, 1]);
    const what = findings(summary).map((f) => f.what);
    expect(what.some((w) => w.startsWith("script bengali: 100%"))).toBe(true);
    expect(what.some((w) => w.startsWith("script latin"))).toBe(false);
    expect(what.some((w) => w.includes("67% of the notes agents opened"))).toBe(true);
  });

  it("never lays out more columns than Analytics Engine takes, which it would refuse", () => {
    const columnLimit = 20;
    const kindBlob = 1;
    for (const layout of Object.values(LAYOUT)) {
      expect(layout.blobs.length + kindBlob).toBeLessThanOrEqual(columnLimit);
      expect(layout.doubles.length).toBeLessThanOrEqual(columnLimit);
    }
  });

  // Prod's stored points hold their columns by position. A new column goes at the end of LAYOUT, then here.
  it("only ever adds a column at the end, so points already stored still read right", () => {
    const stored = {
      search: {
        blobs: "tool mode embed script client vectors",
        doubles:
          "words scored pairs keyword embedded near far hits hitsWords hitsSome hitsMeaning hitsBoth neighbors chars " +
          "tokens embedMs absent reads compared",
      },
      cost: { blobs: "tool client", doubles: "chars hits meaning kinds me linked fixed zMeaningMin" },
      followUp: {
        blobs: "tool after next client layout",
        doubles:
          "found missed ms explained missedFar missedLimit missedBudget missedUnranked missedNovector missedKinds missedGone",
      },
    };
    const now = Object.fromEntries(
      Object.entries(LAYOUT).map(([kind, { blobs, doubles }]) => [
        kind,
        { blobs: blobs.join(" "), doubles: doubles.join(" ") },
      ]),
    );
    expect(now).toEqual(stored);
  });

  it("finds where answers spend their characters, and why agents' misses were left out", () => {
    const rows = [
      ...Array.from({ length: 25 }, () =>
        row(
          "cost",
          { tool: "ask", client: "claude.ai" },
          { chars: 1_000, hits: 650, meaning: 600, fixed: 350, zMeaningMin: 1.05 },
        ),
      ),
      row("cost", { tool: "ask", client: "claude.ai" }, { chars: 0, zMeaningMin: 0 }),
      ...Array.from({ length: 12 }, () =>
        row(
          "followUp",
          { tool: "get", after: "search", next: "next", layout: "2" },
          { found: 1, missed: 2, explained: 1, missedFar: 2 },
        ),
      ),
      row("followUp", { tool: "get", after: "search", next: "next" }, { found: 1, missed: 30 }),
    ];
    const summary = summarize(parseRows(rows));
    expect([summary.spend.all.meaning, summary.spend.all.zMeaningMinP50]).toEqual([0.6, 1.05]);
    expect(summary.followUps.explained).toEqual({
      misses: 24,
      rate: 1,
      why: { far: 1, limit: 0, gone: 0, budget: 0, kinds: 0, unranked: 0, novector: 0 },
    });
    const what = findings(summary).map((f) => f.what);
    expect(what).toContain(
      "all answers: 60% of characters went to hits holding none of the question's words (the least near of them at z 1.05, median).",
    );
    expect(what).toContain("ask answers: 35% of characters went to field names and the message.");
    expect(what).toContain("100% of explained misses were far.");
  });

  it("finds searches that paid to read every vector, and how many they compared", () => {
    const rows = [
      ...Array.from({ length: 40 }, () => search({})),
      ...Array.from({ length: 15 }, () => search({ compared: 30_000 }, { vectors: "loaded" })),
      ...Array.from({ length: 10 }, () => search({ compared: 30_000 }, { vectors: "held" })),
      search({ compared: 70_000 }, { vectors: "streamed" }),
    ];
    const summary = summarize(parseRows(rows));
    expect([summary.all.loaded, summary.all.comparedP95, summary.all.searches]).toEqual([
      15 / 26,
      30_000,
      66,
    ]);
    const what = findings(summary).map((f) => f.what);
    expect(what).toContain(
      "all searches: 58% of searches read every vector from SQLite before ranking (after a wake, or after an edit was re-indexed).",
    );
    expect(what).toContain(
      "all searches: 4% of searches streamed every vector from SQLite, records too large to hold them.",
    );
    expect(what).toContain(
      "all searches: searches compared 30000 chunk vectors at p95, past the bench's largest record.",
    );
  });

  it("draws nothing from too few searches", () => {
    expect(findings(summarize(parseRows([search({ hits: 0, hitsWords: 0 })])))).toEqual([]);
  });
});
