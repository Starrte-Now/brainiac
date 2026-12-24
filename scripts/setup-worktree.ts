#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const run = (cmd: string, args: Array<string>) =>
  spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit" }).status === 0;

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
  // Every checkout shares the dev stage, but Alchemy writes the vault key's local value only where it made the key.
  // Without it, each upload here fails with `Secret "kipi_vault_key_dev_<you>" not found`.
  const localSecrets = join(".alchemy", "local", "secrets-store");
  if (main !== ROOT && existsSync(join(main, localSecrets)) && !existsSync(join(ROOT, localSecrets))) {
    cpSync(join(main, localSecrets), join(ROOT, localSecrets), { recursive: true });
    console.log("copied the dev vault key from the main checkout");
  }
  if (!run("doppler", ["setup", "--no-interactive"])) {
    console.warn("WARN: Doppler isn't set up here. See infra/README.md, Secrets.");
  }
  if (!run("pnpm", ["exec", "playwright", "install", "chromium"])) {
    console.warn(
      "WARN: Playwright's Chromium didn't install; `vp run e2e` and `vp run test:browser` won't run.",
    );
  }
  mkdirSync(join(main, ".repos"), { recursive: true });
  const synced = run("node", ["scripts/sync-reference-repos.ts", "--root", main, "--missing"]);
  if (main !== ROOT && existsSync(join(main, ".repos")) && !existsSync(join(ROOT, ".repos"))) {
    symlinkSync(join(main, ".repos"), join(ROOT, ".repos"));
  }
  if (!synced) {
    console.warn(
      `WARN: some reference repos are missing. Retry with: node scripts/sync-reference-repos.ts --root ${main} --missing`,
    );
  }
}
