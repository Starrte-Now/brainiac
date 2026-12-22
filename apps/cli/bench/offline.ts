import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { arch, availableParallelism, cpus, loadavg, platform, tmpdir, totalmem } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";

import { bunSql } from "@kipi/base/bun";
import { migrate, quantize } from "@kipi/base";
import { ulid } from "@kipi/core";

import { configDir } from "../src/config.ts";
import { chunksOf } from "../src/embeddings.ts";
import { openIndex } from "../src/index-db.ts";
import { documentOf, downloaded, keyOf, LOCAL_MODEL, modelDir } from "../src/model.ts";
import type { Embedder } from "../src/model.ts";
import { localCopy, tokenKey } from "../src/offline.ts";
import { openState } from "../src/state.ts";
import { inWorker } from "../src/offline-model.ts";
import { threadsFor } from "../src/runtime.ts";

const qualityBar = readFileSync(
  new URL("../../../docs/internals/10_quality-bar.md", import.meta.url),
  "utf8",
);
const target = /^\| Offline `search`, warm, 20k chunks\s*\| < (\d+) ms/m.exec(qualityBar)?.[1];
if (!target) throw new Error("Missing offline search target in the quality bar");
const TARGET = Number(target);
const NOTES = 1000;
const CHUNKS = 20_000;
const DIMS = 768;
const WARMUP = 5;
const SAMPLES = 100;
const TOKEN = "brn_bench";

const QUESTIONS = [
  "Which grant paid for the corpus?",
  "swahili corpus baseline",
  "my robotics seminar award",
  "What did the thesis draft measure?",
  "python kernel tokens",
] as const;
const asked = (i: number) => QUESTIONS[i % QUESTIONS.length] ?? QUESTIONS[0];

/** A different question each time, in the lengths people ask, so nothing kept from the last one can answer it. */
const unseen = (i: number) =>
  [
    `When did award ${i} for the robotics lab end?`,
    `python kernel ${i} metric`,
    `Which seminar covered draft ${i} of the swahili corpus, and who paid for it?`,
    `thesis baseline ${i}`,
    `What did grant ${i} say about the tokens in my thesis draft for the lab?`,
  ][i % 5] ?? "";

interface Timing {
  readonly total: number;
  readonly embedding: number;
  readonly rest: number;
}

async function series(ask: (text: string) => Promise<Timing>, question: (i: number) => string) {
  const all: Array<Timing> = [];
  for (let i = 0; i < SAMPLES; i++) all.push(await ask(question(i)));
  return {
    total: all.map((t) => t.total),
    embedding: all.map((t) => t.embedding),
    rest: all.map((t) => t.rest),
  };
}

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
    id: ulid(),
    rev: 1,
    path: `facts/bench/note-${n}.md`,
    class: "normal" as const,
    raw:
      `---\ntype: Fact\ntitle: Bench note ${n}\n---\n${text(n, 99)}.\n\n` +
      [...Array(CHUNKS / NOTES - 1).keys()].map((s) => `## Section ${s}\n${text(n, s)}.\n`).join("\n"),
  }));
}

const noise = () => quantize(Array.from({ length: DIMS }, () => Math.random() * 2 - 1));

const percentile = (samples: ReadonlyArray<number>, p: number) =>
  samples.toSorted((a, b) => a - b)[Math.ceil(p * samples.length) - 1] ?? Number.NaN;

const dir = modelDir(configDir());
if (!downloaded(dir))
  throw new Error(`The model isn't in ${dir}: run the daemon or the eval with --local first.`);
