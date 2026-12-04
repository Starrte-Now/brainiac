// The retrieval eval (evals/retrieval/README.md): asks every golden question of the fixture record through each
// route an agent uses (query, search, ask context), as the person's own Claude, and scores the notes that come back.
// Keyword-only by default, as a laptop's copy answers before its notes are embedded; `--hybrid` embeds the record
// and each question with the cloud's own model first, so search ranks by words and meaning as the record does;
// `--local` does the same with the laptop's own model (apps/cli/src/model.ts), as a laptop answers offline.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";

import {
  chunkNote,
  EMBED_MODEL,
  embedText,
  listNotes,
  putChunks,
  quantize,
  type ChunkInput,
  type Sql,
} from "../../packages/base/src/index.ts";
import { configDir } from "../../apps/cli/src/config.ts";
import { download, LOCAL_MODEL, modelDir, openModel, type Embedder } from "../../apps/cli/src/model.ts";
import { gateTable } from "../shared/gates.ts";
import { connection, fixtureRecord } from "../shared/world.ts";
import {
  addFiles,
  byKind,
  callFor,
  CASES,
  gates as gatesOf,
  K,
  modeOf,
  RECORD,
  retrieve,
  ROUTES,
  type Run,
} from "./cases.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    case: { type: "string", multiple: true },
    hybrid: { type: "boolean", default: false },
    local: { type: "boolean", default: false },
  },
});
if (!values.out) throw new Error("--out <dir> is required.");
const unknown = values.case?.filter((id) => !CASES.some((c) => c.id === id)) ?? [];
if (unknown.length > 0) throw new Error(`No case named ${unknown.join(", ")}.`);
const cases = values.case ? CASES.filter((c) => values.case?.includes(c.id)) : CASES;
if (values.hybrid && values.local) throw new Error("--hybrid or --local, not both.");
const run: Run = values.hybrid ? "hybrid" : values.local ? "local" : "keyword";
const model = run === "local" ? LOCAL_MODEL : EMBED_MODEL;

// Texts per embedding call, as the jobs consumer sends them.
const BATCH = 100;

/**
 * Workers AI over its REST API: the model the record embeds with, on the account's own token, each text as a chunk or
 * a question (`embedText`), as the jobs consumer and the record send them.
 */
async function cloud(as: "document" | "query", texts: readonly string[]): Promise<number[][]> {
  const account = process.env["CLOUDFLARE_ACCOUNT_ID"];
  const token = process.env["CLOUDFLARE_API_TOKEN"];
  if (!account || !token)
    throw new Error("--hybrid needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN (Doppler dev has both).");
  const vectors: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${EMBED_MODEL}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ input: texts.slice(i, i + BATCH).map((text) => embedText(as, text)) }),
      },
    );
    if (!response.ok) throw new Error(`${EMBED_MODEL}: ${response.status} ${await response.text()}`);
    const { result } = (await response.json()) as { result: { data: { embedding: number[] }[] } };
    vectors.push(...result.data.map(({ embedding }) => embedding));
  }
  if (vectors.length !== texts.length) throw new Error(`${EMBED_MODEL} returned ${vectors.length} vectors`);
  return vectors;
}

/**
 * The laptop's model, downloaded into the CLI's data folder (as `brainiac daemon run` does) if it isn't there yet,
 * and run as the CLI runs it: ONNX Runtime's WebAssembly build, on one thread.
 */
async function laptop(): Promise<Embedder> {
  const dir = modelDir(configDir());
  await download(dir);
  const wasm = createRequire(join(import.meta.dirname, "../../apps/cli/package.json")).resolve(
    "onnxruntime-web/ort-wasm-simd-threaded.wasm",
  );
  return openModel(dir, readFileSync(wasm));
}

let local: Promise<Embedder> | undefined;

/** Each text as a chunk or a question (`embedText`), by the run's model. */
async function embed(as: "document" | "query", texts: readonly string[]): Promise<number[][]> {
  if (run !== "local") return cloud(as, texts);
  local ??= laptop();
  return (await local).embed(texts.map((text) => embedText(as, text)));
}

/**
 * Re-indexes every note and file page with its chunks' vectors, of the header and text together, as the jobs
 * consumer embeds. A local run embeds the notes only, as a laptop does: its copy holds no file's pages, so they stay
 * found by their words alone.
 */
