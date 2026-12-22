// What agents' work costs, from the "Help improve Kipi" call events: how many calls and tokens a task takes, by which
// path, and what of it was wasted. `vp run struggles` prints it.
import { CLIENT_SHOWS } from "../packages/base/src/forms.ts";
import type { Event } from "./struggles.ts";

/** Calls on one connection closer together than this are one task: an agent answering one request. */
const TASK_GAP_MS = 5 * 60_000;
/** An estimate, as the record's own telemetry makes it: four characters a token. */
const CHARS_PER_TOKEN = 4;

const numberOf = (event: Event, key: string) => {
  const value = event.data[key];
  return typeof value === "number" ? value : 0;
};
const textOf = (event: Event, key: string) => {
  const value = event.data[key];
  return typeof value === "string" ? value : "";
};
export const tokensOf = (event: Event) =>
  Math.ceil((numberOf(event, "chars") + numberOf(event, "sent")) / CHARS_PER_TOKEN);
const sum = (values: ReadonlyArray<number>) => values.reduce((total, value) => total + value, 0);

export function percentile(values: ReadonlyArray<number>, p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

function tasksOf(calls: ReadonlyArray<Event>): Array<ReadonlyArray<Event>> {
  return [...Map.groupBy(calls, (event) => `${event.baseId}:${event.session}`).values()].flatMap((own) => {
    const tasks: Array<Array<Event>> = [];
    for (const event of own.toSorted((a, b) => a.at - b.at)) {
      const task = tasks.at(-1);
      const last = task?.at(-1);
      if (task && last && event.at - last.at <= TASK_GAP_MS) task.push(event);
      else tasks.push([event]);
    }
    return tasks;
  });
}

/** Whether a call asked for what a form needs: only `draft` takes a page. */
const isForm = ({ data }: Event) => Array.isArray(data["args"]) && data["args"].includes("page");

/** The tools a task called, in order, a run of one tool written once: `describe > search > get x3`. */
function pathOf(task: ReadonlyArray<Event>): string {
  const runs: Array<{ tool: string; times: number }> = [];
  for (const event of task) {
    const tool = isForm(event) ? "draft form" : textOf(event, "tool");
    const run = runs.at(-1);
    if (run?.tool === tool) run.times++;
    else runs.push({ tool, times: 1 });
  }
  return runs.map(({ tool, times }) => (times > 1 ? `${tool} x${times}` : tool)).join(" > ");
}

const costOf = (tasks: ReadonlyArray<ReadonlyArray<Event>>) => {
  const calls = tasks.map((task) => task.length);
  const tokens = tasks.map((task) => sum(task.map(tokensOf)));
  return {
    tasks: tasks.length,
    calls: { p50: percentile(calls, 0.5), p95: percentile(calls, 0.95) },
    tokens: { p50: percentile(tokens, 0.5), p95: percentile(tokens, 0.95), total: sum(tokens) },
  };
};

export function agentWork(events: ReadonlyArray<Event>) {
  const calls = events.filter((event) => event.name === "call");
  const tasks = tasksOf(calls);
  const total = sum(calls.map(tokensOf));
  const again = tasks.flatMap((task) =>
    task.filter((event, i) => textOf(event, "tool") === "search" && task[i - 1]?.data["tool"] === "search"),
  );
  const wasted = (what: string, those: ReadonlyArray<Event>) => ({
    what,
    calls: those.length,
    tokens: sum(those.map(tokensOf)),
  });
  return {
    all: costOf(tasks),
    forms: costOf(tasks.filter((task) => task.some(isForm))),
    clients: [...Map.groupBy(tasks, (task) => (task[0] ? textOf(task[0], "client") : ""))]
      .map(([client, own]) => ({ client, ...costOf(own) }))
      .toSorted((a, b) => b.tasks - a.tasks),
    tools: [...Map.groupBy(calls, (event) => textOf(event, "tool"))]
      .map(([tool, own]) => {
        const tokens = own.map(tokensOf);
        const waits = own.map((event) => numberOf(event, "waitMs"));
        return {
          tool,
          calls: own.length,
          share: total === 0 ? 0 : sum(tokens) / total,
          tokens: { p50: percentile(tokens, 0.5), p95: percentile(tokens, 0.95) },
          waitMs: { p95: percentile(waits, 0.95) },
        };
      })
      .toSorted((a, b) => b.share - a.share),
    paths: [...Map.groupBy(tasks, pathOf)]
      .map(([path, own]) => ({ path, ...costOf(own) }))
      .toSorted((a, b) => b.tokens.total - a.tokens.total),
    waste: [
      wasted(
        "the same call again",
        calls.filter((event) => event.data["repeat"] === true),
      ),
      wasted(
        "found nothing",
        calls.filter((event) => event.data["outcome"] === "empty"),
      ),
      wasted("searched again after a search", again),
      wasted(
        "an answer too long for the client to show its model",
        calls.filter((event) => numberOf(event, "chars") > CLIENT_SHOWS),
      ),
    ].filter(({ calls: n }) => n > 0),
  };
}

const short = (n: number) => (n >= 10_000 ? `${Math.round(n / 1_000)}k` : String(n));
const each = ({ calls, tokens }: Pick<ReturnType<typeof costOf>, "calls" | "tokens">) =>
  `${calls.p50} calls (p95 ${calls.p95}), ${short(tokens.p50)} tokens (p95 ${short(tokens.p95)})`;

export function workSections(
  work: ReturnType<typeof agentWork>,
): Array<{ readonly title: string; readonly rows: ReadonlyArray<string> }> {
  if (work.all.tasks === 0) return [];
  return [
    {
      title: "Agents: what a task takes, at the median (tokens are estimates, Kipi's answers and calls only)",
      rows: [
        `all: ${work.all.tasks} tasks, ${each(work.all)}`,
        ...(work.forms.tasks > 0 ? [`filling a form: ${work.forms.tasks} tasks, ${each(work.forms)}`] : []),
        ...work.clients.map((c) => `${c.client || "unknown"}: ${c.tasks} tasks, ${each(c)}`),
      ],
    },
    {
      title: "Agents: where the tokens go",
      rows: work.tools.map(
        (t) =>
          `${t.tool}: ${Math.round(t.share * 100)}% of tokens, ${t.calls} calls, ${short(t.tokens.p50)} each (p95 ${short(t.tokens.p95)}), waits p95 ${t.waitMs.p95} ms`,
      ),
    },
    {
      title: "Agents: the paths that cost most",
      rows: work.paths.map((p) => `${p.path}: ${p.tasks} tasks, ${short(p.tokens.total)} tokens`),
    },
    {
      title: "Agents: calls that got them nowhere",
      rows: work.waste.map((w) => `${w.what}: ${w.calls} calls, ${short(w.tokens)} tokens`),
    },
  ];
}
