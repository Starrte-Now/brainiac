import { expect, it } from "vite-plus/test";

import type { Row } from "../shared/cli.ts";
import { table } from "./table.ts";

const row = (id: string, ok: boolean, calls: number | undefined = 1): Row => ({
  case: id,
  sample: 1,
  ok,
  model: "m",
  usage: { input: 10, output: 5, cacheRead: 90, cacheWrite: 0 },
  costUsd: 0.5,
  ...(calls !== undefined && { calls, bytes: calls * 100 }),
  ...(!ok && { why: "missing 3.82" }),
});
const calls = (n: number) => Array.from({ length: 40 }, (_, i) => row("cgpa", true, n + (i % 2)));
const many = (n: number, ok: number) => Array.from({ length: n }, (_, i) => row("cgpa", i < ok));

it("puts what each version got right and what it cost side by side", () => {
  const text = table("agent-search", [
    ["main", [row("cgpa", true, 3), row("gre", true, 1)]],
    ["this tree", [row("cgpa", true, 1), row("gre", true, 1)]],
  ]);
  expect(text).toContain("| main | 2/2 | 2.00 | 200 | 100 | $1.00 |");
  expect(text).toContain("| this tree | 2/2 | 1.00 | 100 | 100 | $1.00 |");
  expect(text).not.toContain("Cases that moved");
  expect(text).toMatch(/Calls went down by 1\.00 a task, which this many samples can't tell from chance/);
});

it("calls a difference real only when the samples could show one", () => {
  const few = table("agent-search", [
    ["main", many(4, 4)],
    ["this tree", many(4, 3)],
  ]);
  expect(few).toMatch(/can't tell from chance/);
  expect(few).toContain("- cgpa: 4/4 to 3/4. missing 3.82");
  const enough = table("agent-search", [
    ["main", many(60, 58)],
    ["this tree", many(60, 40)],
  ]);
  expect(enough).toMatch(/30 points/);
  expect(enough).toMatch(/more than chance explains/);
  const cut = table("mcp-tool-use", [
    ["main", calls(4)],
    ["this tree", calls(3)],
  ]);
  expect(cut).toContain("Calls went down by 1.00 a task, more than chance explains.");
});

it("shows no calls for an eval that counts none", () => {
  const rows = [row("cgpa", true)].map(({ calls: _calls, bytes: _bytes, ...rest }) => rest);
  expect(table("answers", [["main", rows]])).toContain("| version | right | tokens read | billed |");
});
