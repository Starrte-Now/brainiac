import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

type CaseResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

const BUN = createRequire(import.meta.url).resolve("bun/bin/bun.exe");

const results: Record<string, CaseResult> = JSON.parse(
  execFileSync(BUN, [join(import.meta.dirname, "bun.ts")], { encoding: "utf8", timeout: 240_000 }),
);

describe(`daemon on a real filesystem (${process.platform})`, () => {
  it.each(Object.keys(results))("%s", (name) => expect(results[name]).toEqual({ ok: true }));
});
