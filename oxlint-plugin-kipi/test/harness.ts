import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, it } from "vite-plus/test";

const ROOT = join(import.meta.dirname, "..", "..");
const FIXTURES = join(import.meta.dirname, "..", ".fixtures");

interface Report {
  readonly number_of_files: number;
  readonly diagnostics: ReadonlyArray<{ readonly code?: string; readonly filename: string }>;
}

/** Lints every case of a rule in one run, each in its own folder: starting the linter costs far more than a file. */
export function ruleHarness(rule: string) {
  const folder = join(FIXTURES, rule);
  const files: Array<{ readonly file: string; readonly source: string }> = [];
  const flagged = new Set<string>();

  beforeAll(() => {
    try {
      for (const { file, source } of files) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, source);
      }
      const run = spawnSync(
        join(ROOT, "node_modules/.bin/vp"),
        ["lint", "--format", "json", ...files.map(({ file }) => file)],
        { cwd: ROOT, encoding: "utf8" },
      );
      const report: Report = JSON.parse(run.stdout);
      if (report.number_of_files !== files.length)
        throw new Error(`linted ${report.number_of_files} of ${files.length} cases\n${run.stderr}`);
      for (const { code, filename } of report.diagnostics)
        if (code === `kipi(${rule})`) flagged.add(join(ROOT, filename));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  const add = (source: string, path = "case.ts") => {
    const file = join(folder, String(files.length), path);
    files.push({ file, source });
    return file;
  };
  return {
    valid: (name: string, source: string, path?: string) => {
      const file = add(source, path);
      it(`valid: ${name}`, ({ expect }) => expect([...flagged]).not.toContain(file));
    },
    invalid: (name: string, source: string, path?: string) => {
      const file = add(source, path);
      it(`invalid: ${name}`, ({ expect }) => expect([...flagged]).toContain(file));
    },
  };
}
