// Each sample is the round trip of one `Base.tool` call over RPC on localhost, timed in Node: workerd's clock
// doesn't advance during CPU work inside the DO, so timing there reads low. The round trip is an upper bound on
// server time. Questions are embedded by a stand-in (worker.ts), so a real Workers AI call isn't in it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { Answer } from "@kipi/base";
import { ulid } from "@kipi/core";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { fixtureNotes } from "../../../scripts/dev-auth.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import { parseRows } from "../../../scripts/search-stats.ts";
import { WORKER_FLAGS } from "../flags.ts";
import { recordStub } from "../test/record.ts";
import { baselineOf, overBudget, parseTable } from "./verdict.ts";
import type { Row } from "./verdict.ts";
import type { BenchBase } from "./worker.ts";

const APPLICATION = "01M6AM78G0STS7TB29G7A10DCY";
const FIXTURE = "fixture";
const BIG = "20k chunks";
const BUSY = "busy";
const ROLE = "01M6AGSCW0VCVQ4638KZVD05RK";
const APPLICATIONS = 20;
const PROPOSALS = 300;

/** A form of eight parts, the most `draft` asks search about at once. */
const FORM = [
  "Person",
  "Address",
  "School",
  "Work",
  "Languages",
  "Awards and grants",
  "Referees",
  "Motivation",
]
  .map(
    (part) =>
      `## ${part}\n- ${part} name *\n- ${part} start and end date *\n- ${part} grade or corpus metric`,
  )
  .join("\n\n");

const CASES = [
  {
    record: FIXTURE,
    path: "query",
    warm: 80,
    tool: "query",
    args: { type: "Role", where: { start: { gte: "2024-01-01" } } },
  },
  { record: FIXTURE, path: "body merge", warm: 80, tool: "merge", args: {} },
  { record: FIXTURE, path: "get", warm: 80, tool: "get", args: { ids: [APPLICATION] } },
  { record: FIXTURE, path: "work", warm: 80, tool: "query", args: { type: "Work" } },
  { record: BUSY, path: "work", warm: 80, tool: "query", args: { type: "Work" } },
  { record: BUSY, path: "checks", warm: 80, tool: "query", args: { type: "Check" } },
  { record: BIG, path: "checks", warm: 150, tool: "query", args: { type: "Check" } },
  {
    record: BUSY,
    path: "proposals",
    warm: 80,
    tool: "query",
    args: { type: "Proposal", where: { status: { eq: "open" } } },
  },
  { record: BUSY, path: "describe", warm: 80, tool: "describe", args: {} },
  { record: BUSY, path: "describe min", warm: 80, tool: "describe", args: { sections: ["counts"] } },
  { record: FIXTURE, path: "related", warm: 80, tool: "related", args: { id: APPLICATION, depth: 2 } },
  {
    record: FIXTURE,
    path: "search",
    warm: 150,
    tool: "search",
    args: { text: "Swahili named entity recognition" },
  },
  {
    record: FIXTURE,
    path: "ask context",
    warm: 150,
    tool: "ask",
    args: { mode: "context", question: "Which IELTS score should I send to TUM?" },
  },
  {
    record: FIXTURE,
    path: "ask passages",
    warm: 150,
    tool: "ask",
    passages: true,
    against: "ask context",
    args: { mode: "context", question: "Which IELTS score should I send to TUM?" },
  },
  { record: BIG, path: "search", warm: 150, tool: "search", args: { text: "swahili corpus baseline" } },
  {
    record: BIG,
    path: "ask context",
    warm: 150,
    tool: "ask",
    args: { mode: "context", question: "Which grant paid for the corpus?" },
  },
  {
    record: BIG,
    path: "ask passages",
    warm: 150,
    tool: "ask",
    passages: true,
    against: "ask context",
    args: { mode: "context", question: "Which grant paid for the corpus?" },
  },
  {
    record: BIG,
    path: "search, typed",
    warm: 150,
    tool: "search",
    args: { text: "swahili corpus baseline", type: "Fact" },
  },
  {
    record: BIG,
    path: "ask, long",
    warm: 150,
    tool: "ask",
    args: {
      mode: "context",
      question:
        "Which grant paid for the corpus, the thesis draft, the python kernel, the seminar award and the baseline metric tokens?",
    },
  },
  {
    record: BIG,
    path: "passages, long",
    warm: 150,
    tool: "ask",
    passages: true,
    against: "ask, long",
    args: {
      mode: "context",
      question:
        "Which grant paid for the corpus, the thesis draft, the python kernel, the seminar award and the baseline metric tokens?",
    },
  },
  { record: BUSY, path: "draft form", warm: 150, tool: "draft", args: { kind: "form", page: FORM } },
  {
    record: BIG,
    path: "draft form",
    warm: 400,
    tool: "draft",
    against: "ask, long",
    args: { kind: "form", page: FORM },
  },
] as const;
const COLD = 600;

