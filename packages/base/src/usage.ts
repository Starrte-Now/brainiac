// "Help improve Kipi" (docs/internals/01_contract.md §5), the agents' half: what one tool call came to, so the team
// sees where agents fail, loop or find nothing, and what an agent says got in its way (the `report` tool). Labels,
// counts and argument names go out; argument values and note content are taken out of an error's words here, before
// anything leaves the record.
import { BUILT_IN_TYPES, redact } from "@kipi/core";
import type { Answer } from "./tools.ts";
import { TOOLS } from "./tools.ts";

/** One thing that happened, as apps/worker `usage.ts` keeps it. */
export interface UsageEvent {
  readonly source: "site" | "agent" | "person";
  readonly name: string;
  /** A browser tab, or a connection's short hash: one person's or agent's events, in order. */
  readonly session?: string;
  /** Milliseconds before it is written that it happened. */
  readonly ago?: number;
  readonly data: Readonly<Record<string, string | number | boolean | ReadonlyArray<string>>>;
}

/** The outcomes an answer names itself; any other answer is `ok`, or `empty` when it found nothing. */
const OUTCOMES: ReadonlySet<unknown> = new Set([
  "applied",
  "proposed",
  "needsApproval",
  "conflict",
  "invalid",
  "forbidden",
  "rejected",
  "withdrawn",
]);

/** Every string of three or more characters inside a call's arguments, longest first. */
function valuesIn(args: unknown): Array<string> {
  const found = new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === "string" && value.length >= 3 && !Object.hasOwn(BUILT_IN_TYPES, value))
      found.add(value);
    else if (typeof value === "object" && value !== null) Object.values(value).forEach(walk);
  };
  walk(args);
  return [...found].toSorted((a, b) => b.length - a.length);
}

/**
 * An error as the team reads it: which rule refused the call, without what the call or the record held. Kipi's errors
 * echo arguments ("was …", quotes) and name notes by path, and put what else the record holds after the first
 * sentence, so all of those go, then `redact` takes what still looks like an ID or a login.
 */
function troubleOf(error: string, args: unknown): string {
  let text = error.split("\n\n")[0] ?? "";
  for (const value of valuesIn(args)) text = text.replaceAll(value, "[value]");
  return redact(
    text
      .split("\n")
      .map((line) => {
        const start = line.indexOf("(was ");
        if (start < 0) return line;
        const end = line.lastIndexOf(")");
        return end < start ? line : line.slice(0, start).trimEnd() + line.slice(end + 1);
      })
      .join("\n")
      .replaceAll(/"[^"\n]*"/g, "[value]")
      .replaceAll(/[^\s:(]+\/[^:\n]*?\.md\b/g, "[note]")
      .replaceAll("\n", "; ")
      .replace(/(?<=[^\s.])\.\s[\s\S]*$/, "."),
  );
}

function field(value: unknown, key: string): string | ReadonlyArray<unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const item: unknown = Object.entries(value).find(([k]) => k === key)?.[1];
  return typeof item === "string" || Array.isArray(item) ? item : undefined;
}

/** The hits, rows, notes or a form's facts an answer holds, when it is a list. */
const listOf = (value: unknown) =>
  field(value, "hits") ?? field(value, "rows") ?? field(value, "notes") ?? field(value, "facts");

/** What an answer that isn't an error came to, and why, when it says so. */
function outcomeOf(value: unknown, args: unknown): { readonly outcome: string; readonly why?: string } {
  const status = field(value, "status");
  if (status === "invalid") {
    const issues = field(value, "issues");
    const first: unknown = Array.isArray(issues) ? issues[0] : undefined;
    const message = field(first, "message");
    return { outcome: "invalid", ...(typeof message === "string" && { why: troubleOf(message, args) }) };
  }
  if (typeof status === "string" && OUTCOMES.has(status)) return { outcome: status };
  const list = listOf(value);
  return { outcome: Array.isArray(list) && list.length === 0 ? "empty" : "ok" };
}

const sizeOf = (value: unknown) => (value === undefined ? 0 : JSON.stringify(value).length);

/** How many of them there are. */
function itemsIn(value: unknown): { readonly items?: number } {
  const list = listOf(value);
  return Array.isArray(list) ? { items: list.length } : {};
}

/** One tool call: which, by which app, what came back. `answer` is undefined when the record itself failed. */
export interface AgentCall {
  readonly tool: string;
  readonly args: unknown;
  readonly answer: Answer | undefined;
  /** Which app called (apps/worker `clientOf`): a host, `cli`, or `local`. */
  readonly client: string;
  /** The connection's short hash, or undefined for one the person ended. */
  readonly conn: string | undefined;
  readonly background: boolean;
  /** How long the call waited on storage and models. A record's clock stands still while it computes. */
  readonly waitMs?: number;
  /** The connection sent this very call moments ago. */
  readonly repeat?: boolean;
}

/** The events a call makes: the call itself and, for an accepted `report`, what the agent said. */
export function usageOf({
  tool,
  args,
  answer,
  client,
  conn,
  background,
  waitMs,
  repeat,
}: AgentCall): Array<UsageEvent> {
  const from = { source: "agent" as const, ...(conn !== undefined && { session: conn }) };
  const known = Object.hasOwn(TOOLS, tool);
  const came =
    answer === undefined
      ? { outcome: "crashed" }
      : answer.ok
        ? outcomeOf(answer.value, args)
        : { outcome: "error", why: troubleOf(answer.error, args) };
  const call: UsageEvent = {
    ...from,
    name: "call",
    data: {
      tool: known ? tool : "unknown",
      client,
      ...came,
      // Which arguments, never their values: one Kipi doesn't take is an agent guessing.
      args: Object.keys(typeof args === "object" && args !== null ? args : {})
        .filter((key) => /^\w{1,40}$/.test(key))
        .slice(0, 20),
      sent: sizeOf(args),
      ...(answer && { chars: answer.ok ? sizeOf(answer.value) : answer.error.length }),
      ...(answer?.ok && itemsIn(answer.value)),
      ...(waitMs !== undefined && { waitMs }),
      ...(repeat && { repeat }),
      ...(background && { background }),
    },
  };
  if (tool !== "report" || !answer?.ok) return [call];
  const said = TOOLS.report.input.assert(args);
  return [
    call,
    {
      ...from,
      name: "report",
      data: {
        client,
        kind: said.kind,
        blocked: said.blocked,
        ...(said.tool && { tool: redact(said.tool) }),
        goal: redact(said.goal),
        happened: redact(said.happened),
        ...(said.wish && { wish: redact(said.wish) }),
      },
    },
  ];
}
