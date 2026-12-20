import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { it } from "vite-plus/test";

const ROOT = join(import.meta.dirname, "..", "..");
const FIXTURES = join(import.meta.dirname, "..", ".fixtures");

function lint(source: string, name: string, path = `${name.replaceAll(/\W+/g, "-")}.ts`): string {
  const file = join(FIXTURES, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  try {
    const run = spawnSync(join(ROOT, "node_modules/.bin/vp"), ["lint", file], {
      cwd: ROOT,
      encoding: "utf8",
    });
    return `${run.stdout}${run.stderr}`;
  } finally {
    rmSync(file, { force: true });
  }
}

export function ruleHarness(rule: string) {
  const tag = `kipi(${rule})`;
  return {
    valid: (name: string, source: string, path?: string) =>
      it(`valid: ${name}`, ({ expect }) => expect(lint(source, name, path)).not.toContain(tag)),
    invalid: (name: string, source: string, path?: string) =>
      it(`invalid: ${name}`, ({ expect }) => expect(lint(source, name, path)).toContain(tag)),
  };
}