const WARMUP = 5;
const SAMPLES = { warm: 100, cold: 20 } as const;
const VIA = { oauthClientId: "bench" };

const NOTES = 1000;
const CHUNKS = 20_000;

function bigNotes() {
  const words =
    "thesis lab robotics swahili corpus tokens grant award python seminar kernel draft metric baseline".split(
      " ",
    );
  const word = (i: number) => words[i % words.length] ?? "";
  const text = (n: number, s: number) =>
    Array.from(
      { length: 12 },
      (_, w) => `${word(n + s + w)} ${word(n + s + w + 5)}${(n * 7 + s * 3 + w) % 97}`,
    ).join(" ");
  return Array.from({ length: NOTES }, (_, n) => ({
    path: `facts/bench/note-${n}.md`,
    raw:
      `---\nid: ${ulid()}\ntype: Fact\ntitle: Bench note ${n}\n---\n${text(n, 99)}.\n\n` +
      [...Array(CHUNKS / NOTES - 1).keys()].map((s) => `## Section ${s}\n${text(n, s)}.\n`).join("\n"),
    class: "normal" as const,
  }));
}

const mf = new Miniflare({
  modules: true,
  script: await bundleWorker(join(import.meta.dirname, "worker.ts")),
  compatibilityDate: "2026-07-30",
  compatibilityFlags: WORKER_FLAGS,
  durableObjects: { BASE: { className: "BenchBase", useSQLite: true } },
  queueProducers: { JOBS: { queueName: "jobs" } },
  queueConsumers: { jobs: { maxBatchTimeout: 0 } },
});
const record = await recordStub<BenchBase>(mf);

const INDEX_MS = 120_000;

