#!/usr/bin/env node
// `vp run test:bombadil`: a visitor who presses anything, let loose on the app with an invented student's record. What
// has to stay true meanwhile is in apps/web/test/bombadil.ts.
//   --seconds 45         how long
//   --stage standalone   an app that is already running (default: starts one and stops it after). Never prod.
//   --replay <trace>     do again what a failed run did
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { chromium } from "playwright";

import { seed, signInLink } from "./dev-auth.ts";
import { serve } from "./serve-standalone.ts";

const ROOT = join(import.meta.dirname, "..");

const { values } = parseArgs({
  options: {
    seconds: { type: "string", default: "45" },
    stage: { type: "string" },
    replay: { type: "string" },
  },
});

const stop = values.stage ? undefined : await serve();
try {
  const as = `bombadil-${Date.now().toString(36)}`;
  const { origin, token } = await signInLink(values.stage ?? "standalone");
  await seed(origin, token, as);
  const signedIn = await fetch(`${origin}/dev/sign-in?as=${as}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const cookie = signedIn.headers.get("set-cookie")?.split(";")[0];
  if (!signedIn.ok || !cookie) throw new Error(`/dev/sign-in answered ${signedIn.status}.`);
  const trace = join(mkdtempSync(join(tmpdir(), "kipi-bombadil-")), "trace.jsonl");
  const run = spawn(
    join(ROOT, "node_modules/.bin/bombadil"),
    [
      "browser",
      "test",
      `${origin}/`,
      join(ROOT, "apps/web/test/bombadil.ts"),
      "--headless",
      "--cookie",
      cookie,
      "--output-path",
      trace,
      ...(process.env["CI"] ? ["--no-sandbox"] : []),
      ...(values.replay
        ? ["--reproduce", values.replay]
        : ["--exit-on-violation", "--time-limit", `${values.seconds}s`]),
    ],
    { stdio: "inherit", env: { ...process.env, CHROME: chromium.executablePath() } },
  );
  const code = await new Promise<number | null>((resolve) => void run.on("close", resolve));
  if (code !== 0) {
    console.error(`\nDo it again: vp run test:bombadil --replay ${trace}`);
    process.exitCode = 1;
  }
} finally {
  await stop?.();
}
