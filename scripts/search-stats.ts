#!/usr/bin/env node
// `vp run search-stats --stage <stage>`: how agents searched a stage's records, from the `search` Analytics Engine
// dataset (apps/worker/src/telemetry.ts), and what looks wrong, each finding naming where in the code to start.
//   --since 7d   how far back to read: 6h, 2d (default 7d)
//   --json       the summary and findings as JSON, for an agent
// Points hold counts and labels only, never a question or a note, so this output is safe to paste in an issue.
import { parseArgs } from "node:util";

import { LAYOUT } from "../apps/worker/src/telemetry.ts";
import { dopplerConfig, secret, sinceMs } from "./logs.ts";

type Columns<L extends (typeof LAYOUT)[keyof typeof LAYOUT]> = {
  readonly [K in L["blobs"][number]]: string;
} & { readonly [K in L["doubles"][number]]: number } & { readonly weight: number };
export type SearchPoint = Columns<typeof LAYOUT.search>;
export type FollowPoint = Columns<typeof LAYOUT.followUp>;

/** The most rows one read takes; past it the summary covers the newest only, and says so. */
const ROWS = 10_000;

/** A row of the dataset as the SQL API returns it: `blob1..`, `double1..` and the sample interval. */
type Row = Readonly<Record<string, string | number>>;

/** A row's columns by their layout names. Analytics Engine samples, so each row stands for `_sample_interval` points. */
function named<L extends (typeof LAYOUT)[keyof typeof LAYOUT]>(layout: L, row: Row): Columns<L> {
  return Object.fromEntries([
    ...layout.blobs.map((name, i) => [name, String(row[`blob${i + 2}`] ?? "")]),
    ...layout.doubles.map((name, i) => [name, Number(row[`double${i + 1}`] ?? 0)]),
    ["weight", Number(row["_sample_interval"] ?? 1)],
  ]) as Columns<L>;
}

export function parseRows(rows: ReadonlyArray<Row>) {
  return {
    searches: rows.filter((row) => row["blob1"] === "search").map((row) => named(LAYOUT.search, row)),
    follows: rows.filter((row) => row["blob1"] === "followUp").map((row) => named(LAYOUT.followUp, row)),
  };
}

/** The weighted nearest-rank percentile `p` (0..1) of `value` over `points`. */
function percentile<T extends { readonly weight: number }>(
  points: ReadonlyArray<T>,
  value: (p: T) => number,
  p: number,
) {
  const sorted = points.map((point) => ({ v: value(point), w: point.weight })).toSorted((a, b) => a.v - b.v);
  const total = sorted.reduce((sum, s) => sum + s.w, 0);
  let seen = 0;
  for (const s of sorted) {
    seen += s.w;
    if (seen >= p * total) return s.v;
  }
  return 0;
}

const weightOf = (points: ReadonlyArray<{ readonly weight: number }>) =>
  points.reduce((sum, p) => sum + p.weight, 0);
/** The weighted share of `points` that `test` holds for, 0 when there are none. */
function share<T extends { readonly weight: number }>(points: ReadonlyArray<T>, test: (p: T) => boolean) {
  const total = weightOf(points);
  return total === 0 ? 0 : weightOf(points.filter(test)) / total;
}

/** One group of searches (a tool, a script, a client), summarized. */
function group(points: ReadonlyArray<SearchPoint>) {
  const hits = points.reduce((sum, p) => sum + p.hits * p.weight, 0);
  const labelled = (label: "hitsWords" | "hitsSome" | "hitsMeaning" | "hitsBoth") =>
    hits === 0 ? 0 : points.reduce((sum, p) => sum + p[label] * p.weight, 0) / hits;
  return {
    searches: weightOf(points),
    empty: share(points, (p) => p.hits === 0),
    keywordOnly: share(points, (p) => p.mode === "keyword"),
    embedFailed: share(points, (p) => p.embed === "failed"),
    cut: share(points, (p) => p.scored + p.absent < p.words),
    hitsP50: percentile(points, (p) => p.hits, 0.5),
    tokensP50: percentile(points, (p) => p.tokens, 0.5),
    tokensP95: percentile(points, (p) => p.tokens, 0.95),
    pairsP95: percentile(points, (p) => p.pairs, 0.95),
    embedMsP95: percentile(
      points.filter((p) => p.embed === "ok"),
      (p) => p.embedMs,
      0.95,
    ),
    /** Of what fusion found, the share the near floor hid. */
    hidden: (() => {
      const far = points.reduce((sum, p) => sum + p.far * p.weight, 0);
      return far + hits === 0 ? 0 : far / (far + hits);
    })(),
    matched: {
      words: labelled("hitsWords"),
      some: labelled("hitsSome"),
      meaning: labelled("hitsMeaning"),
      both: labelled("hitsBoth"),
    },
  };
}

