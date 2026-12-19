// The retrieval eval's scorers, gates and golden set, and the keyword run itself, which CI holds to its gates: what a
// laptop finds offline is tested on every change. The hybrid run needs Workers AI and isn't.
import { describe, expect, it } from "vite-plus/test";

import { getFile, PERSON, search } from "../../packages/base/src/index.ts";
import { connection, fixtureRecord } from "../shared/world.ts";
import {
  addFiles,
  CASES,
  FILES,
  gates,
  K,
  measure,
  RECORD,
  replay,
  retrieve,
  ROUTES,
  score,
} from "./cases.ts";
import type { Case, Retrieved } from "./cases.ts";

const keyword = () => {
  const { sql, ids } = fixtureRecord(RECORD);
  addFiles(sql, Date.now());
  return { sql, ids, reader: connection(sql, "read", true).connection };
};

/** Which gates fail when every route finds the answers of the cases `found` keeps, and nothing of the rest. */
const failing = (mode: Retrieved["mode"], found: (c: Case, i: number) => boolean) =>
  gates(
    CASES,
    CASES.flatMap((c, i) =>
      ROUTES.map((route) => ({
        case: c.id,
        route,
        mode,
        paths: found(c, i) ? [...c.answers] : [],
        chars: 0,
      })),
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

  it("pairs the same note questions, separating uploads and counting every answer for completeness", () => {
    const subset = CASES.filter((c) => ["every-role", "monitoring", "cv-hobbies"].includes(c.id));
    const rows = subset.flatMap((c) =>
      ROUTES.map((route) => ({
        case: c.id,
        route,
        mode: "keyword" as const,
        paths: route === "query" ? c.answers : c.answers.slice(0, 1),
        chars: route === "query" ? 1 : 2,
      })),
    );
    const { search: onlySearch, supplied, uploads } = replay(subset, rows);
    expect(onlySearch).toMatchObject({ questions: 2, of: 6, found: 2, complete: 1, chars: 4 });
    expect(supplied).toMatchObject({ queries: 1, searches: 1, found: 6, complete: 2, chars: 3 });
    expect(uploads).toMatchObject({ questions: 1, of: 1, chars: 2 });
  });

  it("sums a route's cases and leaves out the other routes", () => {
    const [first, second] = CASES;
    if (!first || !second) throw new Error("no cases");
    const retrieved: Array<Retrieved> = [
      { case: first.id, route: "search", mode: "keyword", paths: [...first.answers], chars: 0 },
      { case: second.id, route: "search", mode: "keyword", paths: ["elsewhere"], chars: 0 },
      { case: second.id, route: "ask", mode: "keyword", paths: [...second.answers], chars: 0 },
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
    const files = new Set(FILES.map((file) => `file:${file.name}`));
    for (const c of CASES) {
      expect(c.answers.length, c.id).toBeGreaterThan(0);
      for (const path of c.answers) expect(ids[path] ?? files.has(path), `${c.id}: ${path}`).toBeTruthy();
    }
  });

  it("calls a case a control or a guard only when the keyword index agrees", () => {
    const { sql, ids } = keyword();
    const paths = new Map(Object.entries(ids).map(([path, id]) => [id, path]));
    for (const c of CASES) {
      // A file's best page stands for it, as a note's best chunk does.
      const hits = new Map<string | undefined, string>();
      for (const hit of search(sql, PERSON, c.search, { limit: 100 }).hits) {
        const path = "noteId" in hit ? paths.get(hit.noteId) : `file:${getFile(sql, hit.fileSha)?.name}`;
        if (!hits.has(path)) hits.set(path, hit.matched);
      }
      const matched = c.answers.map((path) => hits.get(path));
      // A control's words are all in one answering note; a guard's are in none of them, so only meaning finds it.
      if (c.kind === "control") expect(matched, c.id).toContain("words");
      if (c.kind === "guard") expect(matched, c.id).toEqual(c.answers.map(() => undefined));
    }
    const guards = CASES.filter((c) => c.kind === "guard");
    expect(guards.length).toBeGreaterThanOrEqual(CASES.length / 3);
  });

  it("finds a CV's text beside its headshot, and never what a scan's software read of it", () => {
    const { sql } = keyword();
    const filesFound = (text: string) =>
      search(sql, { sensitive: true }, text).hits.flatMap((hit) =>
        "fileSha" in hit ? [getFile(sql, hit.fileSha)?.name] : [],
      );
    expect(filesFound("birdwatching")).toEqual(["cv-2024.pdf"]);
    expect(filesFound("Goethe Zertifikat")).toEqual([]);
    // The files themselves stay unclassified: the reader is told they exist, nothing more.
    for (const { name } of FILES) {
      const file = sql.all<{ sha256: string }>("SELECT sha256 FROM files WHERE name = ?", name)[0];
      expect(getFile(sql, file?.sha256 ?? "")?.class, name).toBe("unclassified");
    }
  });

  it("passes its gates keyword-only, as a laptop answers offline", () => {
    const { sql, reader } = keyword();
    const retrieved = CASES.flatMap((c) => ROUTES.flatMap((route) => retrieve(sql, reader, c, route) ?? []));
    expect(gates(CASES, retrieved, "keyword").filter((g) => !g.ok)).toEqual([]);
  });
});
