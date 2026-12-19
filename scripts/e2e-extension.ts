#!/usr/bin/env node
// `vp run e2e:extension --stage <stage|local|standalone>`: the browser extension's fill, end to end, in a real
// Chromium with the built extension loaded. An agent asks for a portal's login to be filled; she saved the password
// to ask for her passkey each time, so pressing Fill opens the site's page for it; she approves there, and only then
// do the values land in the portal's form. It covers what unit tests can't: the service worker, its requests to the
// site as the extension's own origin with her session, the site's passkey page handing the approval back, and the
// values reaching the page.
//   --headed   show the browser
// Chrome asks the person before an extension may reach a site, in a prompt no script can press, so this loads the
// build with that permission already in its manifest. Nothing else differs from what ships. It needs Playwright's
// full Chromium (`pnpm exec playwright install chromium`): the headless shell the other scenarios use loads no
// extensions. Never prod: it has no dev sign-in.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { chromium } from "playwright";

import { EXTENSION_ORIGIN } from "../packages/core/src/extension.ts";
import { signInLink } from "./dev-auth.ts";
import { scriptedAgent } from "./scenarios/agent.ts";

const EXTENSION = join(import.meta.dirname, "../apps/extension");
const PORTAL = "https://portal.northvale.example/login";
const SECRET = "portal.northvale";
const PASSWORD = "a-fixture-password";
const STEP_MS = 20_000;

/** The built extension in a folder of its own, with the site permission Chrome would have asked her for. */
function build(): string {
  execFileSync("vp", ["build"], { cwd: EXTENSION, stdio: "inherit" });
  const dir = mkdtempSync(join(tmpdir(), "brainiac-extension-"));
  cpSync(join(EXTENSION, "dist"), dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ ...manifest, host_permissions: manifest.optional_host_permissions }),
  );
  return dir;
}

/** The first text an answer carries under `key`, when it is one. */
const textOf = (value: unknown, key: string): string | undefined => {
  const found: unknown =
    value && typeof value === "object" ? Object.entries(value).find(([k]) => k === key)?.[1] : undefined;
  return typeof found === "string" ? found : undefined;
};

