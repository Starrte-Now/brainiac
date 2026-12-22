import { expect, it } from "vite-plus/test";

import { agentWork, workSections } from "./agent-work.ts";
import type { Event } from "./struggles.ts";

const MINUTE = 60_000;
const call = (
  at: number,
  tool: string,
  data: Record<string, string | number | boolean> = {},
  session = "s1",
): Event => ({
  baseId: "a",
  ownerId: "user-a",
  at,
  source: "agent",
  name: "call",
  session,
  data: { tool, client: "claude.ai", outcome: "ok", sent: 40, chars: 360, ...data },
});

it("counts a task's calls and tokens, and starts a new task after a pause or on another connection", () => {
  const work = agentWork([
    call(0, "describe", { chars: 3_960 }),
    call(MINUTE, "search"),
    call(2 * MINUTE, "get"),
    call(2 * MINUTE + 1, "get"),
    call(20 * MINUTE, "query"),
    call(2 * MINUTE, "query", { client: "cli" }, "s2"),
  ]);
  expect(work.all).toEqual({
    tasks: 3,
    calls: { p50: 1, p95: 4 },
    tokens: { p50: 100, p95: 1_300, total: 1_500 },
  });
  expect(work.clients.map(({ client, tasks }) => [client, tasks])).toEqual([
    ["claude.ai", 2],
    ["cli", 1],
  ]);
  expect(work.paths[0]).toMatchObject({ path: "describe > search > get x2", tasks: 1 });
  expect(work.tools[0]).toMatchObject({ tool: "describe", calls: 1, tokens: { p50: 1_000 } });
});

it("names the calls that got an agent nowhere, with what they cost", () => {
  const { waste } = agentWork([
    call(0, "search", { outcome: "empty" }),
    call(1, "search", { outcome: "empty", repeat: true }),
    call(2, "search"),
  ]);
  expect(waste).toEqual([
    { what: "the same call again", calls: 1, tokens: 100 },
    { what: "found nothing", calls: 2, tokens: 200 },
    { what: "searched again after a search", calls: 2, tokens: 200 },
  ]);
});

it("reads events from before calls carried their size, and prints nothing without calls", () => {
  const old: Event = { ...call(0, "get"), data: { tool: "get", client: "cli", outcome: "ok", chars: 400 } };
  expect(agentWork([old]).all.tokens.total).toBe(100);
  expect(workSections(agentWork([]))).toEqual([]);
});
