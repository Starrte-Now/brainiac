#!/usr/bin/env node
// `vp run latency --stage <stage>`: how long an agent waits, measured from outside as a client sees it, against a
// disposable account with made-up notes. Each wait is split into the record's own time, which the server reports,
// and everything else (network, TLS, the Worker's token check, writing the answer down).
//   --stage   standalone, local, pr-<n>. Never prod, which signInLink refuses: it writes
//   --rounds  how many times each is measured (default 30)
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import * as Option from "effect/Option";
import * as S from "effect/Schema";

import { TIMING_HEADER } from "../packages/base/src/headers.ts";
import { cliToken, mcpToken, refuseProd, seed, signInLink } from "./dev-auth.ts";
import type { Send } from "./dev-auth.ts";
import { CloudflareError } from "./logs.ts";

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

const REQUEST_MS = 60_000;

const Answer = S.decodeUnknownOption(
  S.Struct({
    result: S.Struct({
      isError: S.optionalKey(S.Boolean),
      content: S.optionalKey(S.Array(S.Struct({ text: S.optionalKey(S.String) }))),
    }),
  }),
);
const Said = S.decodeUnknownOption(S.fromJsonString(S.JsonObject));

/** A `/mcp` answer: whether it is one, and what the tool said in it. */
function read(body: string) {
  const line = body.split("\n").find((each) => each.startsWith("data:"));
  const answer = Answer(JSON.parse(line?.slice(5) ?? body));
  if (Option.isNone(answer)) return undefined;
  const { isError, content } = answer.value.result;
  return {
    refused: isError === true,
    said: Option.getOrElse(Said(content?.[0]?.text ?? ""), (): S.JsonObject => ({})),
  };
}

/** Whether a note with this title is among the notes answered with. A list of what was left out names notes too. */
const found = (said: S.JsonObject, title: string) =>
  JSON.stringify([said["notes"], said["hits"], said["every"]]).includes(`"title":${JSON.stringify(title)}`);

export interface Step {
  readonly send: () => Promise<Response>;
  /** Whether the record works on it, so its time is expected. `initialize` never reaches a record. */
  readonly record?: false;
  /** The title of the note a right answer has. Without it the wait failed: a fast answer without it is no answer. */
  readonly has?: string;
}

/** Requests one after the other, timed until the last whole answer. If any fails the wait did, and it is counted. */
export async function timed(steps: ReadonlyArray<Step>, now = () => performance.now()): Promise<Wait> {
  const from = now();
  /** When the last answer was in, before reading what it says. */
  let until = from;
  let recordMs: number | undefined = 0;
  let mode: string | undefined;
  let why: string | undefined;
  try {
    for (const { send, record, has } of steps) {
      const res = await send();
      const text = await res.text();
      until = now();
      // First, since an error page isn't JSON.
      if (!res.ok) {
        why ??= `HTTP ${res.status}`;
        continue;
      }
      const answer = read(text);
      if (answer === undefined) why ??= "not a result";
      else if (answer.refused) why ??= "refused";
      else if (has !== undefined && !found(answer.said, has)) why ??= "without its note";
      const said = answer?.said["mode"];
      mode = said === "hybrid" || said === "keyword" ? said : undefined;
      if (record === false) continue;
      // A metric's description is quoted, and can hold anything.
      const metrics = (res.headers.get("server-timing") ?? "").replaceAll(/"(?:\\.|[^"\\])*"/g, "");
      const took = /(?:^|,)\s*record;dur=(\d+(?:\.\d+)?)\s*(?:,|$)/.exec(metrics)?.[1];
      recordMs = took === undefined || recordMs === undefined ? undefined : recordMs + Number(took);
    }
  } catch (error) {
    const late = error instanceof Error && error.name === "TimeoutError";
    why ??= error instanceof SyntaxError ? "not JSON" : late ? "no answer in a minute" : "no connection";
  }
  const ok = why === undefined;
  return {
    totalMs: until - from,
    recordMs: ok ? recordMs : undefined,
    ok,
    ...(mode && { mode }),
    ...(why && { why }),
  };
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

/** The stage, for a report that gets pasted elsewhere: a stage of a person's own is named after their account. */
export const stageLabel = (stage: string) =>
  /^(?:standalone|local|pr-\d+)$/.test(stage) ? stage : "a personal stage";

/** Where the stage is. Doppler and Cloudflare can quote addresses and ids when they fail, so none of it is repeated. */
export async function findStage(stage: string, find: typeof signInLink = signInLink) {
  refuseProd(stage);
  try {
    return await find(stage);
  } catch (error) {
    const status = error instanceof CloudflareError ? ` (Cloudflare answered HTTP ${error.status})` : "";
    // oxlint-disable-next-line preserve-caught-error -- the cause can quote them
    throw new Error(`Couldn't find that stage${status}. \`vp run doctor --stage <stage>\` says why.`);
  }
}

