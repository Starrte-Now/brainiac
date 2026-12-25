#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const ROOT = join(import.meta.dirname, "..");

const git = (args: Array<string>, separator = "\n") => {
  const out = spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${out.stderr.trim()}`);
  return out.stdout.split(separator).filter(Boolean);
};

function changedFiles(from: string): Array<string> {
  // -z: paths come NUL-separated and unquoted, so one with spaces or non-ASCII letters still matches the rules below.
  const files = [
    // --no-renames: a moved file counts at both paths, so moving one out of a watched folder still picks its tests.
    ...git(["diff", "--name-only", "--no-renames", "-z", from], "\0"),
    ...git(["ls-files", "-z", "--others", "--exclude-standard"], "\0"),
  ];
  return [...new Set(files)].toSorted();
}

const REACHES_A_WORKER =
  /^(apps\/(worker|ocr|typst|reader)\/|packages\/|scripts\/(bundle|ocr|typst|reader)-worker\.ts$)/;
const READ_BY_PATH = /^(fixtures\/|apps\/cli\/plugin\/|infra\/migrations\/)/;
const REACHES_THE_SITE = /^(apps\/web\/|packages\/|fixtures\/)/;
const LINTS_EVERYTHING = /^(oxlint-plugin-kipi\/|vite\.config\.ts$|package\.json$|pnpm-lock\.yaml$)/;

function bundledSuites(): Array<string> {
  return ["apps", "packages"].flatMap((top) =>
    readdirSync(join(ROOT, top), { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".test.ts") && !path.includes("node_modules"))
      .map((path) => `${top}/${path}`)
      .filter((path) =>
        /scripts\/(bundle|ocr|typst|reader)-worker\.ts/.test(readFileSync(join(ROOT, path), "utf8")),
      ),
  );
}

export function testsFor(changed: ReadonlyArray<string>, suites: ReadonlyArray<string>) {
  return {
    all: changed.some((path) => READ_BY_PATH.test(path)),
    lintAll: changed.some((path) => LINTS_EVERYTHING.test(path)),
    bundled: changed.some((path) => REACHES_A_WORKER.test(path)) ? [...suites] : [],
    browser: changed.some((path) => REACHES_THE_SITE.test(path)),
  };
}

function run(name: string, cmd: string, args: Array<string>): boolean {
  console.log(`\n▸ ${name}: ${cmd} ${args.join(" ")}`);
  const ok = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit" }).status === 0;
  if (!ok) console.log(`✗ ${name} failed`);
  return ok;
}

function main() {
  const { values } = parseArgs({ options: { base: { type: "string", default: "origin/main" } } });
  const [from] = git(["merge-base", values.base, "HEAD"]);
  if (!from) throw new Error(`No merge base with ${values.base}. Fetch it first: git fetch origin main`);
  const changed = changedFiles(from);
  if (changed.length === 0) {
    console.log(`Nothing changed since ${values.base}.`);
    return;
  }
  console.log(`${changed.length} files changed since ${values.base}.`);
  const tests = testsFor(changed, bundledSuites());
  const present = changed.filter((path) => existsSync(join(ROOT, path)));
  const results = [
    tests.lintAll
      ? run("Format and lint (all: the lint rules changed)", "vp", ["check"])
      : present.length === 0 ||
        run("Format and lint", "vp", ["check", "--no-error-on-unmatched-pattern", ...present]),
    run("Typecheck", "vp", ["run", "typecheck"]),
    tests.all
      ? run("Tests (all: a file tests read from disk changed)", "vp", ["test", "run"])
      : run("Tests", "vp", [
          "test",
          "run",
          "--changed",
          from,
          "--passWithNoTests",
          ...tests.bundled.flatMap((suite) => ["--exclude", suite]),
        ]) &&
        (tests.bundled.length === 0 || run("Bundled Worker tests", "vp", ["test", "run", ...tests.bundled])),
    !tests.browser || run("Browser tests", "vp", ["run", "test:browser"]),
    run("Unused code", "vp", ["run", "knip"]),
  ];
  if (results.includes(false)) process.exitCode = 1;
}

if (import.meta.main) main();
