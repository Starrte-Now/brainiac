import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import * as Schema from "effect/Schema";

import { ASK_PASSAGES, TOOLS } from "../../packages/base/src/index.ts";
import { INSTRUCTIONS } from "../../packages/base/src/mcp.ts";
import { gateTable } from "./gates.ts";
import type { Gate } from "./gates.ts";
import { command, Usage } from "./runners.ts";
import type { Ask } from "./runners.ts";
import { passes } from "./sampling.ts";

export function flags<C extends { readonly id: string }>(all: ReadonlyArray<C>, defaults = all) {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string" },
      case: { type: "string", multiple: true },
      samples: { type: "string", default: "2" },
      baseline: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      context: { type: "boolean", default: false },
      "no-skill": { type: "boolean", default: false },
    },
  });
  if (!values.out) throw new Error("--out <dir> is required.");
  const unknown = values.case?.filter((id) => !all.some((c) => c.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`No case named ${unknown.join(", ")}.`);
  const samples = Number(values.samples);
  if (!Number.isInteger(samples) || samples < 1)
    throw new Error("--samples must be a whole number, 1 or more.");
  return {
    out: values.out,
    model: values.model,
    cases: values.case ? all.filter((c) => values.case?.includes(c.id)) : defaults,
    samples,
    baseline: values.baseline,
    dryRun: values["dry-run"],
    context: values.context,
    noSkill: values["no-skill"],
  };
}

