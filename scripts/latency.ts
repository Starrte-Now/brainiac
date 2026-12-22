#!/usr/bin/env node
// `vp run latency --stage <stage>`: how long an agent waits, measured from outside as a client sees it, against a
// disposable account with made-up notes. Each wait is split into the record's own time, which the server reports,
// and everything else (network, TLS, the Worker's token check).
//   --stage   standalone, local, pr-<n>. Never prod: it writes
//   --rounds  how many times each is measured (default 30)
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import * as S from "effect/Schema";

import { TIMING_HEADER } from "../packages/base/src/headers.ts";
import { cliToken, mcpToken, seed, signInLink } from "./dev-auth.ts";

export interface Wait {
  readonly totalMs: number;
  /** What the server said the record took. Missing when it didn't say, and then it is reported as unknown. */
  readonly recordMs: number | undefined;
  readonly ok: boolean;
  /** How the last answer searched: `hybrid`, or `keyword` when meaning took no part. They cost different things. */
  readonly mode?: string;
  /** Why it failed, in the script's own words: never what the server answered. */
  readonly why?: string;
}

const Answer = S.decodeUnknownOption(S.Struct({ result: S.Struct({ isError: S.optionalKey(S.Boolean) }) }));

export interface Step {
  readonly send: () => Promise<Response>;
  /** Whether the record works on it, so its time is expected. `initialize` never reaches a record. */
  readonly record?: false;
  /** What a right answer has in it. Without it the wait failed: a fast answer without the note is no answer. */
  readonly has?: string;
}

/** Requests one after the other, timed until the last whole answer. If any fails the wait did, and it is counted. */
export async function timed(steps: ReadonlyArray<Step>, now = () => performance.now()): Promise<Wait> {
  const from = now();
  let recordMs: number | undefined = 0;
  let mode: string | undefined;
  let why: string | undefined;
  try {
    for (const { send, record, has } of steps) {
      const res = await send();
      const text = await res.text();
      // First, since an error page isn't JSON.
      if (!res.ok) {
        why ??= `HTTP ${res.status}`;
        continue;
      }
      const line = text.split("\n").find((each) => each.startsWith("data:"));
      const answer = Answer(JSON.parse(line?.slice(5) ?? text));
      if (answer._tag === "None") why ??= "not a result";
      else if (answer.value.result.isError === true) why ??= "refused";
      else if (has !== undefined && !text.includes(has)) why ??= "without its note";
      mode = /\\"mode\\":\\"(hybrid|keyword)\\"/.exec(text)?.[1];
      if (record === false) continue;
      const said = /\brecord;dur=(\d+(?:\.\d+)?)/.exec(res.headers.get("server-timing") ?? "")?.[1];
      recordMs = said === undefined || recordMs === undefined ? undefined : recordMs + Number(said);
    }
  } catch (error) {
    why ??= error instanceof SyntaxError ? "not JSON" : "no connection";
  }
  const ok = why === undefined;
  return {
    totalMs: now() - from,
    recordMs: ok ? recordMs : undefined,
    ok,
    ...(mode && { mode }),
    ...(why && { why }),
  };
}

/** How a note with this title looks in an answer: JSON, inside the text of a JSON answer. */
export const titled = (title: string) => JSON.stringify(JSON.stringify({ title }).slice(1, -1)).slice(1, -1);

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

const NO_ANSWER = "no answer";
/** A row for each way the answers searched. A call that got no answer can't say, so its failures get a row too. */
export function rows(name: string, waits: ReadonlyArray<Wait>): ReadonlyArray<string> {
  const modes = [...new Set(waits.map((wait) => wait.mode ?? NO_ANSWER))].toSorted((a, b) =>
    a.localeCompare(b),
  );
  if (modes.every((mode) => mode === NO_ANSWER)) return [row(name, waits)];
  return modes.map((mode) =>
    row(
      `${name}, ${mode}`,
      waits.filter((wait) => (wait.mode ?? NO_ANSWER) === mode),
    ),
  );
}

const HEAD =
  "| ms | measured | failed | p50 | p95 | record's time, p50 | p95 | the rest, p50 | p95 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |";

