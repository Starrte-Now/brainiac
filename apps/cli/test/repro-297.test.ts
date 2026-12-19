// #297: offline, the CLI's MCP answers describe/query/get/search from the last acknowledged copy, labelled only
// with offline and syncedAt, and refuses ask (context and verify) and related. Passes on main, asserting today's
// behaviour; repro-297-bun.ts runs it in the pinned Bun (the daemon needs bun:sqlite).
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

const BUN = createRequire(import.meta.url).resolve("bun/bin/bun.exe");

it("#297 offline MCP answers reads from the copy and refuses ask", () => {
  const out = execFileSync(BUN, [join(import.meta.dirname, "repro-297-bun.ts")], {
    encoding: "utf8",
    timeout: 120_000,
  });
  const result = JSON.parse(out);
  expect(result.ok, result.error).toBe(true);
});
