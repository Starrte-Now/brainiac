import { rmSync } from "node:fs";

import { cases, folders, NOT_ON_WINDOWS, runCase } from "./cases.ts";
import type { CaseResult } from "./cases.ts";

const only = Bun.argv.slice(2);
const results: Record<string, CaseResult> = {};
/** A case waiting for something that never comes is named, rather than taking every other result with it. */
const LONGEST_MS = 20_000;
const never = async (): Promise<CaseResult> => {
  await Bun.sleep(LONGEST_MS);
  return { ok: false, error: `It never finished in ${LONGEST_MS / 1_000} s.` };
};
for (const name of Object.keys(cases)) {
  if (process.platform === "win32" && NOT_ON_WINDOWS.has(name)) continue;
  if (only.length === 0 || only.some((part) => name.includes(part)))
    results[name] = await Promise.race([runCase(name), never()]);
}
// A failed case may leave its daemon running, and Windows won't remove a folder with an open file. That is a result
// of its own, so it never hides the case that failed.
const stuck = folders.flatMap((folder) => {
  try {
    rmSync(folder, { recursive: true, force: true });
    return [];
  } catch (error) {
    return [String(error)];
  }
});
results["every case lets go of its folder"] =
  stuck.length === 0 ? { ok: true } : { ok: false, error: stuck.join("\n") };
console.log(JSON.stringify(results));
process.exit(0);
