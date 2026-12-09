import fc from "fast-check";
import { expect, it } from "vite-plus/test";

import { overBudget, parseTable, SLOWER } from "./verdict.ts";
import type { BaselineRow, Row } from "./verdict.ts";

const row = (p50: number, p95 = p50): Row => ({
  record: "20k chunks",
  path: "search",
  mode: "warm",
  p50,
  p95,
  target: 150,
});
const main = (p50: number, p95 = p50): Array<BaselineRow> => [
  { name: "20k chunks search", mode: "warm", p50, p95 },
];

it("fails a row over its target, unless main was as slow on the same runner", () => {
  // Alone (a local run): the target decides.
  expect(overBudget(row(100, 120), undefined)).toBe(false);
  expect(overBudget(row(140, 160), undefined)).toBe(true);
  // A slow runner: main was just as slow there, so the PR isn't the cause, even with a noisier tail.
  expect(overBudget(row(185, 260), main(180, 190))).toBe(false);
  // The PR made it slower, past the target.
  expect(overBudget(row(170, 180), main(110, 120))).toBe(true);
  // A slow path only a few calls take: the p50 holds, the p95 doesn't.
  expect(overBudget(row(100, 400), main(100, 120))).toBe(true);
  // Slower than main but still under the target: fine.
  expect(overBudget(row(120, 140), main(80, 90))).toBe(false);
  // A row main didn't have is judged by its target alone.
  expect(overBudget(row(140, 160), [{ name: "20k chunks query", mode: "warm", p50: 80, p95: 90 }])).toBe(
    true,
  );
});

it("reads main's table back as bench.ts prints it, whatever the names' lengths", () => {
  const table = [
    "record      path         mode        p50       p95    target",
    "fixture     query        warm     4.9 ms    6.3 ms   80.0 ms  PASS",
    "20k chunks  ask context  cold   201.6 ms  206.3 ms  600.0 ms  131.0 ms  PASS",
    "20k chunks  query evidence warm   170.0 ms  180.0 ms  150.0 ms  FAIL",
    "workerd/io/actor-sqlite.c++:1045: warning: NOSENTRY",
    `fixture     get          warm     ${"9".repeat(400)} ms    6.3 ms   80.0 ms  PASS`,
  ].join("\n");
  expect(parseTable(table)).toEqual([
    { name: "fixture query", mode: "warm", p50: 4.9, p95: 6.3 },
    { name: "20k chunks ask context", mode: "cold", p50: 201.6, p95: 206.3 },
    { name: "20k chunks query evidence", mode: "warm", p50: 170, p95: 180 },
  ]);
});

// #197 as rules over every pair of timings: the bench once failed pull requests for the runner they landed on.
const ms = fc.double({ min: 0.1, max: 2000, noNaN: true }).map((n) => Math.round(n * 10) / 10);

it("never fails a row under its target, and without main's numbers lets the target alone decide (property)", () => {
  fc.assert(
    fc.property(ms, ms, ms, ms, fc.boolean(), (p50, p95, was50, was95, known) => {
      const judged = overBudget(row(p50, p95), known ? main(was50, was95) : undefined);
      if (p95 < 150) expect(judged).toBe(false);
      else if (!known) expect(judged).toBe(true);
      else expect(judged).toBe(p50 > was50 * SLOWER.p50 || p95 > was95 * SLOWER.p95);
    }),
    { numRuns: 2000 },
  );
});

it("never fails a row for the runner alone: as slow as main there, it passes on a machine however slow (property)", () => {
  fc.assert(
    fc.property(
      ms,
      ms,
      ms,
      ms,
      fc.double({ min: 1, max: 20, noNaN: true }),
      (p50, p95, was50, was95, slowdown) => {
        // The change isn't clearly slower than main on this runner, by more than a rounding: exactly at the line a
        // multiplication's last bit decides, which no two real timings ever meet.
        fc.pre(p50 < was50 * SLOWER.p50 * 0.999 && p95 < was95 * SLOWER.p95 * 0.999);
        // The same two builds on a machine `slowdown` times slower, every timing with it.
        const there = overBudget(
          row(p50 * slowdown, p95 * slowdown),
          main(was50 * slowdown, was95 * slowdown),
        );
        expect(there).toBe(false);
      },
    ),
    { numRuns: 2000 },
  );
});

it("reads back every table bench.ts can print, and nothing from lines that aren't rows (property)", () => {
  const name = fc
    .stringMatching(/^[a-z0-9][a-z0-9 ]{0,18}[a-z0-9]$/)
    .map((text) => text.replaceAll(/ +/g, " "));
  const printed = fc.record({
    name,
    mode: fc.constantFrom("warm" as const, "cold" as const),
    p50: ms,
    p95: ms,
  });
  const noise = fc.constantFrom(
    "",
    "record      path         mode        p50       p95    target",
    "workerd/io/actor-sqlite.c++:1045: warning: NOSENTRY",
    "fixture     get          hot      4.9 ms    6.3 ms   80.0 ms  PASS",
    `fixture     get          warm     ${"9".repeat(400)} ms    6.3 ms   80.0 ms  PASS`,
  );
  fc.assert(
    fc.property(fc.array(fc.oneof(printed, noise), { maxLength: 12 }), fc.nat({ max: 6 }), (lines, pad) => {
      const table = lines
        .map((line) =>
          typeof line === "string"
            ? line
            : `${line.name.padEnd(line.name.length + pad)}  ${line.mode}  ${line.p50.toFixed(1).padStart(8)} ms  ${line.p95.toFixed(1).padStart(8)} ms  ${(150).toFixed(1).padStart(7)} ms  PASS`,
        )
        .join("\n");
      expect(parseTable(table)).toEqual(lines.filter((line) => typeof line !== "string"));
    }),
    { numRuns: 500 },
  );
});
