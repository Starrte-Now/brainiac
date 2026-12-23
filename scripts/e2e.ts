#!/usr/bin/env node
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { chromium } from "playwright";
import type { Browser, BrowserContext } from "playwright";

import { devUserId } from "../apps/worker/src/auth/identity.ts";
import { fixtureEmail, TAG_MAX } from "../apps/worker/src/dev.ts";
import { seed, signInLink } from "./dev-auth.ts";
import { scriptedAgent } from "./scenarios/agent.ts";
import { SCENARIOS } from "./scenarios/index.ts";
import type { Grants, Scenario } from "./scenarios/scenario.ts";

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
  const tag = name.slice(0, TAG_MAX - suffix.length - 2) + suffix;
  const { origin, url, token } = await signInLink(stage, { as: tag, next: scenario.next });
  const contexts: Array<BrowserContext> = [];
  const pageFor = async (as: string) => {
    const context = await browser.newContext();
    contexts.push(context);
    // Each account is new, so the first-visit tour would open over every scenario. This is what skipping it saves, under
    // the key the site reads before it knows who signed in and the one it reads after (apps/web/src/onboarding.ts).
    await context.addInitScript(
      (keys) => {
        for (const key of keys)
          if (localStorage.getItem(key) === null)
            localStorage.setItem(key, JSON.stringify({ tour: "skipped" }));
      },
      ["", devUserId(fixtureEmail(as) ?? "")].map((user) => `kipi:onboarding:${user}`),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_MS);
    return page;
  };
  // Playwright quotes the URL it was loading in errors, and CI logs are public; the link carries the token.
  const redact = (text: string) => text.replaceAll(token, "***");
  const account = {
    tag,
    agent: scriptedAgent(origin, token, tag, scenario.agent),
    freshAgent: () => scriptedAgent(origin, token, tag),
    another: async () => {
      const as = `${tag}-2`;
      const page = await pageFor(as);
      return {
        page,
        signIn: async (next: string) => {
          await page.goto((await signInLink(stage, { as, next })).url);
          await page.waitForURL((at) => !at.pathname.startsWith("/dev/"));
        },
        agent: (grants: Grants) => scriptedAgent(origin, token, as, grants),
      };
    },
  };

  const page = await pageFor(tag);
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
    // Playwright names what it was waiting for in its call log, under the line that says it timed out.
    const said = error instanceof Error ? error.message.split("\n") : [String(error)];
    const why = redact(
      [
        said[0],
        said.find((line) => line.includes("waiting for"))?.trim(),
        // What kept a click from landing, such as something lying over the button.
        said.findLast((line) => /intercepts pointer events|element is not|was detached/.test(line))?.trim(),
      ]
        .filter(Boolean)
        .join(" "),
    );
    const failure = `${current}: ${why}${alert ? `\n      page says: ${alert}` : ""}\n      screenshot: ${shot}`;
    console.log(`FAIL  ${name} › ${failure}`);
    return { name, failure, ...(inSteps && { step: current }) };
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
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
    return await Promise.all(all.map((name) => runScenario(browser, stage, name, opts.evidence)));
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