/**
 * One step of making the test account. What the server answered can name notes, so a failure says only which step it
 * was, and the status of its last answer. After `ms` its requests are cancelled, and it makes no more.
 */
export async function setUp<T>(
  step: string,
  run: (send: Send) => Promise<T>,
  {
    ms = REQUEST_MS,
    send = fetch,
    now = () => performance.now(),
    signal = AbortSignal.timeout(ms),
  }: {
    readonly ms?: number;
    readonly send?: Send;
    readonly now?: () => number;
    readonly signal?: AbortSignal;
  } = {},
): Promise<T> {
  // A busy process can be late to hear its own timer.
  const end = now() + ms;
  const isLate = () => signal.aborted || now() >= end;
  let status: number | undefined;
  try {
    const made = await run(async (url, init) => {
      if (isLate()) throw new Error("late");
      status = undefined;
      const res = await send(url, { ...init, signal });
      ({ status } = res);
      return res;
    });
    if (isLate()) throw new Error("late");
    return made;
  } catch {
    const how = isLate() ? ", no answer in time" : status === undefined ? "" : `, HTTP ${status}`;
    throw new Error(`Setting up the test account failed at ${step}${how}.`);
  }
}

/**
 * A new account's notes are still being indexed, and a search says so. A stage with no embeddings ends up with none
 * waiting too, and searches by keyword.
 */
export async function untilIndexed(
  search: (ms: number) => Promise<Response>,
  { ms = 40_000, now = Date.now, wait = (forMs: number): Promise<void> => sleep(forMs) } = {},
): Promise<"all indexed" | "not all indexed" | "indexed or not, no search could say"> {
  let answered = false;
  const end = now() + ms;
  for (; now() < end; await wait(Math.min(1000, Math.max(0, end - now())))) {
    try {
      const said = read(await (await search(Math.max(1, end - now()))).text())?.said;
      if (said?.["mode"] === undefined) continue;
      if (said["unindexed"] === undefined) return "all indexed";
      answered = true;
    } catch {
      // The waits measured after this say what is wrong.
    }
  }
  return answered ? "not all indexed" : "indexed or not, no search could say";
}

async function main() {
  const { values } = parseArgs({
    options: { stage: { type: "string" }, rounds: { type: "string", default: "30" } },
  });
  const { stage } = values;
  if (!stage) throw new Error("Pass --stage, e.g. --stage standalone or --stage pr-12.");
  const rounds = Number(values.rounds);
  if (!Number.isInteger(rounds) || rounds < 1) throw new Error("Pass --rounds a whole number, 1 or more.");
  const as = `wait-${Date.now().toString(36)}`;
  const { origin, token } = await findStage(stage);
  const { seeded } = await setUp("adding its notes", (send) => seed(origin, token, as, send));
  const { access_token: bearer } = await setUp("connecting the agent", (send) =>
    mcpToken(origin, token, as, { level: "write", hold: "0" }, send),
  );
  // Another client of the same person, with a connection of its own.
  const reader = await setUp("connecting the reader", (send) => cliToken(origin, token, as, send));
  let id = 0;
  const send = (method: string, params: object, by = bearer, ms = REQUEST_MS) =>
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
      signal: AbortSignal.timeout(ms),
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
    return tool("ask", { mode: "context", question: `${question} (${i})` }, title);
  };
  const session = {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "latency", version: "1" },
  };

  const waits: Record<string, Array<Wait>> = {};
  const note = (name: string, wait: Wait) => void (waits[name] ??= []).push(wait);
  note("the first call measured", await timed([tool("describe", {})]));
  const indexed = await untilIndexed((ms) =>
    send("tools/call", { name: "search", arguments: { text: "intern" } }, bearer, ms),
  );
  for (let i = 0; i < rounds; i++) {
    note(
      "a new chat's first useful answer (initialize, then ask)",
      await timed([{ send: () => send("initialize", session), record: false }, ask(i)]),
    );
    note("ask, a question not asked before", await timed([ask(i + rounds)]));
    note("search", await timed([tool("search", { text: `Acme robotics internship ${i}` }, ROLE)]));
    note(
      "get a note by its path",
      await timed([tool("get", { paths: ["facts/roles/acme-intern-2025.md"] }, ROLE)]),
    );
    note(
      "save a note, then another client reads it",
      await timed([
        tool("create", { type: "Note", path: `notes/wait-${i}.md`, fields: { title: `Wait ${i}` } }),
        tool("get", { paths: [`notes/wait-${i}.md`] }, `Wait ${i}`, reader),
      ]),
    );
  }
  console.log(
    `${stageLabel(stage)}, ${rounds} rounds over remote MCP, from this machine, one request at a time, on ${seeded} made-up notes (${indexed})\n\n${HEAD}`,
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
