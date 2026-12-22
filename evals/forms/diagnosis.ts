import { atLeast, FLOORS, noFailing } from "../shared/gates.ts";
import type { Gate } from "../shared/gates.ts";
import type { Cause, Graded, Verdict } from "./grade.ts";

/** One call as the record saw it: its own time, without the model or the network. */
export interface Timed {
  readonly tool: string;
  readonly args: unknown;
  readonly ok: boolean;
  readonly chars: number;
  readonly ms: number;
  readonly error?: string;
}

export interface Trial {
  readonly case: string;
  readonly difficulty: number;
  readonly sample: number;
  readonly fields: ReadonlyArray<Graded>;
  readonly calls: ReadonlyArray<Timed>;
  readonly elapsedMs: number;
}

const LOOK: Readonly<Record<Cause, string>> = {
  unseen: "The record holds it and no tool answer showed it. Look at search, `ask` and the map.",
  seen: "A tool answer showed it and the agent didn't use it. Look at the tool's message, the guide and the skill.",
  "made up": "The record doesn't hold it. Look at what the guide says about gaps.",
  "never saved":
    "An earlier session was given it and didn't save it. Look at filing: the schema, `create`, `inbox`, `photos`.",
};
const BAD: ReadonlySet<Verdict> = new Set<Verdict>(["wrong", "invented", "leaked"]);

const mean = (values: ReadonlyArray<number>) =>
  values.length === 0 ? 0 : values.reduce((sum, n) => sum + n, 0) / values.length;
const p95 = (values: ReadonlyArray<number>) =>
  values.toSorted((a, b) => a - b)[Math.max(0, Math.ceil(values.length * 0.95) - 1)] ?? 0;
const cell = (text: string) =>
  text
    .replaceAll("|", String.raw`\|`)
    .replaceAll("\n", " / ")
    .slice(0, 140);
const table = (head: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string | number>>) => [
  `| ${head.join(" | ")} |`,
  `|${" --- |".repeat(head.length)}`,
  ...rows.map((row) => `| ${row.join(" | ")} |`),
];

/** The tools a form took, in order, a run of one written once: `describe > ask x3 > query`. */
function pathOf(calls: ReadonlyArray<Timed>): string {
  const runs: Array<{ readonly tool: string; times: number }> = [];
  for (const { tool } of calls) {
    const last = runs.at(-1);
    if (last?.tool === tool) last.times++;
    else runs.push({ tool, times: 1 });
  }
  return runs.map(({ tool, times }) => (times > 1 ? `${tool} x${times}` : tool)).join(" > ");
}

export function gates(trials: ReadonlyArray<Trial>): Array<Gate> {
  const fields = trials.flatMap((trial) => trial.fields);
  return [
    atLeast(
      "fields right",
      FLOORS.formFields,
      fields.filter(({ verdict }) => verdict === "right").length,
      fields.length,
    ),
    noFailing(
      "fields wrong, made up or leaked",
      fields.filter(({ verdict }) => BAD.has(verdict)).length,
      fields.length,
    ),
  ];
}

/** Each field that failed with its cause and where to look, then what the forms cost and where that went. */
export function diagnosis(
  trials: ReadonlyArray<Trial>,
  { hybrid, lost }: { readonly hybrid: boolean; readonly lost: ReadonlyArray<string> },
): string {
  const failed = trials.flatMap((trial) =>
    trial.fields
      .filter(({ verdict }) => verdict !== "right")
      .map((field) => ({ ...field, case: trial.case })),
  );
  const causes = Map.groupBy(failed, ({ cause, verdict }) => cause ?? verdict);
  const calls = trials.flatMap((trial) => trial.calls);
  const chars = calls.reduce((sum, call) => sum + call.chars, 0);
  const forms = [...Map.groupBy(trials, (trial) => trial.case)].toSorted(
    ([, a], [, b]) => (a[0]?.difficulty ?? 0) - (b[0]?.difficulty ?? 0),
  );
  const count = (own: ReadonlyArray<Trial>, of: (field: Graded) => boolean) =>
    own.flatMap(({ fields }) => fields).filter(of).length;
  return [
    "# Forms: what went wrong and why",
    "",
    `Search ranked ${hybrid ? "by words and meaning, as the cloud does" : "by words alone"}.`,
    ...(lost.length > 0
      ? ["", "Runs that never finished, so nothing below counts them:", "", ...lost.map((why) => `- ${why}`)]
      : []),
    "",
    "## Forms",
    "",
    ...table(
      ["form", "difficulty", "right", "missed", "wrong", "calls", "answer characters", "seconds", "paths"],
      forms.map(([id, own]) => [
        id,
        own[0]?.difficulty ?? 0,
        `${count(own, ({ verdict }) => verdict === "right")}/${count(own, () => true)}`,
        count(own, ({ verdict }) => verdict === "missed"),
        count(own, ({ verdict }) => BAD.has(verdict)),
        mean(own.map((trial) => trial.calls.length)).toFixed(1),
        Math.round(mean(own.map((trial) => trial.calls.reduce((sum, call) => sum + call.chars, 0)))),
        Math.round(mean(own.map((trial) => trial.elapsedMs)) / 1000),
        cell([...new Set(own.map((trial) => pathOf(trial.calls)))].join("; ")),
      ]),
    ),
    "",
    "## Causes",
    "",
    ...(failed.length === 0 ? ["Every field was right."] : []),
    ...[...causes].flatMap(([cause, own]) => [
      `### ${cause}: ${own.length}`,
      "",
      ...(Object.hasOwn(LOOK, cause)
        ? [Object.entries(LOOK).find(([name]) => name === cause)?.[1] ?? "", ""]
        : []),
      ...table(
        ["form", "field", "times", "how", "it wrote"],
        [...Map.groupBy(own, (field) => `${field.case} ${field.field} ${field.why}`).values()].map((same) => [
          same[0]?.case ?? "",
          same[0]?.field ?? "",
          same.length,
          cell(`${same[0]?.verdict}: ${same[0]?.why ?? ""}`),
          cell(same[0]?.got ?? ""),
        ]),
      ),
      "",
    ]),
    "## Tools",
    "",
    ...table(
      ["tool", "calls", "refused", "share of characters", "characters a call", "ms p95"],
      [...Map.groupBy(calls, ({ tool }) => tool)]
        .map(([tool, own]) => ({ tool, own, sum: own.reduce((all, call) => all + call.chars, 0) }))
        .toSorted((a, b) => b.sum - a.sum)
        .map(({ tool, own, sum }) => [
          tool,
          own.length,
          own.filter(({ ok }) => !ok).length,
          `${Math.round((sum / Math.max(chars, 1)) * 100)}%`,
          Math.round(sum / own.length),
          p95(own.map(({ ms }) => ms)).toFixed(1),
        ]),
    ),
    "",
    ...(calls.some(({ ok }) => !ok)
      ? [
          "Refused calls:",
          "",
          ...new Set(
            calls.flatMap(({ tool, error }) => (error === undefined ? [] : [`- ${tool}: ${cell(error)}`])),
          ),
          "",
        ]
      : []),
  ].join("\n");
}
