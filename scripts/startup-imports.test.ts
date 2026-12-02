// What the Worker and the CLI load before they do anything, read from their source: every module a chain of static
// imports reaches from the entry point. Two fixed bugs are rules about that set. Cloudflare refuses a deploy whose
// startup takes over a second of CPU, so the Worker loads the MCP SDK, Clerk and dev sign-in on first use (#171);
// and `brainiac mcp serve` must answer an agent in milliseconds, so the CLI's entry loads none of its commands
// (#185). Neither had a check, and the first came back unnoticed when a constant was imported from the MCP handler.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vite-plus/test";

const ROOT = join(import.meta.dirname, "..");

// `import type` and `export type` are erased; everything else stays an import, even `import { type A } from`, which
// the repo's `verbatimModuleSyntax` keeps as a load of the module.
const IMPORTS = [
  /^import\s+(?!type[\s{])(?:[^;"'()=]+?\s+from\s+)?["']([^"']+)["']/gm,
  /^export\s+(?!type[\s{])(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+["']([^"']+)["']/gm,
];

/** The source file a workspace package's entry (`@brainiac/base`, `@brainiac/base/mcp`) names, if it is one. */
function workspaceFile(specifier: string): string | undefined {
  const [, name, sub = ""] = /^@brainiac\/([^/]+)(\/.*)?$/.exec(specifier) ?? [];
  if (!name) return undefined;
  const dir = join(ROOT, "packages", name);
  const pkg: unknown = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const exports: unknown = pkg && typeof pkg === "object" && "exports" in pkg ? pkg.exports : undefined;
  const entry: unknown = exports && typeof exports === "object" ? Reflect.get(exports, `.${sub}`) : undefined;
  const file: unknown =
    typeof entry === "string"
      ? entry
      : entry && typeof entry === "object"
        ? Reflect.get(entry, "default")
        : undefined;
  if (typeof file !== "string")
    throw new Error(`${specifier} names no source file in ${name}'s package.json.`);
  return resolve(dir, file);
}

/** Every source file static imports reach from `entry`, and every package they load from outside the repo. */
function loadedAtStartup(entry: string) {
  const files = new Set<string>();
  const packages = new Set<string>();
  const walk = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const text = readFileSync(file, "utf8");
    for (const pattern of IMPORTS)
      for (const [, specifier = ""] of text.matchAll(pattern)) {
        if (specifier.startsWith(".")) {
          const next = resolve(dirname(file), specifier);
          if (!existsSync(next))
            throw new Error(`${relative(ROOT, file)} imports ${specifier}, which isn't a file.`);
          walk(next);
        } else {
          const inRepo = workspaceFile(specifier);
          if (inRepo) walk(inRepo);
          else packages.add(specifier);
        }
      }
  };
  walk(join(ROOT, entry));
  return { files: new Set([...files].map((file) => relative(ROOT, file))), packages };
}

describe("what loads at startup", () => {
  it("keeps the MCP SDK, Clerk and dev sign-in out of the Worker's startup, and every package in it accounted for", () => {
    const { files, packages } = loadedAtStartup("apps/worker/src/index.ts");
    // Loaded by `await import(...)` on the first request that needs them.
    for (const lazy of [
      "apps/worker/src/mcp/handler.ts",
      "apps/worker/src/dev.ts",
      "packages/base/src/mcp.ts",
    ])
      expect(files.has(lazy), `${lazy} is loaded at startup`).toBe(false);
    for (const heavy of ["@modelcontextprotocol/server", "@clerk/backend"])
      expect(packages.has(heavy), `${heavy} is loaded at startup`).toBe(false);
    // Every package startup pays for. A new one belongs here only once its startup cost is known to be small.
    const paidFor = new Set([
      "arktype",
      "cloudflare:workers",
      "jose",
      "node:crypto",
      "node:zlib",
      "pg",
      "yaml",
    ]);
    expect([...packages].filter((name) => !paidFor.has(name))).toEqual([]);
    // The walk really followed the graph: the record and its tools are there.
    expect(files.has("apps/worker/src/base.ts") && files.has("packages/base/src/tools.ts")).toBe(true);
  });

  it("loads none of the CLI's commands before it knows which one was asked for", () => {
    const { files, packages } = loadedAtStartup("apps/cli/src/main.ts");
    expect([...packages].filter((name) => !name.startsWith("node:"))).toEqual([]);
    for (const command of ["daemon", "imports", "offline", "filing", "commands", "disk", "state"])
      expect(files.has(`apps/cli/src/${command}.ts`), `${command}.ts is loaded at startup`).toBe(false);
    // What it does load stays a handful of files: the entry, its settings, and the stdio bridge to /mcp.
    expect(files.size).toBeLessThanOrEqual(8);
    expect(files.has("apps/cli/src/mcp.ts")).toBe(true);
  });
});