const verdict = { case: Schema.String, ok: Schema.Boolean };
const Row = Schema.Struct({
  ...verdict,
  sample: Schema.Finite,
  why: Schema.optionalKey(Schema.String),
  model: Schema.String,
  usage: Usage,
  costUsd: Schema.optionalKey(Schema.Finite),
  calls: Schema.optionalKey(Schema.Finite),
  rounds: Schema.optionalKey(Schema.Finite),
  bytes: Schema.optionalKey(Schema.Finite),
  elapsedMs: Schema.optionalKey(Schema.Finite),
  complete: Schema.optionalKey(Schema.Boolean),
  fields: Schema.optionalKey(
    Schema.Struct({ of: Schema.Finite, right: Schema.Finite, wrong: Schema.Finite }),
  ),
  cites: Schema.optionalKey(Schema.Struct({ of: Schema.Finite, missing: Schema.Array(Schema.String) })),
  unseen: Schema.optionalKey(Schema.Array(Schema.String)),
  dropped: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type Row = typeof Row.Type;

const parseVerdict = Schema.decodeSync(Schema.fromJsonString(Schema.Struct(verdict)));
const parseRow = Schema.decodeSync(Schema.fromJsonString(Row));

const readLines = <T>(file: string, parse: (line: string) => T) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => parse(line));

export const readResults = (dir: string) => readLines(join(dir, "results.ndjson"), parseRow);

export function readBaseline(file: string): Map<string, number> {
  const rows = readLines(file, parseVerdict);
  return new Map(
    [...Map.groupBy(rows, (row) => row.case)].map(([id, mine]) => [
      id,
      mine.filter((row) => row.ok).length / mine.length,
    ]),
  );
}

const percent = (rate: number) => `${Math.round(rate * 100)}%`;

export const toolTexts = () => ({
  "MCP instructions": INSTRUCTIONS,
  ...Object.fromEntries(
    Object.entries(TOOLS).map(([name, tool]) => [
      `tool ${name}`,
      (name === "ask" ? ASK_PASSAGES : tool.description) + JSON.stringify(tool.input.toJsonSchema()),
    ]),
  ),
});

export function context(parts: Readonly<Record<string, string>>) {
  const all = { ...toolTexts(), ...parts };
  for (const [part, text] of Object.entries(all))
    console.log(`${part}: ${text.length} chars, ~${Math.ceil(text.length / 4)} tokens`);
  const chars = Object.values(all).reduce((sum, text) => sum + text.length, 0);
  console.log(`total: ${chars} chars, ~${Math.ceil(chars / 4)} tokens`);
}

export function dryRun(ask: Ask) {
  const system = `<SKILL.md, ${ask.system.length} chars>`;
  const { bin, args } = command({ ...ask, system });
  console.log(JSON.stringify([bin, ...args]));
}

export function report(
  out: string,
  run: {
    readonly name: string;
    readonly model: string | undefined;
    readonly samples: number;
    readonly cases: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly strict: boolean }>;
    readonly rows: ReadonlyArray<Row>;
    readonly gates?: ReadonlyArray<Gate>;
    readonly baseline?: ReadonlyMap<string, number>;
  },
) {
  const verdicts = run.cases.map((c) => {
    const mine = run.rows.filter((row) => row.case === c.id);
    const failing = mine.filter((row) => !row.ok).length;
    const was = run.baseline?.get(c.id);
    return {
      ...c,
      ran: mine.length,
      failing,
      ok: mine.length > 0 && passes(c.strict, failing, mine.length),
      was,
      regressed: was === 1 && failing > 0,
    };
  });
  const gates = run.gates ?? [];
  const ok = verdicts.every((v) => v.ok) && gates.every((g) => g.ok);
  const total = (key: keyof Usage) => run.rows.reduce((sum, row) => sum + row.usage[key], 0);
  const costs = run.rows.flatMap((row) => (row.costUsd === undefined ? [] : [row.costUsd]));
  const answered = [...new Set(run.rows.map((row) => row.model))].join(", ") || "none";
  const effort = run.rows.some((row) => row.calls !== undefined);
  const mean = (rows: ReadonlyArray<Row>, key: "calls" | "rounds" | "bytes") =>
    rows.length === 0
      ? 0
      : Math.round((rows.reduce((sum, row) => sum + (row[key] ?? 0), 0) / rows.length) * 10) / 10;
  writeFileSync(join(out, "results.ndjson"), run.rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  writeFileSync(
    join(out, "summary.md"),
    [
      `# ${run.name}: ${ok ? "pass" : "FAIL"}`,
      "",
      `- Model asked: ${run.model ?? "the harness's default"}. Answered by: ${answered}.`,
      `- ${run.samples} samples a case.`,
      `- Tokens: input ${total("input")}, output ${total("output")}, cache read ${total("cacheRead")}, cache write ${total("cacheWrite")}.`,
      costs.length === run.rows.length
        ? `- Cost $${costs.reduce((a, b) => a + b, 0).toFixed(2)}, as the harness reported it.`
        : "- Cost: not reported (Codex bills its sign-in's plan); the tokens above are the measure.",
      "",
      ...(effort
        ? [
            `- Per sample: ${mean(run.rows, "calls")} Kipi calls in ${mean(run.rows, "rounds")} rounds, ${mean(run.rows, "bytes")} characters of answers.`,
          ]
        : []),
      "",
      `| case | kind | strict | failing samples | verdict |${effort ? " calls | rounds | chars |" : ""}${run.baseline ? " baseline |" : ""}`,
      `| --- | --- | --- | --- | --- |${effort ? " --- | --- | --- |" : ""}${run.baseline ? " --- |" : ""}`,
      ...verdicts.map((v) => {
        const mine = run.rows.filter((row) => row.case === v.id);
        return (
          `| ${v.id} | ${v.kind} | ${v.strict ? "yes" : "no"} | ${v.failing}/${v.ran} | ${v.ok ? "pass" : "FAIL"} |` +
          (effort ? ` ${mean(mine, "calls")} | ${mean(mine, "rounds")} | ${mean(mine, "bytes")} |` : "") +
          (run.baseline
            ? ` ${v.was === undefined ? "new" : `${percent(v.was)}${v.regressed ? ", REGRESSED" : ""}`} |`
            : "")
        );
      }),
      ...(gates.length > 0 ? ["", "## Release gates", "", ...gateTable(gates)] : []),
    ].join("\n") + "\n",
  );
  console.log(`${ok ? "pass" : "FAIL"}. Summary in ${join(out, "summary.md")}.`);
  return ok;
}
