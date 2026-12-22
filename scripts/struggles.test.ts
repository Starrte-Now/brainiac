import { expect, it } from "vite-plus/test";

import { lines, parseEvents, problemOf, summarize } from "./struggles.ts";
import type { Event } from "./struggles.ts";

let clock = 0;
const event = (baseId: string, source: Event["source"], name: string, data: Event["data"]): Event => ({
  baseId,
  ownerId: `user-${baseId}`,
  at: (clock += 1_000),
  source,
  name,
  session: `s-${baseId}`,
  data,
});
const refused = (baseId: string) =>
  event(baseId, "agent", "call", { tool: "update", outcome: "error", why: "rev is missing" });
const called = (baseId: string) => event(baseId, "agent", "call", { tool: "update", outcome: "applied" });

const stuck = (events: Array<Event>) =>
  summarize(events).agents.filter(({ what }) => what.startsWith("stuck"));

it("ranks a problem by how many people hit it, not how often one did", () => {
  const dead = { at: "button.find", page: "/" };
  const { site } = summarize([
    ...Array.from({ length: 5 }, () => event("a", "site", "dead", dead)),
    event("a", "site", "field", { field: "date", problem: "incomplete" }),
    event("b", "site", "field", { field: "date", problem: "incomplete" }),
  ]);
  expect(site).toEqual([
    { what: "field incomplete: date", people: 2, times: 2 },
    { what: "click did nothing: button.find on /", people: 1, times: 5 },
  ]);
});

it("finds an agent stuck on a tool, and not one that got past it", () => {
  expect(stuck([refused("a"), refused("a"), refused("a"), refused("a")])).toEqual([
    { what: "stuck on update", people: 1, times: 1 },
  ]);
  expect(stuck([refused("a"), refused("a"), called("a"), refused("a")])).toEqual([]);
  // Two people's failures between each other are nobody's loop.
  expect(stuck([refused("a"), refused("b"), refused("a"), refused("b")])).toEqual([]);
});

it("leaves out what isn't a problem", () => {
  const quiet: Array<[string, Event["data"]]> = [
    ["view", { page: "/review" }],
    ["passkey", { outcome: "signed" }],
    ["sync", { state: "back", ms: 10 }],
    ["request", { method: "POST", path: "/api/notes/:x", status: 409 }],
  ];
  for (const [name, data] of quiet) expect(problemOf(event("a", "site", name, data))).toBeUndefined();
});

it("counts setup by the furthest anyone got, and prints words people and agents sent", () => {
  const summary = summarize([
    event("a", "site", "steps", { done: "tour" }),
    event("a", "site", "steps", { done: "tour,connect" }),
    event("b", "site", "steps", { done: "" }),
    event("a", "person", "feedback", { page: "/", text: "Where do scores go?" }),
    event("b", "agent", "report", {
      client: "claude.ai",
      kind: "missing",
      goal: "Export",
      happened: "No tool",
      blocked: true,
    }),
  ]);
  expect(summary.setup.slice(0, 3)).toEqual([
    { step: "tour", people: 1, of: 2 },
    { step: "connect", people: 1, of: 2 },
    { step: "add", people: 0, of: 2 },
  ]);
  const text = lines(summary, 15, ({ baseId }) => baseId).join("\n");
  expect(text).toContain("a on /: Where do scores go?");
  expect(text).toContain("claude.ai missing (blocked) : Export | No tool");
});

it("skips rows it can't read", () => {
  expect(parseEvents([event("a", "site", "view", {}), { baseId: "b" }, null])).toHaveLength(1);
});

const laptop = (baseId: string, trouble: Record<string, string | number>) =>
  event(baseId, "agent", "laptop", Object.assign({ platform: "darwin", paused: "no", notes: 40 }, trouble));

it("says what each laptop's latest report has wrong, and nothing it has since got past", () => {
  const { laptops } = summarize([
    laptop("a", { paused: "notes" }),
    laptop("a", { "held.broken-yaml": 2 }),
    laptop("b", { "held.broken-yaml": 1 }),
    laptop("c", { late: 0 }),
    laptop("d", { late: 3 }),
  ]);
  expect(laptops).toEqual([
    { what: "not synced: broken-yaml (darwin)", people: 2, times: 2 },
    { what: "saves the system never reported (darwin)", people: 1, times: 1 },
  ]);
});
