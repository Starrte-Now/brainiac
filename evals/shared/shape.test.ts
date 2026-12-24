import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

// Every eval runs as `vp run eval:<name>`, has its graders tested, and is run by CI without paying for a model.
const EVALS = join(import.meta.dirname, "..");
const ROOT = join(EVALS, "..");
const names = readdirSync(EVALS).filter((name) => existsSync(join(EVALS, name, "run.ts")));
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** `bench` runs the other evals on two versions and has no cases. `review-detectors` is a test, whole. */
const NO_CASES = new Set(["bench"]);
const NOT_IN_CI = new Set(["bench", "review-detectors"]);

it.each(names)("%s has a script, tested graders and a free run in CI", (name) => {
  expect(read("package.json")).toContain(`"eval:${name}": "node evals/${name}/run.ts"`);
  expect(NO_CASES.has(name) || existsSync(join(EVALS, name, "cases.test.ts"))).toBe(true);
  expect(NOT_IN_CI.has(name) || read(".github/workflows/ci.yml").includes(`vp run eval:${name} `)).toBe(true);
});