async function main() {
  const { values } = parseArgs({ options: { stage: { type: "string" }, headed: { type: "boolean" } } });
  if (!values.stage) throw new Error("Pass --stage, e.g. --stage pr-12, local or standalone.");
  const tag = `extension-${Date.now().toString(36)}`;
  const { origin, url, token } = await signInLink(values.stage, { as: tag, next: "/secrets" });
  // Asking for a fill takes a write connection, which her passkey would grant a real agent.
  const agent = scriptedAgent(origin, token, tag, { level: "write" });
  const built = build();
  const profile = mkdtempSync(join(tmpdir(), "brainiac-profile-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: !values.headed,
    args: [`--disable-extensions-except=${built}`, `--load-extension=${built}`],
  });
  context.setDefaultTimeout(STEP_MS);
  let step = "load the extension";
  const done = (name: string) => {
    console.log(`ok    extension-fill › ${step}`);
    step = name;
  };
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    // Node gives a chrome-extension: URL no origin of its own.
    const extension = `chrome-extension://${new URL(worker.url()).host}`;
    // The site trusts one extension origin for the fill routes; a build that loads under another fills nothing.
    if (extension !== EXTENSION_ORIGIN)
      throw new Error(`the extension loaded as ${extension}, not ${EXTENSION_ORIGIN}`);
    done("she saves the portal's password, to ask for her passkey each time");

    const site = await context.newPage();
    await site.goto(url);
    await site.waitForURL((at) => !at.pathname.startsWith("/dev/"));
    await site.getByLabel("Name").fill(SECRET);
    await site.getByLabel("Value").fill(PASSWORD);
    await site.getByLabel("Address", { exact: true }).fill(PORTAL);
    await site.getByRole("button", { name: "Save secret" }).click();
    await site.getByText(SECRET).first().waitFor();
    done("her agent asks for the login to be filled, and gets no password");

    const asked = await agent.call("fill_form", {
      url: PORTAL,
      fields: [
        { field: "Username", value: "nadia.karim" },
        { field: "Password", secret: SECRET },
      ],
    });
    const fillId = asked.ok ? textOf(asked.value, "fill") : undefined;
    if (!fillId || JSON.stringify(asked).includes(PASSWORD))
      throw new Error(`fill_form answered ${JSON.stringify(asked).replaceAll(PASSWORD, "<the password>")}`);
    done("the extension lists the fill on the portal's page");

    // The portal: a page on the secret's saved domain, served here since the domain is fictional.
    await context.route("https://portal.northvale.example/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><title>Northvale portal</title><form><label>Username <input name="username" autocomplete="username"></label><label>Password <input name="password" type="password" autocomplete="current-password"></label><button>Sign in</button></form>`,
      }),
    );
    const portal = await context.newPage();
    await portal.goto(PORTAL);
    const options = await context.newPage();
    await options.goto(`${extension}/options.html`);
    await options.locator("#address").fill(origin);
    await options.getByRole("button", { name: "Connect" }).click();
    await options.getByText(`Connected to ${origin}`).waitFor();
    // What the popup does, from one of the extension's own pages: ask the service worker about the portal's tab.
    // As page code in text: this script is typed for Node, which has no `chrome`.
    const ask = (message: object): Promise<unknown> =>
      options.evaluate(
        `chrome.tabs.query({ url: "https://portal.northvale.example/*" }).then(([tab]) =>
           chrome.runtime.sendMessage({ ...${JSON.stringify(message)}, tabId: tab?.id }))`,
      );
    const listed: unknown = await ask({ kind: "fills" });
    if (!JSON.stringify(listed).includes(fillId))
      throw new Error(`the extension lists ${JSON.stringify(listed)}`);
    done("pressing Fill opens the site's passkey page, and fills nothing yet");

    const opened = context.waitForEvent("page");
    const pressed: unknown = await ask({ kind: "fill", fillId });
    if (!pressed || typeof pressed !== "object" || !("signing" in pressed))
      throw new Error(`Fill answered ${JSON.stringify(pressed)}`);
    const passkey = await opened;
    await passkey.getByRole("button", { name: "Approve with your passkey" }).waitFor();
    if ((await portal.locator('[name="password"]').inputValue()) !== "")
      throw new Error("the password was filled before she approved");
    done("closing the approval leaves the form empty and the fill available");
    await passkey.close();
    if (
      (await portal.locator('[name="password"]').inputValue()) !== "" ||
      !JSON.stringify(await ask({ kind: "fills" })).includes(fillId)
    )
      throw new Error("canceling the approval released or consumed the fill");
    done("she presses Fill again, approves with her passkey, and the login is filled");
    const reopened = context.waitForEvent("page");
    await ask({ kind: "fill", fillId });
    await (await reopened).getByRole("button", { name: "Approve with your passkey" }).click();
    await portal.waitForFunction(
      `document.querySelector('[name="password"]').value === ${JSON.stringify(PASSWORD)}`,
    );
    if ((await portal.locator('[name="username"]').inputValue()) !== "nadia.karim")
      throw new Error("the username wasn't filled");
    done("the fill is used up");

    // Once: the same fill pressed again releases nothing.
    const again: unknown = await ask({ kind: "fill", fillId });
    if (!again || typeof again !== "object" || !("error" in again))
      throw new Error(`a used fill answered ${JSON.stringify(again).replaceAll(PASSWORD, "<the password>")}`);
    done("");
    console.log("\n1 of 1 scenarios passed.");
  } catch (error) {
    const why = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
    console.log(`FAIL  extension-fill › ${step}: ${why.replaceAll(token, "***")}`);
    process.exitCode = 1;
  } finally {
    await context.close();
    rmSync(built, { recursive: true, force: true });
    rmSync(profile, { recursive: true, force: true });
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
