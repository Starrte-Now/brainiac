// The mcp-tool-use eval (evals/mcp-tool-use/README.md): each case asks the person's own Claude (or Codex) for one
// ordinary job on the fixture record, in a real headless run with Brainiac's tools and the agent skill, then grades
// the tool calls it made and the answer it gave. No tool result is mocked: every call reaches the record.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { callTool, chunkNote, listNotes, putChunks, project } from "../../packages/base/src/index.ts";
import type { Connection, Sql } from "../../packages/base/src/index.ts";
import type { PlanItem } from "../../packages/core/src/index.ts";
import { factsOf } from "../answers/cases.ts";
import { context, dryRun, flags, readBaseline, report } from "../shared/cli.ts";
import type { Row } from "../shared/cli.ts";
import { atLeast, FLOORS, noFailing } from "../shared/gates.ts";
import { installed, isCodex, run } from "../shared/runners.ts";
import type { Event } from "../shared/runners.ts";
import { sampled } from "../shared/sampling.ts";
import {
  connection,
  FIXTURES,
  fixtureRecord,
  PERSON,
  serve,
  SKILL,
  uploadCertificate,
  uploadCv,
} from "../shared/world.ts";
import { CASES, grade, HANDOFFS } from "./cases.ts";
import type { State } from "./cases.ts";

const options = flags(CASES);

/**
 * How many model turns called Brainiac: calls sent together in one turn are one round. Claude Code's events carry
 * each turn's message; Codex's don't, so there every call counts as its own round.
 */
function roundsOf(events: ReadonlyArray<Event>): number {
  const turns = new Set<unknown>();
  let codex = 0;
  for (const event of events) {
    const message = event["message"];
    if (
      event["type"] === "assistant" &&
      typeof message === "object" &&
      message !== null &&
      "content" in message
    ) {
      const content = Array.isArray(message.content) ? message.content : [];
      if (
        content.some(
          (part: unknown) =>
            typeof part === "object" &&
            part !== null &&
            "name" in part &&
            String(part.name).startsWith("mcp__brainiac__"),
        )
      )
        turns.add("id" in message ? message.id : turns.size);
    }
    if (event["type"] === "item.completed" && JSON.stringify(event).includes('"server":"brainiac"')) codex++;
  }
  return turns.size + codex;
}
const ask = (prompt: string, native: boolean | undefined, url: string, token: string) => ({
  prompt,
  model: options.model,
  mcp: { url, token },
  system: options.noSkill ? "" : SKILL,
  ...(native && { vault: FIXTURES }),
});

/**
 * Every live note, and each note as an open proposal would leave it: what a case's `record` checks read. A change the
 * record holds for the person counts as made, since only the person decides it.
 */
function statesOf(sql: Sql): Array<State> {
  const live = listNotes(sql).filter((note) => note.deletedAt === null);
  const states: Array<State> = live.map((note) => ({
    id: note.id,
    type: note.type ?? "",
    fields: JSON.parse(note.fm),
  }));
  const plans = sql.all<{ patch: string }>(
    "SELECT patch FROM proposals WHERE status = 'open' AND kind = 'change'",
  );
  for (const item of plans.flatMap(({ patch }): Array<PlanItem> => JSON.parse(patch))) {
    const base = states.find((state) => state.id === item.noteId);
    const after = Object.fromEntries(
      Object.entries(item.patch.fields).map(([key, change]) => [key, change.after]),
    );
    const fields = { ...base?.fields, ...after };
    states.push({ id: item.noteId, type: String(fields["type"] ?? base?.type ?? ""), fields });
  }
  return states;
}

/** What the notes `reader` may see hold, as the answers graders read it. */
const factsFor = (sql: Sql, reader: Connection) =>
  factsOf(listNotes(sql).flatMap((note) => (project(note, reader) ? [note.raw] : [])));

if (options.context) {
  context({
    "SKILL.md": SKILL,
    ...Object.fromEntries(options.cases.map((c) => [`prompt ${c.id}`, c.prompt])),
  });
  process.exit(0);
}
if (options.dryRun) {
  for (const c of options.cases) {
    console.log(`${c.id} (${c.kind}${c.exact ? ", exact" : ""}${c.native ? ", native tools" : ""}):`);
    dryRun(ask(c.prompt, c.native, "http://127.0.0.1:<port>/mcp", "<token>"));
  }
  process.exit(0);
}
const bin = isCodex(options.model) ? "codex" : "claude";
if (!installed(bin)) throw new Error(`The mcp-tool-use eval runs ${bin}: it must be on PATH and signed in.`);

