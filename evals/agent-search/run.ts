// The agent-search eval (evals/agent-search/README.md): asks the larger fixture record a person's question in a real
// headless run of the model asked for, with only Brainiac's tools and the agent skill, and checks the answer names
// everything that answers it. Search ranks as the cloud's does: the record and each question embedded with the
// record's model on Workers AI.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { EMBED_MODEL } from "../../packages/base/src/index.ts";
import { addFiles, RECORD } from "../retrieval/cases.ts";
import { context, dryRun, flags, readBaseline, report } from "../shared/cli.ts";
import type { Row } from "../shared/cli.ts";
import { cloud, embedRecord } from "../shared/embed.ts";
import { installed, isCodex, run } from "../shared/runners.ts";
import { sampled } from "../shared/sampling.ts";
import { connection, fixtureRecord, serve, SKILL } from "../shared/world.ts";
import { blame, citations, CASES, gates, grade, unchecked } from "./cases.ts";

// Keep the original release suite stable. Request route-free comparisons explicitly with --case.
const options = flags(
  CASES,
  CASES.filter((c) => !c.evidence),
);

if (options.context) {
  context({
    "SKILL.md": SKILL,
    ...Object.fromEntries(options.cases.map((c) => [`question ${c.id}`, c.question])),
  });
  process.exit(0);
}
if (options.dryRun) {
  for (const c of options.cases) {
    console.log(`${c.id} (${c.kind}):`);
    dryRun({
      prompt: c.question,
      model: options.model,
      mcp: { url: "http://127.0.0.1:<port>/mcp", token: "<token>" },
      system: options.noSkill ? "" : SKILL,
    });
  }
  console.log(`${options.samples} samples each, a 3rd when they disagree.`);
  process.exit(0);
}
const bin = isCodex(options.model) ? "codex" : "claude";
if (!installed(bin)) throw new Error(`The agent-search eval runs ${bin}: it must be on PATH and signed in.`);

mkdirSync(options.out, { recursive: true });
const { sql } = fixtureRecord(RECORD);
addFiles(sql, Date.now());
await embedRecord(sql, cloud, EMBED_MODEL);
// Each sample's calls, as the record's telemetry sees them, with what each search showed: the fixture's notes, never
// a person's, so the log names them.
const traced: Array<Record<string, unknown>> = [];
const titleOf = (id: string) =>
  sql.all<{ path: string }>("SELECT path FROM notes WHERE id = ?", id)[0]?.path ?? id;
const mcp = await serve(
  sql,
  new Map(),
  {
    embed: async (question) => (await cloud("query", [question]))[0] ?? [],
    model: EMBED_MODEL,
  },
  ({ name, args, observed }) =>
    traced.push({
      tool: name,
      args,
      observed: observed.map((event) =>
        event.kind === "search"
          ? {
              ...event.results.trace,
              mode: event.results.mode,
              hits: event.results.hits.map((hit) =>
                "noteId" in hit
                  ? `${titleOf(hit.noteId)} (${hit.matched})`
                  : `file p${hit.page} (${hit.matched})`,
              ),
            }
          : event,
      ),
    }),
);
const rows: Array<Row> = [];
try {
  for (const c of options.cases)
    rows.push(
      ...(await sampled(options.samples, c.kind === "fact" && !!c.evidence, async (sample) => {
        traced.length = 0;
        // The person's own Claude: it may read everything, sensitive notes included. A connection per sample, so one
        // sample's calls never read as following up another's search.
        const reader = connection(sql, "read", true);
        const start = performance.now();
        const done = await run({
          prompt: c.question,
          model: options.model,
          mcp: { url: mcp.url, token: reader.token },
          system: options.noSkill ? "" : SKILL,
        });
        const elapsedMs = Math.round(performance.now() - start);
        const incomplete = grade(c, done.text);
        const brainiac = done.calls.filter((call) => call.tool.startsWith("mcp__brainiac__"));
        const cites = citations(c, done.text, brainiac);
        const loose = cites && unchecked(done.text, brainiac);
        const failed =
          [
            incomplete,
            cites?.missing.length ? `missing citations ${cites.missing.join(", ")}` : undefined,
            loose?.length ? `unchecked numbers or dates ${loose.join(", ")}` : undefined,
          ]
            .filter(Boolean)
            .join("; ") || undefined;
        const lost = blame(
          c,
          done.text,
          brainiac.map((call) => JSON.stringify(call.result ?? "")).join("\n"),
        );
        console.log(
          `${failed === undefined ? "pass" : "FAIL"} ${c.id} (sample ${sample})${failed ? `: ${failed}` : ""}` +
            (lost.unseen.length > 0 ? `; never in a tool answer: ${lost.unseen.join(", ")}` : "") +
            (lost.dropped.length > 0 ? `; read but left out: ${lost.dropped.join(", ")}` : ""),
        );
        const base = join(options.out, `${c.id}-${sample}`);
        writeFileSync(`${base}.ndjson`, done.events.map((e) => JSON.stringify(e)).join("\n"));
        writeFileSync(`${base}-searches.ndjson`, traced.map((t) => JSON.stringify(t)).join("\n"));
        writeFileSync(
          `${base}-said.txt`,
          `${done.text}\n\n---\n${brainiac.map((call) => `${call.tool} ${JSON.stringify(call.input)}`).join("\n")}\n`,
        );
        return {
          case: c.id,
          sample,
          ok: failed === undefined,
          ...(cites && { cites, complete: incomplete === undefined }),
          ...(failed && { why: failed }),
          model: done.model,
          usage: done.usage,
          ...(done.costUsd !== undefined && { costUsd: done.costUsd }),
          calls: brainiac.length,
          elapsedMs,
          ...(lost.unseen.length > 0 && { unseen: lost.unseen }),
          ...(lost.dropped.length > 0 && { dropped: lost.dropped }),
          bytes: brainiac.reduce((sum, call) => sum + JSON.stringify(call.result ?? "").length, 0),
        };
      })),
    );
} finally {
  mcp.close();
}

const passed = report(options.out, {
  name: "agent-search",
  model: options.model,
  samples: options.samples,
  cases: options.cases.map((c) => ({ ...c, strict: c.kind === "fact" && !!c.evidence })),
  rows,
  gates: gates(options.cases, rows),
  ...(options.baseline && { baseline: readBaseline(options.baseline) }),
});
if (!passed) process.exitCode = 1;
