import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";

import { type } from "arktype";
import { expect, it } from "vite-plus/test";

const BUN = createRequire(import.meta.url).resolve("bun/bin/bun.exe");
const PARTS = 4;
const Report = type({ kills: "number", wrong: "string[]", slowest: "number" });

const reports = await Promise.all(
  Array.from({ length: PARTS }, async (_, part) => {
    const script = join(import.meta.dirname, "kills-bun.ts");
    const { stdout } = await promisify(execFile)(BUN, [script, String(part), String(PARTS)], {
      timeout: 180_000,
    });
    return Report.assert(JSON.parse(stdout));
  }),
);

it("a daemon killed at any step of any write loses nothing, deletes nothing and settles on its next start", () => {
  console.log(`The slowest wait took ${Math.max(...reports.map((report) => report.slowest))}ms.`);
  expect(reports.flatMap((report) => report.wrong)).toEqual([]);
  expect(reports.reduce((all, report) => all + report.kills, 0)).toBeGreaterThan(40);
});
