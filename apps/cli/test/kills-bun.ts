// `bun test/kills-bun.ts <part> <parts> [--all]`: kills a daemon at every step of every kind of write (kills.ts), and
// prints what went wrong. A part of them by default; --all adds deletes, and both kinds of swap for each.
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AFTER, kill, SCENARIOS, slowest } from "./kills.ts";

const [part = "0", parts = "1", all] = Bun.argv.slice(2);
/** What the person does next, and whether the swap takes two steps. */
const usual = [
  ["nothing", false],
  ["saves again", true],
] as const;
const ways = all ? AFTER.flatMap((after) => [[after, false] as const, [after, true] as const]) : usual;
const runs = Object.entries(SCENARIOS)
  .flatMap(([name, scenario]) => ways.map(([after, inTwo]) => ({ name, scenario, after, inTwo })))
  .filter((_, i) => i % Number(parts) === Number(part));

// The daemon says what it couldn't undo. A kill that goes wrong says more below.
console.error = () => {};
const wrong: Array<string> = [];
let kills = 0;
/** Every scenario goes a step further together, so a slow machine (Windows in CI) gets less far into each. */
const enough = Date.now() + 60_000;
const folders = new Set<string>();
/** Windows won't remove a folder with an open file in it, and a daemon that was "killed" may close its own late. */
const clear = (path: string) => {
  try {
    rmSync(path, { recursive: true, force: true });
    folders.delete(path);
  } catch {}
};
/** Step by step through every scenario, a few at a time where starting a daemon is slow. */
const queue = runs.map((run) => ({ run, step: 1 }));
async function work(): Promise<void> {
  for (let next = queue.shift(); next && (all || Date.now() < enough); next = queue.shift()) {
    const { run, step } = next;
    const made: Array<string> = [];
    const folder = () => {
      const path = realpathSync(mkdtempSync(join(tmpdir(), "kipi-kill-")));
      made.push(path);
      folders.add(path);
      return path;
    };
    let more = true;
    try {
      more = await kill(run.scenario, step, run.after, run.inTwo, folder);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      wrong.push(
        `${run.name}, killed at step ${step}, then ${run.after}${run.inTwo ? ", in two steps" : ""}: ${why}`,
      );
    }
    kills++;
    made.forEach(clear);
    if (more) queue.push({ run, step: step + 1 });
  }
}
await Promise.all(Array.from({ length: process.platform === "win32" ? 2 : runs.length }, work));
[...folders].forEach(clear);
console.log(JSON.stringify({ kills, wrong, slowest }));
process.exit(0);
