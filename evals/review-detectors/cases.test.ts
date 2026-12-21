import { describe, expect, it } from "vite-plus/test";

import { CASES, DETECT, EVERYDAY, measure } from "./cases.ts";
import type { Detect } from "./cases.ts";

const blind: Detect = (notes) => DETECT(notes).filter((c) => c.detector !== "impossible");
const noisy: Detect = (notes) => [
  ...DETECT(notes),
  ...notes.map((n) => ({
    noteId: n.id,
    detector: "spelling" as const,
    field: "title",
    evidence: "",
    related: [],
  })),
];

const noisyEverywhere: Detect = (notes) => [
  ...DETECT(notes),
  ...notes
    .filter((n) => n.path === "facts/roles/acme-intern-2025.md")
    .map((n) => ({ noteId: n.id, detector: "stale" as const, evidence: "", related: [] })),
];

describe("review detectors eval", () => {
  const { results, gates } = measure(CASES);

  it("holds recall and precision at the quality bar's floors", () => {
    expect(gates.map((g) => [g.name, g.measured, g.ok])).toEqual([
      ["Recall: seeded errors flagged", "1.00 (25/25)", true],
      ["Precision: new flags that name a seeded error", "1.00 (41/41)", true],
    ]);
  });

  it("keeps the baseline and everyday cases independently clean", () => {
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(measure(EVERYDAY).results.filter((r) => !r.ok)).toEqual([]);
  });

  it("fails under the recall floor when the detectors go quiet", () => {
    const [recall, precision] = measure(CASES, blind).gates;
    expect(recall).toMatchObject({ ok: false, measured: "0.52 (13/25)" });
    expect(precision?.ok).toBe(true);
  });

  it("fails under the precision floor when the detectors flag what isn't wrong", () => {
    const [recall, precision] = measure(CASES, noisy).gates;
    expect(recall?.ok).toBe(true);
    expect(precision?.ok).toBe(false);
    expect(measure(CASES, noisyEverywhere).gates[1]?.ok).toBe(false);
  });
});
