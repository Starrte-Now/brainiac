import { describe, expect, it } from "vite-plus/test";

import { END, FLAT, OUTS, PAPERS, poseAt, tracks } from "./poses.ts";

const linear = (t: number) => t;

describe.each([true, false])("the story's papers and machines (wide: %s)", (wide) => {
  const all = tracks(wide);
  const papers = PAPERS.map(({ name }) => name);
  const shown = (at: number) => [...papers, ...OUTS].filter((name) => poseAt(all[name], at, linear));

  it("starts with every paper and no machine, and ends with every machine", () => {
    expect(shown(0)).toEqual(papers);
    expect(shown(END)).toEqual(expect.arrayContaining([...OUTS]));
  });

  it("lays every paper flat before it breaks into dots", () => {
    for (const name of papers) {
      const pose = poseAt(all[name], FLAT, linear);
      expect(pose?.rx ?? 0).toBeCloseTo(0);
    }
  });

  it("stands every machine level", () => {
    for (const name of OUTS) {
      const pose = poseAt(all[name], END, linear);
      expect([pose?.rx ?? 0, pose?.rz ?? 0]).toEqual([0, 0]);
    }
  });

  it("never jumps between two moments of scrolling", () => {
    const steps = Array.from({ length: Math.floor(END * 200) }, (_, i) => i / 200);
    const jumps = Object.values(all).flatMap((track) =>
      steps.map((at) => {
        const [a, b] = [poseAt(track, at, linear), poseAt(track, at + 0.005, linear)];
        return a && b ? Math.abs(a.x - b.x) + Math.abs(a.y - b.y) : 0;
      }),
    );
    expect(Math.max(...jumps)).toBeLessThan(0.2);
  });
});

it("stands the machines on one line on a wide screen", () => {
  const all = tracks(true);
  expect(new Set(OUTS.map((name) => poseAt(all[name], END, linear)?.y)).size).toBe(1);
});
