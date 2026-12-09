// `vp run bench:offline`: the quality bar's offline search row (docs/operations/quality-bar.md), on this computer. A
// vault's local copy of 20k chunks (1000 notes of a lead and 19 sections, as `vp run bench` builds the cloud's),
// every chunk with a vector of the laptop's model, searched through `brainiac mcp serve`'s offline path
// (offline.ts `localCopy`) with each question embedded by the real model, which must be downloaded first (the daemon
// does it, or `vp run eval:retrieval --local`). The stored vectors are noise at the model's width: only their number
// and width change what a search costs, and embedding 20k chunks for real would take hours. Prints p50/p95 and
// exits 1 over the target.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";

import { bunSql } from "@brainiac/base/bun";
import { embedText, migrate, quantize } from "@brainiac/base";
import { ulid } from "@brainiac/core";

import { configDir } from "../src/config.ts";
import { chunksOf } from "../src/embeddings.ts";
import { openIndex } from "../src/index-db.ts";
import { documentOf, downloaded, keyOf, LOCAL_MODEL, modelDir } from "../src/model.ts";
import { localCopy, tokenKey } from "../src/offline.ts";
import { openState } from "../src/state.ts";
import { inWorker } from "../src/offline-model.ts";

/** p95 target in ms, from the quality bar. Keep the two in step. */
const TARGET = 250;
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
];

/** The worker bench's notes: every word appears plain, beside a numbered variant that keeps chunks apart. */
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

/** A noise vector `DIMS` wide. */
const noise = () => quantize(Array.from({ length: DIMS }, () => Math.random() * 2 - 1));

const percentile = (samples: ReadonlyArray<number>, p: number) =>
  samples.toSorted((a, b) => a - b)[Math.ceil(p * samples.length) - 1] ?? Number.NaN;

const dir = modelDir(configDir());
if (!downloaded(dir))
  throw new Error(`The model isn't in ${dir}: run the daemon or the eval with --local first.`);
const vault = mkdtempSync(join(tmpdir(), "brainiac-bench-"));
try {
  const notes = bigNotes();
  // The copy as the daemon leaves it: the record's notes and the connection's grants in state.db, vectors in index.db.
  mkdirSync(join(vault, ".brainiac"));
  const state = openState(join(vault, ".brainiac", "state.db"));
  state.setOwner("bench");
  state.setAccess({
    token: tokenKey(TOKEN),
    grants: { level: "read", sensitive: false, holdDays: 0 },
    manifest: null,
  });
  state.synced(Date.now());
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
  const { index } = openIndex(join(vault, ".brainiac", "index.db"));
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

  // As `brainiac mcp serve` runs it: the model in a worker of its own.
  const model = inWorker(dir, { fetch: false, idleMs: 60_000 });
  const copy = localCopy({
    vault,
    deviceId: "bench",
    token: TOKEN,
    keepSensitive: false,
    model: async () => model,
  });
  const ask = async (text: string) => {
    const answer = await copy.call("search", { text });
    if (!answer.ok) throw new Error(answer.error);
    const { mode } = answer.value as { mode: string };
    if (mode !== "hybrid") throw new Error(`answered ${mode}, not by meaning`);
  };
  let start = performance.now();
  await ask(QUESTIONS[0]!);
  const first = performance.now() - start; // the copy loaded, and the model opened
  for (let i = 0; i < WARMUP; i++) await ask(QUESTIONS[i % QUESTIONS.length]!);
  const samples: Array<number> = [];
  for (let i = 0; i < SAMPLES; i++) {
    start = performance.now();
    await ask(QUESTIONS[i % QUESTIONS.length]!);
    samples.push(performance.now() - start);
  }
  copy.close();
  // What the question's embedding alone costs, of each search: most of it, on one WebAssembly thread.
  const embedding: Array<number> = [];
  for (let i = 0; i < SAMPLES; i++) {
    start = performance.now();
    await model.embed([embedText("query", QUESTIONS[i % QUESTIONS.length]!)]);
    embedding.push(performance.now() - start);
  }
  const p95 = percentile(samples, 0.95);
  console.log(`| path | p50 | p95 | target |\n| --- | --- | --- | --- |`);
  console.log(
    `| offline search, 20k chunks, question embedded | ${percentile(samples, 0.5).toFixed(0)} ms | ${p95.toFixed(0)} ms | ${TARGET} ms |`,
  );
  console.log(
    `| the question's embedding alone | ${percentile(embedding, 0.5).toFixed(0)} ms | ${percentile(embedding, 0.95).toFixed(0)} ms | |`,
  );
  console.log(`First search (loads the copy and opens the model): ${first.toFixed(0)} ms.`);
  if (p95 > TARGET) process.exitCode = 1;
} finally {
  rmSync(vault, { recursive: true, force: true });
}
