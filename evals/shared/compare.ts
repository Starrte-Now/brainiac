// Compare two live agent-search or mcp-tool-use runs. Use the model the harness actually reported.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Row } from "./cli.ts";

export function compare(before: ReadonlyArray<Row>, after: ReadonlyArray<Row>) {
  const rows = [...before, ...after];
  const model = rows[0]?.model;
  if (!model || rows.some((r) => r.model !== model))
    throw new Error("Need the same model version on both sides.");
  const old = Map.groupBy(before, (r) => r.case);
  const current = Map.groupBy(after, (r) => r.case);
  const lines = [
    `# Live comparison (${model})`,
    "",
    "| case | run | Brainiac calls | Brainiac reply chars | ms | complete | citations | passing |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  let oldChars = 0,
    newChars = 0;
  const regressions = [];
  const misses: Array<string> = [];
  for (const id of new Set(rows.map((r) => r.case))) {
    const baseline = old.get(id);
    const candidate = current.get(id);
    if (!baseline || !candidate) throw new Error(`Unpaired case ${id}`);
    const expectedPerSample = baseline[0]?.cites?.of;
    const measure = (samples: ReadonlyArray<Row>, label: string) => {
      let calls = 0,
        chars = 0,
        ms = 0,
        cited = 0,
        expected = 0;
      for (const r of samples) {
        if (
          r.calls === undefined ||
          r.bytes === undefined ||
          r.elapsedMs === undefined ||
          r.cites?.of !== expectedPerSample
        )
          throw new Error(`Incompatible traces for ${id}`);
        if (!r.ok) misses.push(`- ${id} (${label}, sample ${r.sample}) ${r.why ?? "failed"}`);
        calls += r.calls;
        chars += r.bytes;
        ms += r.elapsedMs;
        if (r.cites) {
          expected += r.cites.of;
          cited += r.cites.of - r.cites.missing.length;
        }
      }
      const complete = samples.filter((r) => r.complete ?? r.ok).length;
      const passed = samples.filter((r) => r.ok).length;
      const n = samples.length;
      lines.push(
        `| ${id} | ${label} | ${calls} | ${chars} | ${ms} | ${complete}/${n} | ${expected ? `${cited}/${expected}` : "-"} | ${passed}/${n} |`,
      );
      // Disagreements add a third sample. Give each task equal weight regardless.
      return { rate: passed / n, chars: chars / n };
    };
    const a = measure(baseline, "baseline");
    const b = measure(candidate, "candidate");
    oldChars += a.chars;
    newChars += b.chars;
    if (b.rate < a.rate) regressions.push(id);
  }
  lines.push(
    "",
    `Brainiac reply characters saved (mean per sample across tasks): ${oldChars ? ((1 - newChars / oldChars) * 100).toFixed(1) + "%" : "unavailable"}.`,
    `Lower pass rate: ${regressions.join(", ") || "none"}.`,
  );
  if (misses.length) lines.push("", "## Misses", "", ...misses);
  return lines.join("\n");
}

const read = (dir: string): Array<Row> =>
  readFileSync(join(dir, "results.ndjson"), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
if (import.meta.main) {
  const [before, after] = process.argv.slice(2);
  if (!before || !after)
    throw new Error("Usage: node evals/shared/compare.ts <baseline-dir> <candidate-dir>");
  console.log(compare(read(before), read(after)));
}
