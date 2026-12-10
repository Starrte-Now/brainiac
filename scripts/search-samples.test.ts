import { describe, expect, it } from "vite-plus/test";

import { chains, join, lines, parseKept } from "./search-samples.ts";
import type { Kept } from "./search-samples.ts";

const trace = {
  words: 3,
  scored: 3,
  absent: 0,
  pairs: 40,
  keyword: 3,
  embedded: 50,
  compared: 140,
  vectors: "held" as const,
  near: 6,
  far: 9,
  reads: 0,
};

const kept: Array<Kept> = [
  {
    baseId: "b1aaaaaa",
    createdAt: "2026-12-09T10:00:00Z",
    sample: {
      kind: "missed",
      after: 1_000,
      conn: "c0nn",
      tool: "get",
      notes: [
        {
          note: "normal",
          type: "Role",
          title: "Research assistant",
          why: {
            fate: "far",
            rank: 23,
            words: { rank: 4, share: 0.33, every: false, holds: [1] },
            meaning: { rank: 31, z: 0.6 },
          },
        },
      ],
    },
  },
  {
    baseId: "b1aaaaaa",
    createdAt: "2026-12-09T10:00:00Z",
    sample: {
      kind: "search",
      at: 1_000,
      tool: "ask",
      mode: "hybrid",
      client: "claude.ai",
      conn: "c0nn",
      prevSearchMs: 12_000,
      prevNext: true,
      question: "every job I had",
      hits: [
        {
          note: "sensitive",
          type: "TestScore",
          matched: "meaning",
          rank: 1,
          meaning: { rank: 1, z: 1.04 },
          chars: 1_900,
        },
        { note: "normal", type: "Role", title: "Tutor", matched: "some", rank: 2, chars: 0, cut: "budget" },
      ],
      linked: 2,
      chars: 4_100,
      parts: { hits: 1_900, meaning: 1_900, kinds: 1_400, me: 300, linked: 300, fixed: 200 },
      trace,
    },
  },
  // Another record's miss at the same moment is never this search's, nor another connection's on this record.
  {
    baseId: "b2bbbbbb",
    createdAt: "2026-12-09T10:00:00Z",
    sample: {
      kind: "missed",
      after: 1_000,
      conn: "c0nn",
      tool: "get",
      notes: [{ note: "sensitive", type: "IdDocument" }],
    },
  },
  {
    baseId: "b1aaaaaa",
    createdAt: "2026-12-09T10:00:00Z",
    sample: {
      kind: "missed",
      after: 1_000,
      conn: "0ther",
      tool: "get",
      notes: [{ note: "sensitive", type: "IdDocument" }],
    },
  },
];

describe("search-samples", () => {
  it("puts each search beside the misses its record opened after it, and says why each hit and miss was", () => {
    const [joined, ...rest] = join(kept);
    expect(rest).toEqual([]);
    expect(joined && lines(joined)).toEqual([
      '1970-01-01T00:00 b1aaaa/c0nn ask/hybrid claude.ai "every job I had" 4.1k chars (asked 12s after the last search, straight after it)',
      "  #1 TestScore meaning f1 w- m1:z1.04 1.9k",
      '  #2 Role "Tutor" some f2 w- m- cut (budget)',
      "  spent: hits 1.9k (meaning-only 1.9k), kinds 1.4k, me 300, linked 2 notes 300, fixed 200",
      "  work: words 3/3 scored, 0 absent, 40 pairs, 0 reads; 6 near of 50, 9 hidden as far; 140 chunk vectors compared, held",
      '  missed (opened by get) Role "Research assistant": far f23 w4:0.33[1] m31:z0.60',
    ]);
  });

  it("reads rows Neon gives back as samples, skipping one in an older layout", () => {
    const [search] = kept.filter((k) => k.sample.kind === "search");
    const { kept: read, skipped } = parseKept([
      search,
      // A miss from before samples named their connection.
      {
        baseId: "b1aaaaaa",
        createdAt: "2026-12-09",
        sample: { kind: "missed", after: 1, tool: "get", notes: [] },
      },
      { baseId: "b1aaaaaa", createdAt: "2026-12-09", sample: { kind: "search", at: 1, question: "older" } },
      "not a row",
    ]);
    expect([read, skipped]).toEqual([[search], 3]);
  });

  it("strings an agent's searches asked within ten minutes of one another into a chain", () => {
    const [joined] = join(kept);
    if (!joined) throw new Error("no search");
    const { prevSearchMs: _, ...search } = joined.search;
    const at = (ms: number, again?: number): typeof joined => ({
      ...joined,
      search: { ...search, at: ms, ...(again !== undefined && { prevSearchMs: again }) },
    });
    const found = chains([at(1_000), at(5_000, 4_000), at(9_000, 4_000), at(60_000)]);
    expect(found.map((chain) => chain.map((j) => j.search.at))).toEqual([[1_000, 5_000, 9_000]]);
  });
});