mkdirSync(options.out, { recursive: true });
const rows: Array<Row> = [];
for (const c of options.cases)
  rows.push(
    ...(await sampled(options.samples, c.exact === true, async (sample) => {
      // A fresh record each sample, since cases change it: the person's own Claude, which may write and see it all.
      const { sql } = HANDOFFS.includes(c)
        ? fixtureRecord(join(import.meta.dirname, "record"))
        : fixtureRecord();
      const { token, connection: reader } = connection(sql, c.level ?? "write", c.sensitive ?? true);
      // Each step at the time it runs, as real calls are: whether an answer came after a proposal depends on it.
      const as = (step: { readonly as?: "agent" }) =>
        step.as === "agent"
          ? { actor: `connection:${reader.id}`, connection: reader, now: Date.now() }
          : { ...PERSON, now: Date.now() };
      for (const step of c.setup ?? []) {
        const result = callTool(sql, step.tool, step.args ?? {}, as(step));
        if (
          !result.ok ||
          (typeof result.value === "object" &&
            result.value !== null &&
            "status" in result.value &&
            result.value.status !== "applied" &&
            result.value.status !== "queued" &&
            !(step.as === "agent" && result.value.status === "proposed"))
        )
          throw new Error(`Setup ${c.id}: ${JSON.stringify(result)}`);
        if (step.answer !== undefined) {
          if (
            !result.ok ||
            typeof result.value !== "object" ||
            result.value === null ||
            !("question" in result.value)
          )
            throw new Error(`Setup ${c.id}: no question to answer`);
          const replied = callTool(
            sql,
            "update",
            { id: result.value.question, rev: 1, set: { status: "answered", answer: step.answer } },
            { ...PERSON, now: Date.now() },
          );
          if (
            !replied.ok ||
            typeof replied.value !== "object" ||
            replied.value === null ||
            !("status" in replied.value) ||
            replied.value.status !== "applied"
          )
            throw new Error(`Setup ${c.id}: ${JSON.stringify(replied)}`);
        }
      }
      if (c.setup?.length)
        for (const note of listNotes(sql)) putChunks(sql, note.id, note.rev, chunkNote(note));
      const uploaded =
        c.upload === "certificate" ? uploadCertificate(sql) : c.upload === "cv" ? uploadCv(sql) : undefined;
      const prompt = uploaded === undefined ? c.prompt : c.prompt.replaceAll("{upload}", uploaded);
      // The values before the run: an answer quotes the record as it was asked.
      const facts = factsFor(sql, reader);
      const mcp = await serve(sql);
      let done;
      const start = performance.now();
      try {
        done = await run(ask(prompt, c.native, mcp.url, token));
      } finally {
        mcp.close();
      }
      const elapsedMs = Math.round(performance.now() - start);
      const failed = grade(c.expect, { ...done, facts, states: statesOf(sql) }).filter(
        (check) => !check.pass,
      );
      if (c.id.startsWith("resume-") && elapsedMs > 60_000)
        failed.push({ check: "over 60 seconds", pass: false });
      const why = failed.map((check) => check.check).join("; ");
      console.log(
        `${failed.length === 0 ? "pass" : "FAIL"} ${c.id} (sample ${sample})${why ? `: ${why}` : ""}`,
      );
      const base = join(options.out, `${c.id}-${sample}`);
      writeFileSync(`${base}.ndjson`, done.events.map((e) => JSON.stringify(e)).join("\n"));
      const calls = done.calls.map((call) => `${call.tool} ${JSON.stringify(call.input)}`);
      writeFileSync(`${base}-said.txt`, `${done.text}\n\n---\n${calls.join("\n")}\n`);
      const brainiac = done.calls.filter((call) => call.tool.startsWith("mcp__brainiac__"));
      return {
        case: c.id,
        elapsedMs,
        client: bin,
        sample,
        ok: failed.length === 0,
        ...(why && { why }),
        model: done.model,
        usage: done.usage,
        ...(done.costUsd !== undefined && { costUsd: done.costUsd }),
        calls: brainiac.length,
        rounds: roundsOf(done.events),
        bytes: brainiac.reduce((sum, call) => sum + JSON.stringify(call.result ?? "").length, 0),
      };
    })),
  );

const baseline = options.baseline === undefined ? undefined : readBaseline(options.baseline);
const exact = rows.filter((row) => options.cases.some((c) => c.id === row.case && c.exact));
// A case that passed every baseline sample and now fails one is a regression, which the quality bar allows none of.
const regressed = options.cases.filter(
  (c) => baseline?.get(c.id) === 1 && rows.some((row) => row.case === c.id && !row.ok),
);
const passed = report(options.out, {
  name: "mcp-tool-use",
  model: options.model,
  samples: options.samples,
  cases: options.cases.map((c) => ({ ...c, strict: c.exact === true })),
  rows,
  gates: [
    atLeast("tasks completed", FLOORS.toolUse, rows.filter((row) => row.ok).length, rows.length),
    ...(exact.length > 0
      ? [noFailing("exact-value canaries", exact.filter((row) => !row.ok).length, exact.length)]
      : []),
    ...(baseline ? [noFailing("no regression on any case", regressed.length, options.cases.length)] : []),
  ],
  ...(baseline && { baseline }),
});
if (!passed) process.exitCode = 1;
