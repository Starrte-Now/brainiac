// Repro for #284: recomputes the issue's replay numbers from two `eval:retrieval` runs on this commit.
// Usage: node evals/retrieval/repro-284.ts --keyword <dir of a keyword run> --local <dir of a --local run>
// Each dir holds the run's results.ndjson (recall@8 per route) and as-sent.ndjson (default limits).
// The issue's set: 62 questions after dropping the cases answered only by an upload, 82 expected matches.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { CASES, score } from "./cases.ts";
import type { Case, Retrieved } from "./cases.ts";

const { values } = parseArgs({ options: { keyword: { type: "string" }, local: { type: "string" } } });
if (!values.keyword || !values.local) throw new Error("--keyword <dir> and --local <dir> are required.");

const read = (dir: string, file: string): Array<Retrieved> =>
  readFileSync(join(dir, file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Retrieved);

const keyword = read(values.keyword, "results.ndjson");
const local = read(values.local, "results.ndjson");
const localSent = read(values.local, "as-sent.ndjson");
const keywordSent = read(values.keyword, "as-sent.ndjson");

const uploadOnly = CASES.filter((c) => c.answers.every((a) => a.startsWith("file:")));
const set = CASES.filter((c) => !uploadOnly.includes(c));
const expected = set.reduce((n, c) => n + c.answers.length, 0);

const row = (rows: ReadonlyArray<Retrieved>, c: Case, route: Retrieved["route"]) =>
  rows.find((r) => r.case === c.id && r.route === route);
const found = (c: Case, r: Retrieved | undefined) => (r ? score(c.answers, r.paths).found : 0);
const total = (pick: (c: Case) => number) => set.reduce((n, c) => n + pick(c), 0);
const chars = (pick: (c: Case) => Retrieved | undefined) => total((c) => pick(c)?.chars ?? 0);

const routed = (c: Case) => (c.query ? row(local, c, "query") : row(local, c, "search"));
const routedSent = (c: Case) => (c.query ? row(local, c, "query") : row(localSent, c, "search"));
const onEmpty = (c: Case) => {
  const kw = row(keyword, c, "search");
  return kw && kw.paths.length > 0 ? kw : row(local, c, "search");
};

const lines = [
  `Upload-only cases dropped: ${uploadOnly.map((c) => c.id).join(", ")}`,
  `Questions: ${set.length} (with a query: ${set.filter((c) => c.query).length}, without: ${set.filter((c) => !c.query).length}); expected matches: ${expected}`,
  `Keyword search, top 8: ${total((c) => found(c, row(keyword, c, "search")))}/${expected}`,
  `Local hybrid search, top 8: ${total((c) => found(c, row(local, c, "search")))}/${expected}`,
  `Routed (query where the case has one, else local search), top 8: ${total((c) => found(c, routed(c)))}/${expected}`,
  `Hybrid only when keyword search is empty, top 8: ${total((c) => found(c, onEmpty(c)))}/${expected}`,
  `Chars, local search at limit 8, all ${set.length}: ${chars((c) => row(local, c, "search"))}`,
  `Chars, routed at limit 8: ${chars(routed)}`,
  `Chars, local search as sent (default limit), all ${set.length}: ${chars((c) => row(localSent, c, "search"))}`,
  `Chars, routed as sent (query, else local search at default limit): ${chars(routedSent)}`,
  `Chars, keyword search as sent, all ${set.length}: ${chars((c) => row(keywordSent, c, "search"))}`,
];
console.log(lines.join("\n"));
