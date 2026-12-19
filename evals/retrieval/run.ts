// The retrieval eval (evals/retrieval/README.md): asks every golden question of the fixture record through each
// route an agent uses (query, search, ask context), as the person's own Claude, and scores the notes that come back.
// Keyword-only by default, as a laptop's copy answers before its notes are embedded; `--hybrid` embeds the record
// and each question with the cloud's own model first, so search ranks by words and meaning as the record does;
// `--local` does the same with the laptop's own model (apps/cli/src/model.ts), as a laptop answers offline.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { EMBED_MODEL, embedText, listNotes } from "../../packages/base/src/index.ts";
import { configDir } from "../../apps/cli/src/config.ts";
import { download, LOCAL_MODEL, modelDir, openModel } from "../../apps/cli/src/model.ts";
import type { Embedder } from "../../apps/cli/src/model.ts";
import { cloud, embedRecord } from "../shared/embed.ts";
import type { Embed } from "../shared/embed.ts";
import { gateTable } from "../shared/gates.ts";
import { connection, fixtureRecord } from "../shared/world.ts";
import {
  addFiles,
  byKind,
  whole,
  callFor,
  CASES,
  gates as gatesOf,
  K,
  modeOf,
  RECORD,
  replay,
  retrieve,
  ROUTES,
} from "./cases.ts";
import type { Run } from "./cases.ts";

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
const embed: Embed = async (as, texts) => {
  if (run !== "local") return cloud(as, texts);
  local ??= laptop();
  return (await local).embed(texts.map((text) => embedText(as, text)));
};

const { sql } = fixtureRecord(RECORD);
if (run !== "local") addFiles(sql, Date.now());
// The person's own Claude: it may read everything, sensitive notes included.
const reader = connection(sql, "read", true).connection;
const asked = cases.flatMap((c) => ROUTES.map((route) => ({ c, route, words: callFor(c, route)?.words })));
const questions = [...new Set(asked.flatMap(({ words }) => (words ? [words] : [])))];
const vectorOf = new Map<string, Array<number>>();
if (run !== "keyword") {
  await embedRecord(sql, embed, model);
  const embedded = [
    ...new Set(
      asked.flatMap(({ route, words }) => (modeOf(run, route) === "hybrid" && words ? [words] : [])),
    ),
  ];
  (await embed("query", embedded)).forEach((vector, i) => vectorOf.set(embedded[i] ?? "", vector));
}

const retrieved = asked.flatMap(({ c, route, words }) => {
  const vector = modeOf(run, route) === "hybrid" && words !== undefined ? vectorOf.get(words) : undefined;
  const got = retrieve(sql, reader, c, route, vector && { vector, model, whole: run === "local" });
  if (!got) return [];
  // A route that fell back to keywords would score a hybrid run on the wrong ranking.
  if (route !== "query" && got.mode !== modeOf(run, route))
    throw new Error(`${c.id} ${route}: answered in ${got.mode} mode, not ${modeOf(run, route)}`);
  return [got];
});

// The same questions as an agent sends them, with no limit: what it actually reads.
const DEFAULT_ROUTES = ["search", "ask"] as const;
const asSent = cases.flatMap((c) =>
  DEFAULT_ROUTES.flatMap((route) => {
    const words = callFor(c, route)?.words;
    const vector = modeOf(run, route) === "hybrid" && words !== undefined ? vectorOf.get(words) : undefined;
    const got = retrieve(
      sql,
      reader,
      c,
      route,
      vector && { vector, model, whole: run === "local" },
      "default",
    );
    return got ? [got] : [];
  }),
);
const sent = DEFAULT_ROUTES.map((route) => whole(cases, asSent, route));

const paired = replay(cases, retrieved);
const measured = ROUTES.map((route) => ({ route, ...byKind(cases, retrieved, route) }));
// A run of some cases only (`--case`) measures them, and is held to no gate.
const gates = values.case ? [] : gatesOf(cases, retrieved, run, asSent);
const ok = gates.every((g) => g.ok);
const rate = (found: number, of: number) => (of === 0 ? "-" : `${(found / of).toFixed(2)} (${found}/${of})`);
const missed = retrieved.flatMap((r) => {
  const c = cases.find((each) => each.id === r.case);
  const lost = c?.answers.filter((path) => !r.paths.slice(0, K).includes(path)) ?? [];
  return c && lost.length > 0 ? [`| ${r.case} | ${c.kind} | ${r.route} | ${lost.join(", ")} |`] : [];
});

mkdirSync(values.out, { recursive: true });
writeFileSync(join(values.out, "results.ndjson"), retrieved.map((r) => JSON.stringify(r)).join("\n") + "\n");
writeFileSync(join(values.out, "as-sent.ndjson"), asSent.map((r) => JSON.stringify(r)).join("\n") + "\n");
writeFileSync(
  join(values.out, "summary.md"),
  [
    `# retrieval (${run}): ${ok ? "pass" : "FAIL"}`,
    "",
    `- ${cases.length} golden questions over the fixture record (${listNotes(sql).length} notes), the first ${K} notes each route shows.`,
    run === "hybrid"
      ? `- Hybrid: the record and ${questions.length} questions embedded with ${EMBED_MODEL} on Workers AI; no other model.`
      : run === "local"
        ? `- Local: the record and the questions search asks embedded with ${LOCAL_MODEL} on this computer, with offline coverage enforced and upload pages absent. Ask runs only as a keyword comparator.`
        : "- Keyword-only, as a laptop's copy answers offline before its notes are embedded: no model is called.",
    "",
    "## Paired replay",
    "",
    "One call per question on the same read connection with sensitive access. The supplied route uses the fixture query where available. No agent chose it.",
    "",
    "| route | queries | searches | distinct hits@8 | complete@8 | total reply chars |",
    "| --- | --- | --- | --- | --- | --- |",
    ...Object.entries(paired).map(
      ([name, r]) =>
        `| ${name} | ${r.queries} | ${r.searches} | ${rate(r.found, r.of)} | ${rate(r.complete, r.questions)} | ${r.chars} |`,
    ),
    "",
    "Uploads are scored separately by search. The original release gates below retain their own denominators.",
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
    "## As an agent sends it",
    "",
    "The same questions at the tool's default limit, scored on everything the answer shows: the answering notes",
    "found anywhere in it, the share of what it shows that answers, and its size (four characters are about a token).",
    "",
    "| route | cases | notes shown per call | characters per call | recall | precision |",
    "| --- | --- | --- | --- | --- | --- |",
    ...sent.map(
      (s) =>
        `| ${s.route} | ${s.cases} | ${s.cases === 0 ? "-" : (s.shown / s.cases).toFixed(1)} | ${s.cases === 0 ? "-" : Math.round(s.chars / s.cases)} | ${rate(s.found, s.of)} | ${rate(s.found, s.shown)} |`,
    ),
    "",
    "## Release gates",
    "",
    ...(gates.length > 0 ? gateTable(gates) : ["None: a run of chosen cases measures them only."]),
  ].join("\n") + "\n",
);
console.log(`${ok ? "pass" : "FAIL"} (${run}). Summary in ${join(values.out, "summary.md")}.`);
if (!ok) process.exitCode = 1;