async function embedRecord(sql: Sql) {
  const notes = listNotes(sql).map((note) => ({ owner: note.id, rev: note.rev, chunks: chunkNote(note) }));
  const pages = Map.groupBy(
    sql.all<ChunkInput & { owner: string; rev: number }>(
      `SELECT noteId AS owner, rev, family, fileSha, page, header, text FROM chunks
       WHERE noteId LIKE 'file:%' ORDER BY id`,
    ),
    (chunk) => chunk.owner,
  );
  const owners = [
    ...notes,
    ...(run === "local"
      ? []
      : [...pages].map(([owner, chunks]) => ({ owner, rev: chunks[0]?.rev ?? 0, chunks }))),
  ];
  const vectors = await embed(
    "document",
    owners.flatMap(({ chunks }) => chunks.map((c) => `${c.header}\n${c.text}`)),
  );
  let at = 0;
  for (const { owner, rev, chunks } of owners)
    putChunks(
      sql,
      owner,
      rev,
      chunks.map(({ family, fileSha, page, header, text }) => ({
        family,
        header,
        text,
        ...(fileSha && { fileSha, page }),
        vector: quantize(vectors[at++] ?? []),
      })),
      model,
    );
}

const { sql } = fixtureRecord(RECORD);
addFiles(sql, Date.now());
// The person's own Claude: it may read everything, sensitive notes included.
const reader = connection(sql, "read", true).connection;
const asked = cases.flatMap((c) => ROUTES.map((route) => ({ c, route, words: callFor(c, route)?.words })));
const questions = [...new Set(asked.flatMap(({ words }) => (words ? [words] : [])))];
const vectorOf = new Map<string, number[]>();
if (run !== "keyword") {
  await embedRecord(sql);
  const embedded = [
    ...new Set(
      asked.flatMap(({ route, words }) => (modeOf(run, route) === "hybrid" && words ? [words] : [])),
    ),
  ];
  (await embed("query", embedded)).forEach((vector, i) => vectorOf.set(embedded[i] ?? "", vector));
}

const retrieved = asked.flatMap(({ c, route, words }) => {
  const vector = modeOf(run, route) === "hybrid" && words !== undefined ? vectorOf.get(words) : undefined;
  const got = retrieve(sql, reader, c, route, vector, vector && model);
  if (!got) return [];
  // A route that fell back to keywords would score a hybrid run on the wrong ranking.
  if (route !== "query" && got.mode !== modeOf(run, route))
    throw new Error(`${c.id} ${route}: answered in ${got.mode} mode, not ${modeOf(run, route)}`);
  return [got];
});

const measured = ROUTES.map((route) => ({ route, ...byKind(cases, retrieved, route) }));
// A run of some cases only (`--case`) measures them, and is held to no gate.
const gates = values.case ? [] : gatesOf(cases, retrieved, run);
const ok = gates.every((g) => g.ok);
const rate = (found: number, of: number) => (of === 0 ? "-" : `${(found / of).toFixed(2)} (${found}/${of})`);
const missed = retrieved.flatMap((r) => {
  const c = cases.find((each) => each.id === r.case);
  const lost = c?.answers.filter((path) => !r.paths.slice(0, K).includes(path)) ?? [];
  return c && lost.length > 0 ? [`| ${r.case} | ${c.kind} | ${r.route} | ${lost.join(", ")} |`] : [];
});

mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, "results.ndjson"), retrieved.map((r) => JSON.stringify(r)).join("\n") + "\n");
writeFileSync(
  join(values.out, "summary.md"),
  [
    `# retrieval (${run}): ${ok ? "pass" : "FAIL"}`,
    "",
    `- ${cases.length} golden questions over the fixture record (${listNotes(sql).length} notes), the first ${K} notes each route shows.`,
    run === "hybrid"
      ? `- Hybrid: the record and ${questions.length} questions embedded with ${EMBED_MODEL} on Workers AI; no other model.`
      : run === "local"
        ? `- Local: the record and the questions search asks embedded with ${LOCAL_MODEL} on this computer, as a laptop searches offline; ask, which refuses offline, keyword-only.`
        : "- Keyword-only, as a laptop's copy answers offline before its notes are embedded: no model is called.",
    "",
    "Recall@8, over all the cases a route ran and by how a case's words relate to its notes:",
    "",
    "| route | cases | all | control | partial | variant | guard | citation precision |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...measured.map(
      ({ route, all, kinds }) =>
        `| ${route} | ${all.cases} | ${rate(all.found, all.of)} | ${kinds.map((k) => rate(k.found, k.of)).join(" | ")} | ${rate(all.found, all.cited)} |`,
    ),
    ...(missed.length > 0
      ? [
          "",
          "## Missed",
          "",
          "| case | kind | route | answering notes not in the first 8 |",
          "| --- | --- | --- | --- |",
          ...missed,
        ]
      : []),
    "",
    "## Release gates",
    "",
    ...(gates.length > 0 ? gateTable(gates) : ["None: a run of chosen cases measures them only."]),
  ].join("\n") + "\n",
);
console.log(`${ok ? "pass" : "FAIL"} (${run}). Summary in ${join(values.out, "summary.md")}.`);
if (!ok) process.exitCode = 1;