/** A new account's notes are still being embedded, and until then a search is by keyword alone. */
async function untilIndexed(search: () => Promise<Response>): Promise<boolean> {
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(1000)) {
    const text = await (await search()).text();
    if (text.includes(String.raw`\"mode\":\"hybrid\"`) && !text.includes(String.raw`\"unindexed\"`))
      return true;
  }
  return false;
}

async function main() {
  const { values } = parseArgs({
    options: { stage: { type: "string" }, rounds: { type: "string", default: "30" } },
  });
  const { stage } = values;
  if (!stage) throw new Error("Pass --stage, e.g. --stage standalone or --stage pr-12.");
  if (stage === "prod")
    throw new Error("This writes notes to a test account, so it never runs against prod.");
  const rounds = Number(values.rounds);
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error("Pass --rounds a whole number, 1 or more.");
  const as = `wait-${Date.now().toString(36)}`;
  const { origin, token } = await signInLink(stage);
  const { seeded } = await seed(origin, token, as);
  const { access_token: bearer } = await mcpToken(origin, token, as, { level: "write", hold: "0" });
  // Another client of the same person, with a connection of its own.
  const reader = await cliToken(origin, token, as);
  let id = 0;
  const send = (method: string, params: object, by = bearer) =>
    fetch(`${origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${by}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        [TIMING_HEADER]: "1",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
    });
  const tool = (name: string, args: object, has?: string, by?: string): Step => ({
    send: () => send("tools/call", { name, arguments: args }, by),
    ...(has !== undefined && { has }),
  });
  const ROLE = "Software Engineering Intern, Acme Robotics";
  const PAPER = "Named Entity Recognition for Low-Resource Swahili News";
  const QUESTIONS = [
    ["Where did I intern?", ROLE],
    ["What did the thesis lead to?", PAPER],
    ["Which papers have I written?", PAPER],
  ] as const;
  const ask = (i: number) => {
    const [question, title] = QUESTIONS[i % QUESTIONS.length] ?? QUESTIONS[0];
    return tool("ask", { mode: "context", question: `${question} (${i})` }, titled(title));
  };
  const session = {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "latency", version: "1" },
  };

  const waits: Record<string, Array<Wait>> = {};
  const note = (name: string, wait: Wait) => void (waits[name] ??= []).push(wait);
  note("the first call measured", await timed([tool("describe", {})]));
  const indexed = await untilIndexed(() =>
    send("tools/call", { name: "search", arguments: { text: "intern" } }),
  );
  for (let i = 0; i < rounds; i++) {
    note(
      "a new chat's first useful answer (initialize, then ask)",
      await timed([{ send: () => send("initialize", session), record: false }, ask(i)]),
    );
    note("ask, a question not asked before", await timed([ask(i + rounds)]));
    note("search", await timed([tool("search", { text: `Acme robotics internship ${i}` }, titled(ROLE))]));
    note(
      "get a note by its path",
      await timed([tool("get", { paths: ["facts/roles/acme-intern-2025.md"] }, titled(ROLE))]),
    );
    note(
      "save a note, then another client reads it",
      await timed([
        tool("create", { type: "Note", path: `notes/wait-${i}.md`, fields: { title: `Wait ${i}` } }),
        tool("get", { paths: [`notes/wait-${i}.md`] }, titled(`Wait ${i}`), reader),
      ]),
    );
  }
  console.log(
    `${stage}, ${rounds} rounds over remote MCP, from this machine, one request at a time, on ${seeded} made-up notes ${indexed ? "all indexed" : "not all indexed after 40 s"}\n\n${HEAD}`,
  );
  for (const [name, all] of Object.entries(waits)) for (const each of rows(name, all)) console.log(each);
  console.log(
    "\nThe record's time is of every request in a row, added up. It includes embedding a question. What a model takes to write its answer is in none of these.",
  );
  const failed = Object.entries(waits).flatMap(([name, all]) =>
    all.flatMap((wait) => (wait.why === undefined ? [] : [`${name}: ${wait.why}`])),
  );
  if (failed.length > 0) {
    console.log(`\nFailed:\n${failed.join("\n")}`);
    process.exitCode = 1;
  }
}

if (import.meta.main)
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
