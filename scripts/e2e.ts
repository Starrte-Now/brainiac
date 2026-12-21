#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { chromium } from "playwright";
import type { Browser } from "playwright";

import { TAG_MAX } from "../apps/worker/src/dev.ts";
import { seed, signInLink } from "./dev-auth.ts";
import { scriptedAgent } from "./scenarios/agent.ts";
import { SCENARIOS } from "./scenarios/index.ts";
import type { Scenario } from "./scenarios/scenario.ts";

const STEP_MS = 15_000;

export type ScenarioName = keyof typeof SCENARIOS;

export const isScenario = (name: string): name is ScenarioName => Object.hasOwn(SCENARIOS, name);

export interface Outcome {
  readonly name: string;
  readonly failure?: string;
  readonly step?: string;
}

async function runScenario(
  browser: Browser,
  stage: string,
  name: ScenarioName,
  evidence: string | undefined,
): Promise<Outcome> {
  const scenario: Scenario = SCENARIOS[name];
  const suffix = `-${Date.now().toString(36)}`;
  const tag = name.slice(0, TAG_MAX - suffix.length) + suffix;
  const { origin, url, token } = await signInLink(stage, { as: tag, next: scenario.next });
  // Playwright quotes the URL it was loading in errors, and CI logs are public; the link carries the token.
  const redact = (text: string) => text.replaceAll(token, "***");
  const account = {
    tag,
    agent: scriptedAgent(origin, token, tag, scenario.agent),
    freshAgent: () => scriptedAgent(origin, token, tag),
  };

  const context = await browser.newContext();
  await context.addInitScript(() => {
    // oxlint-disable-next-line typescript/unbound-method -- kept to call with the storage as `this`, below.
    const getItem = Storage.prototype.getItem;
    Storage.prototype.getItem = function (this: Storage, key: string) {
      const value = getItem.call(this, key);
      return value === null && key.startsWith("kipi:onboarding:")
        ? JSON.stringify({ tour: "skipped", ticked: [] })
        : value;
    };
  });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  if (evidence) mkdirSync(join(evidence, name), { recursive: true });

  let current = "seed the record";
  let inSteps = false;
  try {
    if (!scenario.empty) await seed(origin, token, tag);
    current = "sign in with the dev link";
    await page.goto(url);
    await page.waitForURL((at) => !at.pathname.startsWith("/dev/"));
    const session = await page.request.get(`${origin}/api/session`);
    if (!session.ok())
      throw new Error(`the dev sign-in left no session (/api/session answered ${session.status()})`);
    inSteps = true;
    for (const step of scenario.steps) {
      current = step.name;
      await step.run(page, account);
      if (evidence)
        await page
          .screenshot({ path: join(evidence, name, `${step.name.replaceAll(/\W+/g, "-")}.png`) })
          .catch((error: unknown) => console.warn(`      no screenshot of ${step.name}: ${String(error)}`));
      console.log(`ok    ${name} › ${step.name}`);
    }
    return { name };
  } catch (error) {
    const shot = join(evidence ?? tmpdir(), `${tag}-failed.png`);
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
    const alert = await page
      .locator("#error")
      .textContent({ timeout: 1_000 })
      .catch(() => "");
    const why = redact(error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error));
    const failure = `${current}: ${why}${alert ? `\n      page says: ${alert}` : ""}\n      screenshot: ${shot}`;
    console.log(`FAIL  ${name} › ${failure}`);
    return { name, failure, ...(inSteps && { step: current }) };
  } finally {
    await context.close();
  }
}

export async function runScenarios(
  stage: string,
  names: ReadonlyArray<ScenarioName>,
  opts: { readonly headed?: boolean | undefined; readonly evidence?: string | undefined } = {},
): Promise<Array<Outcome>> {
  const browser = await chromium.launch({ headless: !opts.headed });
  try {
    const all = names.length > 0 ? names : Object.keys(SCENARIOS).filter(isScenario);
    if (stage === "standalone" || stage === "local")
      return await Promise.all(all.map((name) => runScenario(browser, stage, name, opts.evidence)));
    const outcomes: Array<Outcome> = [];
    for (const name of all) outcomes.push(await runScenario(browser, stage, name, opts.evidence));
    return outcomes;
  } finally {
    await browser.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      stage: { type: "string" },
      scenario: { type: "string", multiple: true },
      headed: { type: "boolean" },
      evidence: { type: "string" },
    },
  });
  if (!values.stage) throw new Error("Pass --stage, e.g. --stage pr-12 or --stage local.");
  const names = values.scenario ?? [];
  const unknown = names.filter((name) => !isScenario(name));
  if (unknown.length > 0)
    throw new Error(`No scenario ${unknown.join(", ")}; there are ${Object.keys(SCENARIOS).join(", ")}.`);
  const outcomes = await runScenarios(values.stage, names.filter(isScenario), values);
  const failed = outcomes.filter((outcome) => outcome.failure);
  console.log(`\n${outcomes.length - failed.length} of ${outcomes.length} scenarios passed.`);
  if (failed.length > 0) process.exitCode = 1;
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
