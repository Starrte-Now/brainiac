import { describe, expect, it } from "vite-plus/test";

import { LAYOUT, writeEvents } from "../apps/worker/src/telemetry.ts";
import type { Dataset } from "../apps/worker/src/telemetry.ts";
import { findings, parseRows, summarize } from "./search-stats.ts";

/** A dataset row as the SQL API returns it, from named columns, as writeEvents lays them out. */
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
    const trace = { words: 2, scored: 1, absent: 1, pairs: 40, keyword: 3, embedded: 9, near: 2, far: 5 };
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
            neighbors: [],
            trace,
          },
        },
        {
          kind: "followUp",
          tool: "get",
          after: "ask",
          next: true,
          ms: 900,
          found: 0,
          missed: 1,
          missedIds: ["n2"],
          searchedAt: 0,
        },
      ],
      { embed: "ok", embedMs: 80, question: "আমার IELTS স্কোর", client: "claude.ai", chars: 4_001 },
    );
    const rows = points.map((point) => ({
      ...Object.fromEntries(point.blobs.map((blob, i) => [`blob${i + 1}`, blob])),
      ...Object.fromEntries(point.doubles.map((double, i) => [`double${i + 1}`, double])),
    }));
    const { searches, follows } = parseRows(rows);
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
    expect(follows).toEqual([
      {
        tool: "get",
        after: "ask",
        next: "next",
        client: "claude.ai",
        found: 0,
        missed: 1,
        ms: 900,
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

  it("draws nothing from too few searches", () => {
    expect(findings(summarize(parseRows([search({ hits: 0, hitsWords: 0 })])))).toEqual([]);
  });
});
