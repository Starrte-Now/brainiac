// What the Worker and the CLI load before they do anything, read from their source: every module a chain of static
// imports reaches from the entry point. Two fixed bugs are rules about that set. Cloudflare refuses a deploy whose
// startup takes over a second of CPU, so the Worker loads the MCP SDK, Clerk and dev sign-in on first use (#171);
// and `kipi mcp serve` must answer an agent in milliseconds, so the CLI's entry loads none of its commands
// (#185). Neither had a check, and the first came back unnoticed when a constant was imported from the MCP handler.
import * as S from "effect/Schema";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { WORKER_FLAGS } from "../apps/worker/flags.ts";
import { Miniflare } from "./miniflare.ts";

const ROOT = join(import.meta.dirname, "..");

// `import type` and `export type` are erased; everything else stays an import, even `import { type A } from`, which
// the repo's `verbatimModuleSyntax` keeps as a load of the module.
const IMPORTS = [
  /^import\s+(?!type[\s{])(?:[^;"'()=]+?\s+from\s+)?["']([^"']+)["']/gm,
  /^export\s+(?!type[\s{])(?:\*(?:\s+as\s+[\w$]+)?|\{[^}]*\})\s+from\s+["']([^"']+)["']/gm,
];

function workspaceFile(specifier: string): string | undefined {
  const [, name, sub = ""] = /^@kipi\/([^/]+)(\/.*)?$/.exec(specifier) ?? [];
  if (!name) return undefined;
  const dir = join(ROOT, "packages", name);
  const pkg = S.decodeSync(S.fromJsonString(S.Struct({ exports: S.JsonObject })))(
    readFileSync(join(dir, "package.json"), "utf8"),
  );
  const entry = pkg.exports[`.${sub}`];
  const file = S.is(S.JsonObject)(entry) ? entry["default"] : entry;
  if (typeof file !== "string")
    throw new Error(`${specifier} names no source file in ${name}'s package.json.`);
  return resolve(dir, file);
}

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
    for (const lazy of [
      "apps/worker/src/mcp/handler.ts",
      "apps/worker/src/dev.ts",
      "packages/base/src/mcp.ts",
    ])
      expect(files.has(lazy), `${lazy} is loaded at startup`).toBe(false);
    for (const heavy of ["@modelcontextprotocol/server", "@clerk/backend"])
      expect(packages.has(heavy), `${heavy} is loaded at startup`).toBe(false);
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
    expect(files.has("apps/worker/src/base.ts") && files.has("packages/base/src/tools.ts")).toBe(true);
  });

  // ArkType compiles its validators wherever it can, which #399 found was a quarter of the Worker's startup.
  it("can't generate code at the Worker's startup, so its validators aren't compiled there", async () => {
    const mf = new Miniflare({
      modules: true,
      compatibilityDate: "2026-07-30",
      compatibilityFlags: WORKER_FLAGS,
      script: `let said = "allowed"; try { new Function("return false")(); } catch { said = "refused"; }
        export default { fetch: () => new Response(said) };`,
    });
    try {
      expect(await (await mf.dispatchFetch("http://worker/")).text()).toBe("refused");
    } finally {
      await mf.dispose();
    }
  });

  it("loads none of the CLI's commands before it knows which one was asked for", () => {
    const { files, packages } = loadedAtStartup("apps/cli/src/main.ts");
    expect([...packages].filter((name) => !name.startsWith("node:"))).toEqual([]);
    for (const command of ["daemon", "imports", "offline", "filing", "commands", "disk", "state"])
      expect(files.has(`apps/cli/src/${command}.ts`), `${command}.ts is loaded at startup`).toBe(false);
    expect(files.size).toBeLessThanOrEqual(8);
    expect(files.has("apps/cli/src/mcp.ts")).toBe(true);
  });

  it("loads no package for the CLI's hook, which runs before every tool call an agent makes", () => {
    const { packages } = loadedAtStartup("apps/cli/src/hook.ts");
    expect([...packages].filter((name) => !name.startsWith("node:"))).toEqual([]);
  });

  it("splits the compiled CLI, so a command never waits for the code of the others", () => {
    const { scripts } = S.decodeSync(S.fromJsonString(S.Struct({ scripts: S.Struct({ build: S.String }) })))(
      readFileSync(join(ROOT, "apps/cli/package.json"), "utf8"),
    );
    expect(scripts.build).toContain("--compile --splitting");
  });
});
