import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { EMBED_MODEL, getNoteByPath } from "../../packages/base/src/index.ts";
import { fieldsOf } from "../../packages/base/src/notes.ts";
import { RECORD as STUDENT } from "../retrieval/cases.ts";
import { cloud, embedRecord } from "../shared/embed.ts";
import { gateTable } from "../shared/gates.ts";
import { installed, isCodex, run } from "../shared/runners.ts";
import { fixtureRecord, serve, SKILL } from "../shared/world.ts";
import { CASES, gates, grade, RECORD, shown, stage } from "./cases.ts";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    case: { type: "string", multiple: true },
    hybrid: { type: "boolean", default: false },
    model: { type: "string", multiple: true },
  },
});
if (!values.out) throw new Error("Pass --out, a folder for the results.");
const cases = CASES.filter((c) => !values.case || values.case.includes(c.id));
const models = values.model ?? [];
for (const bin of new Set(models.map((model) => (isCodex(model) ? "codex" : "claude"))))
  if (!installed(bin)) throw new Error(`${bin} must be on PATH and signed in.`);
mkdirSync(values.out, { recursive: true });

const ASKING = "Say which note each part of your answer is from.";
const meaning = values.hybrid
  ? { embed: async (question: string) => (await cloud("query", [question]))[0] ?? [], model: EMBED_MODEL }
  : undefined;
const mode = meaning ? "hybrid" : "keyword";
const evidence = [];
const answers: Array<{
  readonly case: string;
  readonly kind: string;
  readonly heldOut: boolean;
  readonly model: string;
  readonly ok: boolean;
  readonly why?: string;
  readonly calls: number;
  readonly chars: number;
  readonly language: string;
  readonly elapsedMs: number;
}> = [];
for (const c of cases) {
  const { sql } = fixtureRecord(STUDENT, RECORD);
  const reader = stage(sql, c);
  if (meaning) await embedRecord(sql, cloud, EMBED_MODEL);
  const vector = await meaning?.embed(c.question);
  const { found, leaked } = shown(sql, c, reader.connection, vector && { vector, model: EMBED_MODEL });
  evidence.push({
    case: c.id,
    workflow: c.workflow,
    kind: c.kind,
    language: c.language,
    mode,
    found,
    leaked: leaked.length,
  });
  const note = c.note === undefined ? undefined : getNoteByPath(sql, c.note);
  const title = note && fieldsOf(note)["title"];
  for (const model of models) {
    const mcp = await serve(sql, new Map(), meaning);
    const start = performance.now();
    try {
      const done = await run({
        prompt: `${c.question} ${ASKING}`,
        model,
        mcp: { url: mcp.url, token: reader.token },
        system: SKILL,
      });
      const why = grade(c, done.text, note?.id, typeof title === "string" ? title : undefined);
      const calls = done.calls.filter((call) => call.tool.startsWith("mcp__kipi__"));
      console.log(`${why === undefined ? "pass" : "FAIL"} ${c.id} (${done.model})${why ? `: ${why}` : ""}`);
      writeFileSync(join(values.out, `${c.id}-${model}.txt`), `${done.text}\n`);
      answers.push({
        case: c.id,
        kind: c.kind,
        language: c.language,
        heldOut: c.heldOut === true,
        model: done.model,
        ok: why === undefined,
        ...(why && { why }),
        calls: calls.length,
        chars: calls.reduce((all, call) => all + JSON.stringify(call.result ?? "").length, 0),
        elapsedMs: Math.round(performance.now() - start),
      });
    } finally {
      mcp.close();
    }
  }
}

const rate = (all: ReadonlyArray<{ readonly ok: boolean }>) =>
  all.length === 0 ? "-" : `${all.filter((row) => row.ok).length}/${all.length}`;
const median = (all: ReadonlyArray<number>) => all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)] ?? 0;
const answerable = ["answer", "changed"];
const checks = gates(evidence, mode);
const found = evidence.map((row) => ({ ...row, ok: row.found }));
const lines = [
  `# everyday (${mode}${models.length > 0 ? `, ${models.join(", ")}` : ", no model"})`,
  "",
  ...gateTable(checks),
  "",
  "## The note is in one ask (scripted, no model answers)",
  "",
  `| | en | bn | mixed |\n| --- | --- | --- | --- |`,
  ...answerable.map(
    (kind) =>
      `| ${kind} | ${["en", "bn", "mixed"].map((language) => rate(found.filter((row) => row.kind === kind && row.language === language))).join(" | ")} |`,
  ),
  ...(models.length === 0
    ? []
    : [
        "",
        "## Answers right, complete and sourced (live models)",
        "",
        "| model | answer | changed | missing | unshared | held out | calls, median | chars, median |\n| --- | --- | --- | --- | --- | --- | --- | --- |",
        ...models.map((model) => {
          const mine = answers.filter((row) => row.model.startsWith(model) || row.model.includes(model));
          return `| ${model} | ${["answer", "changed", "missing", "unshared"].map((kind) => rate(mine.filter((row) => row.kind === kind))).join(" | ")} | ${rate(mine.filter((row) => row.heldOut))} | ${median(mine.map((row) => row.calls))} | ${median(mine.map((row) => row.chars))} |`;
        }),
        "",
        ...answers.filter((row) => !row.ok).map((row) => `- ${row.case} (${row.model}): ${row.why ?? ""}`),
      ]),
  "",
  ...found
    .filter((row) => answerable.includes(row.kind) && !row.ok)
    .map((row) => `- not in one ask: ${row.case}`),
];
writeFileSync(join(values.out, "summary.md"), `${lines.join("\n")}\n`);
writeFileSync(
  join(values.out, "results.ndjson"),
  [...evidence, ...answers].map((row) => JSON.stringify(row)).join("\n") + "\n",
);
console.log(`\n${lines.join("\n")}`);
if (checks.some((gate) => !gate.ok)) process.exitCode = 1;
