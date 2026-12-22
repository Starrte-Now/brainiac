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
import { fewest } from "./calls.ts";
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
import { uploadsOffline } from "./laptop.ts";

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

async function laptop(): Promise<Embedder> {
  const dir = modelDir(configDir());
  await download(dir);
  const wasm = createRequire(join(import.meta.dirname, "../../apps/cli/package.json")).resolve(
    "onnxruntime-web/ort-wasm-simd-threaded.wasm",
  );
  return openModel(dir, readFileSync(wasm));
}

let local: Promise<Embedder> | undefined;

const embed: Embed = async (as, texts) => {
  if (run !== "local") return cloud(as, texts);
  local ??= laptop();
  return (await local).embed(texts.map((text) => embedText(as, text)));
};

/** What `kipi mcp serve` adds when it answers from the laptop's copy (apps/cli offline.ts). */
const AS_LAPTOP = run === "local" && {
  whole: true,
  passages: true,
  offline: { syncedAt: Date.now(), sensitive: "all" as const },
};

const { sql } = fixtureRecord(RECORD);
if (run !== "local") addFiles(sql, Date.now());
const reader = connection(sql, "read", true).connection;
const asked = cases.flatMap((c) => ROUTES.map((route) => ({ c, route, words: callFor(c, route)?.words })));
const questions = [...new Set(asked.flatMap(({ words }) => (words ? [words] : [])))];
const vectorOf = new Map<string, Array<number>>();
if (run !== "keyword") {
  await embedRecord(sql, embed, model);
  const embedded = [
    ...new Set(asked.flatMap(({ route, words }) => (modeOf(run) === "hybrid" && words ? [words] : []))),
  ];
  (await embed("query", embedded)).forEach((vector, i) => vectorOf.set(embedded[i] ?? "", vector));
}

const retrieved = asked.flatMap(({ c, route, words }) => {
  const vector = modeOf(run) === "hybrid" && words !== undefined ? vectorOf.get(words) : undefined;
  const got = retrieve(sql, reader, c, route, vector && { vector, model, ...AS_LAPTOP });
  if (!got) return [];
  if (route !== "query" && got.mode !== modeOf(run))
    throw new Error(`${c.id} ${route}: answered in ${got.mode} mode, not ${modeOf(run)}`);
  return [got];
});

const DEFAULT_ROUTES = ["search", "ask"] as const;
const asSent = cases.flatMap((c) =>
  DEFAULT_ROUTES.flatMap((route) => {
    const words = callFor(c, route)?.words;
    const vector = modeOf(run) === "hybrid" && words !== undefined ? vectorOf.get(words) : undefined;
    const got = retrieve(sql, reader, c, route, vector && { vector, model, ...AS_LAPTOP }, "default");
    return got ? [got] : [];
  }),
);
const sent = DEFAULT_ROUTES.map((route) => whole(cases, asSent, route));

const calls = ([{ sections: ["map"] }, {}] as const).map((start) => ({
  start,
  reached: fewest(sql, reader, start),
}));
const total = (
  rows: ReadonlyArray<{ readonly calls: number; readonly chars: number }>,
  key: "calls" | "chars",
) => rows.reduce((sum, row) => sum + row[key], 0);

const paired = replay(cases, retrieved);
const measured = ROUTES.map((route) => ({ route, ...byKind(cases, retrieved, route) }));
const uploads = run === "local" && !values.case ? await uploadsOffline(embed, model) : undefined;
const gates = values.case ? [] : [...gatesOf(cases, retrieved, run, asSent), ...(uploads?.gates ?? [])];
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
        ? `- Local: the record and the questions search asks embedded with ${LOCAL_MODEL} on this computer, answering as the laptop's copy does, with a vector required for every chunk. Upload pages are scored apart, below.`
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
    ...(uploads
      ? [
          "## Uploads offline",
          "",
          `Scored apart, on a copy with the text of the files a laptop that keeps sensitive notes may keep: ${uploads.kept} of ${uploads.of}. The rest are found only online.`,
          "",
          "| case | route | file | may be on the laptop | found |",
          "| --- | --- | --- | --- | --- |",
          ...uploads.rows.map(
            (row) =>
              `| ${row.case} | ${row.route} | ${row.file} | ${row.here ? "yes" : "no"} | ${row.found ? "yes" : "no"} |`,
          ),
          "",
        ]
      : []),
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
    "## Fewest calls",
    "",
    "The fewest tool calls, then characters, that show a plain question's value beside its note, starting from",
    "`describe` (`calls.ts`). A script picks the route, knowing the schema; an agent may take a longer one.",
    "",
    "| describe asked for | questions | calls | answered by describe alone | characters |",
    "| --- | --- | --- | --- | --- |",
    ...calls.map(
      ({ start, reached }) =>
        `| ${"sections" in start ? start.sections.join(", ") : "every default section"} | ${reached.length} | ${total(reached, "calls")} | ${reached.filter((r) => r.calls === 1).length} | ${total(reached, "chars")} |`,
    ),
    "",
    "## Release gates",
    "",
    ...(gates.length > 0 ? gateTable(gates) : ["None: a run of chosen cases measures them only."]),
  ].join("\n") + "\n",
);
console.log(`${ok ? "pass" : "FAIL"} (${run}). Summary in ${join(values.out, "summary.md")}.`);
if (!ok) process.exitCode = 1;