async function indexAll(base: DurableObjectStub<BenchBase>) {
  let waiting: ReadonlyArray<unknown> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(
            `indexing didn't finish in ${INDEX_MS} ms; waiting: ${JSON.stringify(waiting.slice(0, 5))}`,
          ),
        ),
      INDEX_MS,
    );
  });
  const drain = async () => {
    for (;;) {
      const installed = base.nextInstall();
      waiting = (await base.jobs()).filter((job) => job.kind === "index");
      if (waiting.length === 0) {
        installed.catch(() => {});
        return;
      }
      await base.dispatch();
      await installed;
    }
  };
  try {
    await Promise.race([drain(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function call(base: DurableObjectStub<BenchBase>, { tool, args }: { tool: string; args: unknown }) {
  // Not a tool: a sync edit that landed on a newer revision, on a body of 10,000 lines.
  if (tool === "merge") return base.mergeLarge();
  // RPC's types can't carry an `unknown` value, so the answer is read as the DO returns it (as the tests do).
  const answer = (await base.tool(VIA, tool, args)) as Answer;
  if (!answer.ok) throw new Error(`${tool} failed: ${answer.error}`);
  return answer.value;
}

/** Only a case that asks has two ways to answer, and choosing one is a write, so the other cases skip it. */
async function choose(base: DurableObjectStub<BenchBase>, bench: (typeof CASES)[number]) {
  if (bench.tool === "ask") await base.setPassages("passages" in bench);
}

async function time(base: DurableObjectStub<BenchBase>, bench: (typeof CASES)[number]) {
  const start = performance.now();
  await call(base, bench);
  return performance.now() - start;
}

const percentile = (samples: ReadonlyArray<number>, p: number) =>
  samples.toSorted((a, b) => a - b)[Math.ceil(p * samples.length) - 1] ?? Number.NaN;

async function measure() {
  for (const name of [FIXTURE, BIG, BUSY]) await record(name).addConnection({ kind: "oauth", ...VIA });
  const seeded = await record(FIXTURE).seedIfEmpty(
    fixtureNotes().map((note) => ({ op: "create" as const, ...note })),
    { actor: "human" },
  );
  if (seeded.status !== "applied") throw new Error(`seed refused: ${JSON.stringify(seeded)}`);
  await record(BIG).seed(bigNotes());
  await seedBusy(record(BUSY));
  for (const [name, word] of [
    [FIXTURE, "Swahili"],
    [BIG, "corpus"],
    [BUSY, "Swahili"],
  ] as const) {
    await indexAll(record(name));
    const found = await call(record(name), { tool: "search", args: { text: word } });
    if (!isHybridWithWords(found))
      throw new Error(`${name} doesn't search both ways: ${JSON.stringify(found)}`);
  }
  const vectors = (await record(BIG).vectorModels()).length;
  if (vectors !== CHUNKS) throw new Error(`the big record has ${vectors} vectors, not ${CHUNKS}`);

  const work = new Map<(typeof CASES)[number], string>();
  for (const bench of CASES) {
    const base = record(bench.record);
    await base.takePoints();
    await choose(base, bench);
    await call(base, bench);
    const [point] = parseRows(await base.takePoints()).searches;
    if (point)
      work.set(
        bench,
        `words ${point.scored}/${point.words} (absent ${point.absent}) pairs ${point.pairs} keyword ${point.keyword} vectors ${point.compared} of ${point.embedded} notes (${point.vectors}) near ${point.near} hits ${point.hits} tokens ${point.tokens}`,
      );
  }

  const results = CASES.map((bench) => ({ bench, warm: [] as Array<number>, cold: [] as Array<number> }));
  const warmed = { [FIXTURE]: record(FIXTURE), [BIG]: record(BIG), [BUSY]: record(BUSY) };
  for (let round = 0; round < WARMUP + SAMPLES.warm; round++)
    for (const result of results) {
      await choose(warmed[result.bench.record], result.bench);
      const elapsed = await time(warmed[result.bench.record], result.bench);
      if (round >= WARMUP) result.warm.push(elapsed);
    }
  for (let round = 0; round < SAMPLES.cold; round++)
    for (const result of results) {
      await choose(record(result.bench.record), result.bench);
      await record(result.bench.record)
        .crash()
        .catch(() => {});
      result.cold.push(await time(record(result.bench.record), result.bench));
    }
  return { results, work };
}

async function seedBusy(base: DurableObjectStub<BenchBase>) {
  const notes = fixtureNotes();
  const tum = notes.find((note) => note.raw.includes(APPLICATION));
  if (!tum) throw new Error("the fixture has no TUM application");
  await base.seed([
    ...notes,
    ...Array.from({ length: APPLICATIONS - 1 }, (_, i) => ({
      path: `applications/bench-${i}/application.md`,
      raw: tum.raw.replace(APPLICATION, ulid()).replace(/^title: .*$/m, `title: "Bench application ${i}"`),
      class: tum.class,
    })),
  ]);
  for (let i = 0; i < PROPOSALS; i++) {
    const made = await call(base, {
      tool: "update",
      args: { id: ROLE, rev: 1, set: { title_short: `v${i}` } },
    });
    if (i % 2 === 0 && made && typeof made === "object" && "proposal" in made)
      await call(base, { tool: "update", args: { withdraw: made.proposal } });
  }
}

function isHybridWithWords(found: unknown) {
  if (!found || typeof found !== "object" || !("mode" in found) || found.mode !== "hybrid") return false;
  if (!("hits" in found) || !Array.isArray(found.hits)) return false;
  return found.hits.some(
    (hit: unknown) =>
      !!hit &&
      typeof hit === "object" &&
      "matched" in hit &&
      (hit.matched === "words" || hit.matched === "both"),
  );
}

let measured: Awaited<ReturnType<typeof measure>>;
try {
  measured = await measure();
} finally {
  await mf.dispose();
}
const { results, work } = measured;
const rows = results.flatMap(({ bench, warm, cold }) =>
  (
    [
      ["warm", warm, bench.warm],
      ["cold", cold, COLD],
    ] as const
  ).map(([mode, samples, target]) => ({
    record: bench.record,
    path: bench.path,
    mode,
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    target,
    against: "against" in bench ? bench.against : undefined,
  })),
);

const { values } = parseArgs({ options: { baseline: { type: "string" } } });
const baseline = values.baseline ? parseTable(readFileSync(values.baseline, "utf8")) : undefined;
if (baseline?.length === 0) throw new Error(`${values.baseline} holds no bench table.`);
const failed = rows.filter((row) => overBudget(row, baseline));

const ms = (n: number) => `${n.toFixed(1)} ms`.padStart(9);
const base = (row: Row) => baselineOf(row, baseline);
console.log(
  `${"record".padEnd(11)} ${"path".padEnd(12)} ${"mode".padEnd(5)} ${"p50".padStart(9)} ${"p95".padStart(9)} ${"target".padStart(9)}${baseline ? ` ${"main p50".padStart(9)}` : ""}`,
);
for (const row of rows) {
  const was = base(row);
  console.log(
    `${row.record.padEnd(11)} ${row.path.padEnd(12)} ${row.mode.padEnd(5)} ${ms(row.p50)} ${ms(row.p95)} ${ms(row.target)}${baseline ? ` ${was ? ms(was.p50) : "     none"}` : ""}  ${failed.includes(row) ? "FAIL" : "PASS"}`,
  );
}
console.log("\nWhat each search did (telemetry.ts):");
for (const [bench, line] of work) console.log(`${bench.record.padEnd(11)} ${bench.path.padEnd(14)} ${line}`);
if (failed.length > 0) process.exitCode = 1;
