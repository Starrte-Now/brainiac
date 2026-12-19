// #295 on both engines: a note whose index job used up MAX_ATTEMPTS is out of search with nothing showing or
// retrying it. Passes on main, asserting today's behaviour (repro-295-cases.ts).
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";

const BUN = createRequire(import.meta.url).resolve("bun/bin/bun.exe");

describe("#295 a note whose index job hits MAX_ATTEMPTS", () => {
  it("bun:sqlite", () => {
    const out = execFileSync(BUN, [join(import.meta.dirname, "repro-295-bun.ts")], { encoding: "utf8" });
    const result = JSON.parse(out);
    expect(result.ok, result.error).toBe(true);
  });

  describe("Durable Object SQLite (workerd)", () => {
    let mf: Miniflare;
    beforeAll(async () => {
      mf = new Miniflare({
        modules: true,
        script: await bundleWorker(join(import.meta.dirname, "repro-295-workerd.ts")),
        compatibilityDate: "2026-07-30",
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: { RUNNER: { className: "ReproRunner", useSQLite: true } },
      });
    });
    afterAll(() => mf.dispose());

    it("workerd", async () => {
      const runners = await mf.getDurableObjectNamespace("RUNNER");
      const response = await runners.get(runners.idFromName("repro-295")).fetch("http://runner/");
      const result = (await response.json()) as { ok: boolean; error?: string };
      expect(result.ok, result.error).toBe(true);
    });
  });
});
