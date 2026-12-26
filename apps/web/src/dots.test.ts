import { expect, it } from "vite-plus/test";

import { dotNear, dotsFor, HALF, pathOf } from "./dots.ts";

it("has a dot for every note, whole and apart, however many there are", () => {
  for (const count of [1, 2, 3, 6, 7, 8, 23, 50, 51, 600, 3000]) {
    const { pitch, at } = dotsFor(count);
    expect(at).toHaveLength(count);
    for (const { x, y } of at) expect(Math.hypot(x, y) + pitch / 2).toBeLessThanOrEqual(HALF);
    expect(new Set(at.map(({ x, y }) => `${x.toFixed(2)} ${y.toFixed(2)}`)).size).toBe(count);
  }
  expect(dotsFor(0).at).toEqual([]);
});

it("is the Kipi mark at seven notes", () => {
  const { at } = dotsFor(7);
  const rows = Map.groupBy(at, ({ y }) => y);
  expect([...rows.values()].map((row) => row.length)).toEqual([3, 2, 2]);
  // The large one stands apart at the lower right.
  expect(at.at(-1)?.x).toBe(at[2]?.x);
});

it("finds the dot under a finger, and none out on the rim", () => {
  const dots = dotsFor(50);
  const third = dots.at[3];
  expect(third && dotNear(dots, third.x + 3, third.y - 3)).toBe(3);
  expect(dotNear(dots, HALF, HALF)).toBeUndefined();
});

it("draws only the dots it is asked for", () => {
  expect(pathOf(dotsFor(50), [0, 4], 4).match(/M/g)).toHaveLength(2);
  expect(pathOf(dotsFor(50), [], undefined)).toBe("");
});
