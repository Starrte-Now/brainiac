// What a tool call's usage events hold, and above all what they never do: argument values and note content.
import { expect, it } from "vite-plus/test";

import { usageOf } from "../src/usage.ts";
import type { AgentCall } from "../src/usage.ts";

const from = { client: "claude.ai", conn: "c0nn", background: false };
const call = (rest: Pick<AgentCall, "tool" | "args" | "answer" | "waitMs" | "repeat">) =>
  usageOf({ ...from, ...rest });
const error = (tool: string, args: unknown, said: string) =>
  call({ tool, args, answer: { ok: false, error: said } })[0]?.data["why"];

it("says which tool failed and which arguments it got, never their values", () => {
  const [event] = call({
    tool: "create",
    args: { type: "TestScore", title: "Nadia's IELTS", fields: { overall: "7.5" }, colour: "red" },
    answer: { ok: false, error: `text must be a string (was missing)\ncolour must be removed (was "red")` },
  });
  expect(event).toEqual({
    source: "agent",
    name: "call",
    session: "c0nn",
    data: {
      tool: "create",
      client: "claude.ai",
      outcome: "error",
      why: "text must be a string; colour must be removed",
      args: ["type", "title", "fields", "colour"],
      sent: 86,
      chars: 70,
    },
  });
});

it("keeps an error's rule and drops everything it echoes", () => {
  const cases: Array<[tool: string, args: unknown, said: string, kept: string]> = [
    ["create", {}, "bad\t (was a (nested) value) here", "bad here"],
    ["create", {}, "missing (was unfinished", "missing (was unfinished"],
    [
      "draft",
      { verify: "Nadia's TUM letter" },
      "No draft Nadia's TUM letter: verify takes a Draft note's id or path.",
      "No draft [value]: verify takes a Draft note's id or path.",
    ],
    [
      "update",
      { edits: [] },
      "edits.0 (facts/tests/Nadia Karim ielts.md): set.score isn't a value front-matter can hold.",
      "edits.0 ([note]): set.score isn't a value front-matter can hold.",
    ],
    [
      "fill_form",
      { url: "https://portal.tum.de" },
      "No secret named portal.tum. Secrets saved for portal.tum.de: tum.login, tum.pin.",
      "No secret named portal.tum.",
    ],
    [
      "create",
      {},
      "Nested mappings aren't allowed at line 2:\n\ntitle: a: b\n",
      "Nested mappings aren't allowed at line 2:",
    ],
  ];
  for (const [tool, args, said, kept] of cases) expect(error(tool, args, said)).toBe(kept);
});

it("names what an answer came to", () => {
  const outcome = (value: unknown) =>
    call({ tool: "query", args: {}, answer: { ok: true, value } })[0]?.data["outcome"];
  expect(outcome({ rows: [] })).toBe("empty");
  expect(outcome({ rows: [{ id: "a" }] })).toBe("ok");
  expect(outcome({ status: "conflict", rev: 3 })).toBe("conflict");
  expect(call({ tool: "query", args: {}, answer: undefined })[0]?.data["outcome"]).toBe("crashed");
  expect(call({ tool: "Nadia", args: {}, answer: undefined })[0]?.data["tool"]).toBe("unknown");
});

it("sizes a call by its numbers alone, an error's words included", () => {
  const args = { text: "Nadia's TUM letter" };
  const found = call({
    tool: "search",
    args,
    answer: { ok: true, value: { hits: [1, 2] } },
    waitMs: 12,
    repeat: true,
  });
  expect(found[0]?.data).toMatchObject({
    sent: JSON.stringify(args).length,
    chars: '{"hits":[1,2]}'.length,
    items: 2,
    waitMs: 12,
    repeat: true,
  });
  expect(JSON.stringify(found)).not.toMatch(/Nadia|TUM/);
  expect(
    call({ tool: "get", args: {}, answer: { ok: false, error: "No such note." } })[0]?.data,
  ).toMatchObject({
    sent: 2,
    chars: 13,
  });
});

it("sends an agent's report beside its call, redacted", () => {
  const events = call({
    tool: "report",
    args: {
      kind: "failed",
      tool: "update",
      goal: "Fix a score",
      happened: "Refused twice, passport A12345678, mail nadia@example.edu",
      blocked: true,
    },
    answer: { ok: true, value: { status: "received" } },
  });
  expect(events.map((event) => event.name)).toEqual(["call", "report"]);
  expect(events[1]?.data).toEqual({
    client: "claude.ai",
    kind: "failed",
    tool: "update",
    goal: "Fix a score",
    happened: "Refused twice, passport [number], mail [email]",
    blocked: true,
  });
});