/** Searches grouped by `key`, each group summarized. */
const byKey = (points: ReadonlyArray<SearchPoint>, key: (p: SearchPoint) => string) =>
  Object.fromEntries(
    Map.groupBy(points, key)
      .entries()
      .map(([k, g]) => [k, group(g)]),
  );

/** Every number the findings are judged on. */
export function summarize({ searches, follows }: ReturnType<typeof parseRows>) {
  const opened = follows.filter((f) => f.tool === "get" || f.tool === "query" || f.tool === "related");
  const found = opened.reduce((sum, f) => sum + f.found * f.weight, 0);
  const missed = opened.reduce((sum, f) => sum + f.missed * f.weight, 0);
  return {
    all: group(searches),
    byTool: byKey(searches, (p) => p.tool),
    byScript: byKey(searches, (p) => p.script),
    byClient: byKey(searches, (p) => p.client),
    followUps: {
      /** Notes agents opened within ten minutes of a search, and the share search hadn't shown them. */
      opened: found + missed,
      missed: found + missed === 0 ? 0 : missed / (found + missed),
      /** Of searches followed by anything, the share whose next call was another search: the agent asked again. */
      again: share(
        follows.filter((f) => f.next === "next"),
        (f) => f.tool === "search" || f.tool === "ask",
      ),
      /** What agents call right after a search. */
      next: Object.fromEntries(
        Map.groupBy(
          follows.filter((f) => f.next === "next"),
          (f) => f.tool,
        )
          .entries()
          .map(([tool, g]) => [tool, weightOf(g)]),
      ),
    },
  };
}

export type Summary = ReturnType<typeof summarize>;

export interface Finding {
  readonly what: string;
  /** Where to start: the code and docs that decide it. */
  readonly look: string;
}

/** Fewer searches than this in a group say nothing, so no finding is drawn from them. */
const ENOUGH = 20;

const pct = (n: number) => `${(n * 100).toFixed(0)}%`;

/** What looks wrong, each against a bar from docs/operations/telemetry.md, with where to start. */
export function findings(summary: Summary): Array<Finding> {
  const out: Array<Finding> = [];
  const groups: Array<[string, Summary["all"]]> = [
    ["all searches", summary.all],
    ...Object.entries(summary.byTool).map(([k, g]): [string, Summary["all"]] => [`tool ${k}`, g]),
    ...Object.entries(summary.byScript).map(([k, g]): [string, Summary["all"]] => [`script ${k}`, g]),
  ];
  for (const [name, g] of groups) {
    if (g.searches < ENOUGH) continue;
    if (g.empty > 0.15)
      out.push({
        what: `${name}: ${pct(g.empty)} of searches showed nothing.`,
        look: "packages/base/src/search.ts: slotsOf (FILLER, glossary) and the near floor (NEAR_Z); a script here points at fold and stem.ts.",
      });
    if (g.matched.meaning > 0.5)
      out.push({
        what: `${name}: ${pct(g.matched.meaning)} of hits hold none of the question's words.`,
        look: "packages/base/src/search.ts NEAR_Z: meaning-only hits read as answers to agents (retrieval.md, 'Only what is near').",
      });
    if (g.cut > 0.05)
      out.push({
        what: `${name}: ${pct(g.cut)} of questions had words left unscored by the keyword budget.`,
        look: "packages/base/src/search.ts MAX_SLOTS and MAX_HITS; compare pairs p95 with vp run bench.",
      });
  }
  const { all } = summary;
  if (all.searches >= ENOUGH) {
    if (all.embedFailed > 0.01)
      out.push({
        what: `${pct(all.embedFailed)} of question embeddings failed, so those searches were keyword-only.`,
        look: "apps/worker/src/base.ts #embed; `vp run logs --stage <stage>` for 'question embedding failed'.",
      });
    if (all.embedMsP95 > 300)
      out.push({
        what: `Question embedding p95 is ${all.embedMsP95} ms, before search starts.`,
        look: "Workers AI latency for EMBED_MODEL (packages/base/src/search.ts); it is outside the bench's numbers.",
      });
  }
  for (const [tool, g] of Object.entries(summary.byTool)) {
    const budget = tool === "ask" ? 15_000 : 4_000;
    if (g.searches >= ENOUGH && g.tokensP95 > budget)
      out.push({
        what: `${tool} answers cost agents ${g.tokensP95} tokens at p95 (bar ${budget}).`,
        look:
          tool === "ask"
            ? "packages/base/src/tools.ts context(): CONTEXT_CHARS and KIND_NOTES."
            : "packages/base/src/tools.ts searchTool: snippet length (search.ts SNIPPET), the default limit and related.",
      });
  }
  const { followUps } = summary;
  if (followUps.opened >= ENOUGH && followUps.missed > 0.3)
    out.push({
      what: `${pct(followUps.missed)} of the notes agents opened after a search were ones it hadn't shown.`,
      look: "Run `vp run eval:agent-search` and read its misses; the retrieval eval's cases (evals/retrieval) are where a fix gets a failing case.",
    });
  if (followUps.again > 0.3)
    out.push({
      what: `${pct(followUps.again)} of searches were followed straight away by another search.`,
      look: "Agents rephrasing: search's tool description and `every` (tools.ts namedKinds), and the skill's search guidance.",
    });
  return out;
}

