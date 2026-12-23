import { describe, expect, it } from "vite-plus/test";

import { OUTS, PILE, poseAt, tracks } from "./poses.ts";

const linear = (t: number) => t;
const shown = (all: ReturnType<typeof tracks>, at: number) =>
  [...PILE, ...OUTS].filter((name) => poseAt(all[name], at, linear));

describe.each([true, false])("the story's papers (wide: %s)", (wide) => {
  const all = tracks(wide);

  it("starts with the pile and ends with the three places the number goes", () => {
    expect(shown(all, 0)).toEqual([...PILE]);
    expect(shown(all, 1)).toEqual([...OUTS]);
  });

  it("holds the transcript still while it is highlighted", () => {
    expect(poseAt(all.transcript, 0.3, linear)).toEqual(poseAt(all.transcript, 0.41, linear));
  });

  it("never jumps between two moments of scrolling", () => {
    const steps = Array.from({ length: 200 }, (_, i) => i / 200);
    const jumps = Object.values(all).flatMap((track) =>
      steps.map((at) => {
        const [a, b] = [poseAt(track, at, linear), poseAt(track, at + 0.005, linear)];
        return a && b ? Math.abs(a.x - b.x) + Math.abs(a.y - b.y) : 0;
      }),
    );
    expect(Math.max(...jumps)).toBeLessThan(0.2);
  });
});
