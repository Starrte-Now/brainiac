import { expect, it } from "vite-plus/test";

import { agentWork, workSections } from "./agent-work.ts";
import type { Event } from "./struggles.ts";

const MINUTE = 60_000;
const call = (
  at: number,
  tool: string,
  data: Record<string, string | number | boolean> = {},
  session = "s1",
  args: ReadonlyArray<string> = [],
): Event => ({
  baseId: "a",
  ownerId: "user-a",
  at,
  source: "agent",
  name: "call",
  session,
  data: { tool, client: "claude.ai", outcome: "ok", sent: 40, chars: 360, args: [...args], ...data },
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

it("says what filling a form takes, and when an answer was too long for the agent to see", () => {
  const work = agentWork([
    call(0, "draft", { chars: 25_960 }, "s1", ["kind", "page"]),
    call(1, "ask"),
    call(2, "query", {}, "s2"),
    call(3, "draft", { chars: 61_960 }, "s2", ["kind", "for"]),
  ]);
  expect(work.forms).toMatchObject({ tasks: 1, calls: { p50: 2 } });
  expect(work.paths.map(({ path }) => path)).toContain("draft form > ask");
  expect(work.waste).toEqual([
    { what: "an answer too long for the client to show its model", calls: 1, tokens: 15_500 },
  ]);
  expect(workSections(work)[0]?.rows[1]).toMatch(/^filling a form: 1 tasks, 2 calls/);
});

it("reads events from before calls carried their size, and prints nothing without calls", () => {
  const old: Event = { ...call(0, "get"), data: { tool: "get", client: "cli", outcome: "ok", chars: 400 } };
  expect(agentWork([old]).all.tokens.total).toBe(100);
  expect(workSections(agentWork([]))).toEqual([]);
});