/** Rows from Analytics Engine's SQL API, which answers in its own shape, not the v4 envelope. */
async function query(accountId: string, token: string, sql: string): Promise<Array<Row>> {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: sql,
  });
  const text = await res.text();
  if (!res.ok)
    throw new Error(
      res.status === 403 || res.status === 401
        ? `Cloudflare refused (${res.status}). The token needs Account Analytics Read; see CLOUDFLARE_LOGS_TOKEN in infra/README.md.`
        : `Analytics Engine SQL: ${res.status} ${text.slice(0, 300)}`,
    );
  const body: { data?: Array<Row> } = JSON.parse(text);
  return body.data ?? [];
}

/** The `search` dataset's name on a stage, as alchemy.run.ts names it. */
export const datasetName = (stage: string) => `brainiac-search-${stage.replaceAll("_", "-")}`;

const PRINTED: ReadonlyArray<keyof Summary["all"]> = [
  "searches",
  "empty",
  "keywordOnly",
  "embedFailed",
  "cut",
  "hitsP50",
  "tokensP50",
  "tokensP95",
  "pairsP95",
  "embedMsP95",
  "hidden",
];

/** The summary as a table a person reads at a terminal: one row per group, shares as percents. */
export function table(summary: Summary): string {
  const cell = (key: keyof Summary["all"], g: Summary["all"]) => {
    const v = g[key];
    if (typeof v !== "number") return "";
    return ["empty", "keywordOnly", "embedFailed", "cut", "hidden"].includes(key)
      ? `${(v * 100).toFixed(0)}%`
      : String(Math.round(v));
  };
  const rows: Array<[string, Summary["all"]]> = [
    ["all", summary.all],
    ...Object.entries(summary.byTool).map(([k, g]): [string, Summary["all"]] => [`tool:${k}`, g]),
    ...Object.entries(summary.byScript).map(([k, g]): [string, Summary["all"]] => [`script:${k}`, g]),
    ...Object.entries(summary.byClient).map(([k, g]): [string, Summary["all"]] => [`client:${k}`, g]),
  ];
  const head = ["group".padEnd(24), ...PRINTED.map((k) => k.padStart(11))].join(" ");
  const lines = rows.map(([name, g]) =>
    [name.slice(0, 24).padEnd(24), ...PRINTED.map((k) => cell(k, g).padStart(11))].join(" "),
  );
  const f = summary.followUps;
  return [
    head,
    ...lines,
    "",
    `after a search: ${Math.round(f.opened)} notes opened, ${(f.missed * 100).toFixed(0)}% not shown by it; ` +
      `${(f.again * 100).toFixed(0)}% searched again next; next calls ${JSON.stringify(f.next)}`,
  ].join("\n");
}

async function main() {
  const { values } = parseArgs({
    options: {
      stage: { type: "string" },
      since: { type: "string", default: "7d" },
      json: { type: "boolean", default: false },
    },
  });
  if (!values.stage) throw new Error("Pass --stage, e.g. --stage prod or --stage pr-74.");
  const config = dopplerConfig(values.stage);
  const token = secret("CLOUDFLARE_LOGS_TOKEN", config) ?? secret("CLOUDFLARE_API_TOKEN", config);
  const accountId = secret("CLOUDFLARE_ACCOUNT_ID", config);
  if (!token || !accountId)
    throw new Error(`Couldn't read Cloudflare secrets from Doppler config ${config}. Run \`vp run doctor\`.`);
  const seconds = Math.round(sinceMs(values.since) / 1000);
  const rows = await query(
    accountId,
    token,
    `SELECT * FROM "${datasetName(values.stage)}" WHERE timestamp > NOW() - INTERVAL '${seconds}' SECOND ` +
      `ORDER BY timestamp DESC LIMIT ${ROWS} FORMAT JSON`,
  );
  if (rows.length === ROWS) console.warn(`Read the newest ${ROWS} points only; older ones weren't read.`);
  const summary = summarize(parseRows(rows));
  const found = findings(summary);
  if (values.json) {
    console.log(
      JSON.stringify({ stage: values.stage, since: values.since, summary, findings: found }, null, 2),
    );
    return;
  }
  console.log(table(summary));
  console.log(found.length === 0 ? "\nNo findings." : "\nFindings:");
  for (const f of found) console.log(`- ${f.what}\n  look: ${f.look}`);
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
