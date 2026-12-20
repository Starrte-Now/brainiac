#!/usr/bin/env node
// Runs when T3 Code creates a worktree (t3.json): install, link the main checkout's .env, and share
// reference repos cloned once into the main checkout.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const run = (cmd: string, args: Array<string>) =>
  spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit" }).status === 0;

/** The main checkout of this repo (the parent of the shared .git directory). */
export function mainCheckout(): string | undefined {
  const out = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return out.status === 0 ? dirname(out.stdout.trim()) : undefined;
}

if (import.meta.main) {
  if (!run("vp", ["i"])) process.exit(1);
  const main = mainCheckout() ?? ROOT;
  const env = join(main, ".env");
  if (main !== ROOT && existsSync(env) && !existsSync(join(ROOT, ".env"))) {
    symlinkSync(env, join(ROOT, ".env"));
    console.log("linked .env from the main checkout");
  }
  // Project and config come from doppler.yaml; the login is scoped to the folder above all worktrees.
  if (!run("doppler", ["setup", "--no-interactive"])) {
    console.warn("WARN: Doppler isn't set up here. See docs/operations/00_development.md#secrets.");
  }
  // The browser the scenarios and browser tests drive, at the build this checkout's Playwright pins: its headless
  // shell, and the full Chromium the extension's scenario loads the extension in. Kept once per machine, so this
  // downloads only when the pin moved; without it every one of them fails at launch.
  if (!run("pnpm", ["exec", "playwright", "install", "chromium"])) {
    console.warn(
      "WARN: Playwright's Chromium didn't install; `vp run e2e` and `vp run test:browser` won't run.",
    );
  }
  // This worktree's own sync script, aimed at the main checkout, so it works even when main is older.
  // The shared folder exists before cloning, so the link is made even if every clone fails offline.
  mkdirSync(join(main, ".repos"), { recursive: true });
  const synced = run("node", ["scripts/sync-reference-repos.ts", "--root", main, "--missing"]);
  if (main !== ROOT && existsSync(join(main, ".repos")) && !existsSync(join(ROOT, ".repos"))) {
    symlinkSync(join(main, ".repos"), join(ROOT, ".repos"));
  }
  if (!synced) {
    // Reference repos are optional for building; say so loudly instead of failing the worktree.
    console.warn(
      `WARN: some reference repos are missing. Retry with: node scripts/sync-reference-repos.ts --root ${main} --missing`,
    );
  }
}
