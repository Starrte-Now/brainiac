#!/usr/bin/env node
// `vp run latency --stage <stage>`: how long an agent waits, measured from outside as a client sees it, against a
// disposable account with made-up notes. Each wait is split into the record's own time, which the server reports,
// and everything else (network, TLS, the Worker's token check).
//   --stage   standalone, local, pr-<n>. Never prod: it writes
//   --rounds  how many times each is measured (default 30)
import { parseArgs } from "node:util";

import * as S from "effect/Schema";

import { mcpToken, seed, signInLink } from "./dev-auth.ts";

export interface Wait {
  readonly totalMs: number;
  /** What the server said the record took. Missing when it didn't say, and then it is reported as unknown. */
  readonly recordMs: number | undefined;
  readonly ok: boolean;
}

export type Send = (method: string, params: object) => Promise<Response>;

const Answer = S.decodeUnknownOption(S.Struct({ result: S.Struct({ isError: S.optionalKey(S.Boolean) }) }));

/** One request, timed until its whole answer has arrived. One that fails is counted, since leaving it out flatters. */
export async function timed(send: () => Promise<Response>, now = () => performance.now()): Promise<Wait> {
  const from = now();
  try {
    const res = await send();
    const text = await res.text();
    const line = text.split("\n").find((each) => each.startsWith("data:"));
    const answer = Answer(JSON.parse(line?.slice(5) ?? text));
    const said = /\brecord;dur=(\d+(?:\.\d+)?)/.exec(res.headers.get("server-timing") ?? "")?.[1];
    return {
      totalMs: now() - from,
      recordMs: said === undefined ? undefined : Number(said),
      ok: res.ok && answer._tag === "Some" && answer.value.result.isError !== true,
    };
  } catch {
    return { totalMs: now() - from, recordMs: undefined, ok: false };
  }
}

const rank = (sorted: ReadonlyArray<number>, share: number) =>
  sorted.length === 0 ? "-" : `${Math.round(sorted[Math.ceil(share * sorted.length) - 1] ?? 0)}`;
/** Under 20, a p95 is the slowest one by another name. */
const p95 = (sorted: ReadonlyArray<number>) => (sorted.length < 20 ? "too few" : rank(sorted, 0.95));

export function row(name: string, waits: ReadonlyArray<Wait>): string {
  const good = waits.filter((wait) => wait.ok);
  const of = (pick: (wait: Wait) => number | undefined) =>
    good
      .map(pick)
      .filter((ms) => ms !== undefined)
      .toSorted((a, b) => a - b);
  const [total, record] = [of((w) => w.totalMs), of((w) => w.recordMs)];
  const rest = of((w) => (w.recordMs === undefined ? undefined : w.totalMs - w.recordMs));
  const known = record.length === good.length ? "" : ` (known for ${record.length})`;
  return `| ${name} | ${good.length} | ${waits.length - good.length} | ${rank(total, 0.5)} | ${p95(total)} | ${rank(record, 0.5)}${known} | ${p95(record)} | ${rank(rest, 0.5)} | ${p95(rest)} |`;
}

const HEAD =
  "| ms | measured | failed | p50 | p95 | record's time, p50 | p95 | the rest, p50 | p95 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |";

async function main() {
  const { values } = parseArgs({
    options: { stage: { type: "string" }, rounds: { type: "string", default: "30" } },
  });
  const { stage } = values;
  if (!stage) throw new Error("Pass --stage, e.g. --stage standalone or --stage pr-12.");
  if (stage === "prod")
    throw new Error("This writes notes to a test account, so it never runs against prod.");
  const rounds = Number(values.rounds);
  const as = `wait-${Date.now().toString(36)}`;
  const { origin, token } = await signInLink(stage);
  await seed(origin, token, as);
  const { access_token: bearer } = await mcpToken(origin, token, as, { level: "write", hold: "0" });
  let id = 0;
  const send: Send = (method, params) =>
    fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
  const tool = (name: string, args: object) => () => send("tools/call", { name, arguments: args });
  const QUESTIONS = ["Where did I intern?", "What did the thesis measure?", "Which papers have I written?"];
  const ask = (i: number) => ({ mode: "context", question: `${QUESTIONS[i % QUESTIONS.length]} (${i})` });
  const session = {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "latency", version: "1" },
  };

  const waits: Record<string, Array<Wait>> = {};
  const note = (name: string, wait: Wait) => void (waits[name] ??= []).push(wait);
  note("the first call of this account", await timed(tool("describe", {})));
  for (let i = 0; i < rounds; i++) {
    note(
      "a new chat's first useful answer (initialize, then ask)",
      await timed(async () => {
        await (await send("initialize", session)).text();
        return tool("ask", ask(i))();
      }),
    );
    note("ask, a question not asked before", await timed(tool("ask", ask(i + rounds))));
    note("search", await timed(tool("search", { text: `internship ${i}` })));
    note("get a note by its path", await timed(tool("get", { paths: ["facts/roles/acme-intern-2025.md"] })));
    note(
      "save a note, then another client reads it",
      await timed(async () => {
        const path = `notes/wait-${i}.md`;
        await (await tool("create", { type: "Note", path, fields: { title: `Wait ${i}` } })()).text();
        return tool("get", { paths: [path] })();
      }),
    );
  }
  console.log(`${origin}, ${rounds} rounds, from this machine, one request at a time\n\n${HEAD}`);
  for (const [name, all] of Object.entries(waits)) console.log(row(name, all));
  console.log(
    "\nThe record's time is of the last request in a row. It includes embedding a question. What a model takes to write its answer is in none of these.",
  );
  if (
    Object.values(waits)
      .flat()
      .some((wait) => !wait.ok)
  )
    process.exitCode = 1;
}

if (import.meta.main)
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
