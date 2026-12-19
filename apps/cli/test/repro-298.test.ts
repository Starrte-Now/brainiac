// #298: the local copy and index.db hold no file page text, so offline search can't answer the retrieval eval's four
// upload-only questions. Passes on main, asserting today's behaviour; repro-298-bun.ts runs it in the pinned Bun.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

const BUN = createRequire(import.meta.url).resolve("bun/bin/bun.exe");

it("#298 offline search has no document pages", () => {
  const out = execFileSync(BUN, [join(import.meta.dirname, "repro-298-bun.ts")], {
    encoding: "utf8",
    timeout: 120_000,
  });
  const result = JSON.parse(out);
  expect(result.ok, result.error).toBe(true);
});