const vault = mkdtempSync(join(tmpdir(), "kipi-bench-"));
try {
  const notes = bigNotes();
  mkdirSync(join(vault, ".kipi"));
  const state = openState(join(vault, ".kipi", "state.db"));
  state.setOwner("bench");
  state.setAccess({
    token: tokenKey(TOKEN),
    grants: { level: "read", sensitive: false, holdDays: 0 },
    manifest: null,
  });
  state.synced(Date.now(), true);
  await state.store.write({
    saved: {
      clientId: "bench",
      lastAssigned: 0,
      ackedUpTo: 0,
      cursor: 1,
      answered: [],
      pending: [],
      blocked: [],
    },
    clear: true,
    remote: notes.map(({ id, ...note }) => [id, note] as const),
  });
  state.close();
  const { index } = openIndex(join(vault, ".kipi", "index.db"));
  const scratch = bunSql(new Database(":memory:"));
  migrate(scratch);
  let chunks = 0;
  for (const { id, ...note } of notes) {
    const keys = (chunksOf(scratch, id, note) ?? []).map((chunk) => keyOf(documentOf(chunk)));
    chunks += keys.length;
    index.embed(id, LOCAL_MODEL, keys, new Map(keys.map((key) => [key, noise()])));
  }
  index.close();
  if (chunks !== CHUNKS) throw new Error(`built ${chunks} chunks, not ${CHUNKS}`);

  const copyWith = (embedder?: Embedder) =>
    localCopy({
      vault,
      deviceId: "bench",
      token: TOKEN,
      keepSensitive: false,
      files: true,
      ...(embedder && { model: async () => embedder }),
    });
  /** What one search took, and how much of it was the question's embedding, timed inside that same search. */
  const timed = (copy: ReturnType<typeof localCopy>, mode: "hybrid" | "keyword") => async (text: string) => {
    embedMs = 0;
    const start = performance.now();
    const answer = await copy.call("search", { text });
    const total = performance.now() - start;
    if (!answer.ok) throw new Error(answer.error);
    if (answer.value.mode !== mode) throw new Error(`answered ${answer.value.mode}, not ${mode}`);
    return { total, embedding: embedMs, rest: total - embedMs };
  };
  let embedMs = 0;
  const worker = inWorker(dir, { fetch: false, idleMs: 60_000, threads: threadsFor() });
  const model: Embedder = {
    async embed(texts) {
      const start = performance.now();
      const vectors = await worker.embed(texts);
      embedMs = performance.now() - start;
      return vectors;
    },
  };

  const keyword = copyWith();
  const plain = timed(keyword, "keyword");
  const loading = await plain(asked(0));
  const words = await series(plain, asked);
  keyword.close();

  const opened = performance.now();
  await worker.embed([]);
  const opening = performance.now() - opened;
  const { threads } = worker;

  const copy = copyWith(model);
  const search = timed(copy, "hybrid");
  const first = await search(asked(0));
  for (let i = 0; i < WARMUP; i++) await search(asked(i));
  const repeated = await series(search, asked);
  const fresh = await series(search, unseen);
  copy.close();

  if (worker.threads !== threads)
    throw new Error("Threads failed partway, so these mix two speeds. Run it again.");

  const p95 = percentile(fresh.total, 0.95);
  const row = (name: string, samples: ReadonlyArray<number>, bar = "") =>
    console.log(
      `| ${name} | ${percentile(samples, 0.5).toFixed(0)} ms | ${percentile(samples, 0.95).toFixed(0)} ms | ${bar} |`,
    );
  console.log(
    `${cpus()[0]?.model ?? "unknown CPU"}, ${availableParallelism()} hardware threads, ${Math.round(totalmem() / 2 ** 30)} GB, ${platform()} ${arch()}, Bun ${Bun.version}, ${LOCAL_MODEL}, threads: ${threads}, load ${loadavg()[0]?.toFixed(1)}\n`,
  );
  console.log(`| ${SAMPLES} searches each, 20k chunks | p50 | p95 | target |\n| --- | --- | --- | --- |`);
  row("a question it hasn't seen", fresh.total, `${TARGET} ms`);
  row("  its embedding", fresh.embedding);
  row("  ranking and the rest", fresh.rest);
  row("five questions over and over", repeated.total);
  row("  their embedding", repeated.embedding);
  row("  ranking and the rest", repeated.rest);
  row("keyword only, no model", words.total);
  console.log(
    `\nFirst search: ${loading.total.toFixed(0)} ms to load the copy and answer by keyword; ${opening.toFixed(0)} ms to open the model; ${first.total.toFixed(0)} ms more to load the copy and answer by meaning, ${first.embedding.toFixed(0)} ms of it embedding. Most memory used: ${(process.resourceUsage().maxRSS / 2 ** 10).toFixed(0)} MB.`,
  );
  if (p95 > TARGET) process.exitCode = 1;
} finally {
  rmSync(vault, { recursive: true, force: true });
}
