// The retrieval eval's scorers, gates and golden set, and the keyword run itself, which CI holds to its gates: what a
// laptop finds offline is tested on every change. The hybrid run needs Workers AI and isn't.
import { describe, expect, it } from "vite-plus/test";

import { PERSON, search } from "../../packages/base/src/index.ts";
import { connection, fixtureRecord } from "../shared/world.ts";
import {
  CASES,
  gates,
  K,
  measure,
  RECORD,
  retrieve,
  ROUTES,
  score,
  type Case,
  type Retrieved,
} from "./cases.ts";

const keyword = () => {
  const { sql, ids } = fixtureRecord(RECORD);
  return { sql, ids, reader: connection(sql, "read", true).connection };
};

/** Which gates fail when every route finds the answers of the cases `found` keeps, and nothing of the rest. */
const failing = (mode: Retrieved["mode"], found: (c: Case, i: number) => boolean) =>
  gates(
    CASES,
    CASES.flatMap((c, i) =>
      ROUTES.map((route) => ({ case: c.id, route, mode, paths: found(c, i) ? [...c.answers] : [] })),
    ),
    mode,
  ).flatMap((gate) => (gate.ok ? [] : [gate.name.replace("Recall@8, ", "")]));

/** The gates that fail when every case of `kind` is lost. `query` asks by field, so it is owed every kind: left out. */
const but = (mode: Retrieved["mode"], kind: Case["kind"]) =>
  failing(mode, (c) => c.kind !== kind).filter((gate) => !gate.startsWith("query"));

describe("retrieval scorers", () => {
  it("counts answering notes only in the first 8, once each", () => {
    const top = ["a", "b", "a", "c", "d", "e", "f", "g", "h", "x"];
    expect(score(["a", "x"], top)).toEqual({ found: 1, of: 2, cited: K });
    expect(score(["b"], ["b"])).toEqual({ found: 1, of: 1, cited: 1 });
    expect(score(["b"], [])).toEqual({ found: 0, of: 1, cited: 0 });
  });

  it("sums a route's cases and leaves out the other routes", () => {
    const [first, second] = CASES;
    if (!first || !second) throw new Error("no cases");
    const retrieved: Retrieved[] = [
      { case: first.id, route: "search", mode: "keyword", paths: [...first.answers] },
      { case: second.id, route: "search", mode: "keyword", paths: ["elsewhere"] },
      { case: second.id, route: "ask", mode: "keyword", paths: [...second.answers] },
    ];
    expect(measure(CASES, retrieved, "search")).toEqual({
      route: "search",
      cases: 2,
      found: first.answers.length,
      of: first.answers.length + second.answers.length,
      cited: first.answers.length + 1,
    });
  });

  it("fails a route under its floor, and one that measured nothing", () => {
    const half = CASES.length / 2;
    expect(failing("hybrid", () => true)).toEqual([]);
    expect(failing("hybrid", (_, i) => i < half)).toHaveLength(4);
    expect(gates(CASES, [], "keyword").every((gate) => !gate.ok)).toBe(true);
  });

  it("holds each route to what it can find, and no kind of case to nothing but a guard offline", () => {
    // Hybrid: a paraphrase is owed by ask, and by search only as far as it was measured.
    expect(but("hybrid", "guard")).toEqual(["search, paraphrases (hybrid)", "ask (hybrid)"]);
    expect(but("hybrid", "variant")).toEqual(["search, all but paraphrases (hybrid)", "ask (hybrid)"]);
    // Keyword-only: the words a note holds, in any form, and most of the cases it holds some of.
    expect(but("keyword", "guard")).toEqual([]);
    expect(but("keyword", "variant")).toEqual([
      "search, the words in a note (keyword)",
      "ask, the words in a note (keyword)",
    ]);
    expect(but("keyword", "partial")).toEqual([
      "search, some of the words (keyword)",
      "ask, some of the words (keyword)",
    ]);
  });
});

describe("retrieval golden set", () => {
  it("names notes of the record, each case its own id", () => {
    const { ids } = keyword();
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    for (const c of CASES) {
      expect(c.answers.length, c.id).toBeGreaterThan(0);
      for (const path of c.answers) expect(ids[path], `${c.id}: ${path}`).toBeDefined();
    }
  });

  it("calls a case a control or a guard only when the keyword index agrees", () => {
    const { sql, ids } = keyword();
    const paths = new Map(Object.entries(ids).map(([path, id]) => [id, path]));
    for (const c of CASES) {
      const hits = new Map(
        search(sql, PERSON, c.search, { limit: 100 }).hits.flatMap((hit) =>
          "noteId" in hit ? [[paths.get(hit.noteId), hit.matched] as const] : [],
        ),
      );
      const matched = c.answers.map((path) => hits.get(path));
      // A control's words are all in one answering note; a guard's are in none of them, so only meaning finds it.
      if (c.kind === "control") expect(matched, c.id).toContain("words");
      if (c.kind === "guard") expect(matched, c.id).toEqual(c.answers.map(() => undefined));
    }
    const guards = CASES.filter((c) => c.kind === "guard");
    expect(guards.length).toBeGreaterThanOrEqual(CASES.length / 3);
  });

  it("passes its gates keyword-only, as a laptop answers offline", () => {
    const { sql, reader } = keyword();
    const retrieved = CASES.flatMap((c) => ROUTES.flatMap((route) => retrieve(sql, reader, c, route) ?? []));
    expect(gates(CASES, retrieved, "keyword").filter((g) => !g.ok)).toEqual([]);
  });
});
