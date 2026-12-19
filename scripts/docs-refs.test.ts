import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import { describe, expect, it } from "vite-plus/test";

// Docs and skills name files, folders and CLI commands that agents then open or run. When code moves, the text
// goes stale quietly, so every name is checked against the repo.
const ROOT = join(import.meta.dirname, "..");
// Fixture notes are a person's own writing, and the render NOTICE names paths in T3 Code, where it came from.
const SKIPPED = /^(fixtures\/|evals\/retrieval\/record\/|packages\/render\/NOTICE\.md$)/;
const docs = execFileSync("git", ["ls-files", "-z", "*.md"], { cwd: ROOT, encoding: "utf8" })
  .split("\0")
  .filter((path) => path && !SKIPPED.test(path) && existsSync(join(ROOT, path)));
const text = (path: string) => readFileSync(join(ROOT, path), "utf8");

const TOP =
  /^(apps|packages|scripts|docs|evals|infra|oxlint-plugin-brainiac|\.agents|\.github|fixtures|patches)\//;
// Build output, present only after a build.
const BUILT = /(^|\/)dist(\/|$)/;

describe("docs", () => {
  it("every repo path in backticks", () => {
    const missing = docs.flatMap((doc) =>
      [...text(doc).matchAll(/`([^`\s]+)`/g)]
        .map((match) => (match[1] ?? "").split(/[:#]/)[0]?.replace(/[.,]$/, "") ?? "")
        .filter((path) => TOP.test(path) && !/[*<>{}$]/.test(path) && !BUILT.test(path))
        .filter((path) => !existsSync(join(ROOT, path)))
        .map((path) => `${doc}: ${path}`),
    );
    expect(missing).toEqual([]);
  });

  it("every relative link", () => {
    const missing = docs.flatMap((doc) =>
      [
        ...text(doc)
          .replaceAll(/`[^`]*`/g, "")
          .matchAll(/\]\(([^)\s]+)\)/g),
      ]
        .map((match) => match[1] ?? "")
        .filter((link) => !/^([a-z]+:|#)/.test(link))
        .map((link) => join(dirname(join(ROOT, doc)), link.split("#")[0] ?? ""))
        // A link that leaves the repo is one of GitHub's own pages (`../../projects`).
        .filter((target) => !relative(ROOT, target).startsWith("..") && !existsSync(target))
        .map((target) => `${doc}: ${relative(ROOT, target)}`),
    );
    expect(missing).toEqual([]);
  });

  it("every page under docs/ in its index", () => {
    const index = text("docs/README.md");
    const unlisted = docs
      .filter((doc) => doc.startsWith("docs/") && doc !== "docs/README.md")
      .filter((doc) => !index.includes(`](${doc.slice("docs/".length)})`));
    expect(unlisted).toEqual([]);
  });

  it("no em dashes", () => {
    const dashed = docs.filter((doc) => text(doc).includes(String.fromCodePoint(0x20_14)));
    expect(dashed, "use a period, comma, colon or parentheses").toEqual([]);
  });

  it("every brainiac command", () => {
    const usage = /const USAGE = `([^`]*)`/.exec(text("apps/cli/src/main.ts"))?.[1] ?? "";
    const commands = new Set([...usage.matchAll(/^brainiac (\S+)/gm)].map((match) => match[1]));
    expect(commands.size).toBeGreaterThan(0);
    // security.md says there is no `brainiac with`, on purpose.
    commands.add("with");
    const unknown = docs.flatMap((doc) =>
      [...text(doc).matchAll(/`brainiac ([a-z][a-z-]*)/g)]
        .filter((match) => !commands.has(match[1]))
        .map((match) => `${doc}: brainiac ${match[1]}`),
    );
    expect(unknown).toEqual([]);
  });
});
