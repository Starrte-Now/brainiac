#!/usr/bin/env node
// Chrome asks the person before an extension may reach a site, in a prompt no script can press, so this loads the
// build with that permission already in its manifest. Nothing else differs from what ships. It needs Playwright's
// full Chromium (`pnpm exec playwright install chromium`): the headless shell the other scenarios use loads no
// extensions. Never prod: it has no dev sign-in.
import * as S from "effect/Schema";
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
const SECRET = "login.portal.northvale.example";
const PASSWORD = "a-fixture-password";
const STEP_MS = 20_000;

function build(): string {
  execFileSync("vp", ["build"], { cwd: EXTENSION, stdio: "inherit" });
  const dir = mkdtempSync(join(tmpdir(), "kipi-extension-"));
  cpSync(join(EXTENSION, "dist"), dir, { recursive: true });
  const manifest = S.decodeSync(S.fromJsonString(S.JsonObject))(
    readFileSync(join(dir, "manifest.json"), "utf8"),
  );
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({ ...manifest, host_permissions: manifest.optional_host_permissions }),
  );
  return dir;
}

const textOf = (value: S.Json, key: string): string | undefined => {
  const found = S.is(S.JsonObject)(value) ? value[key] : undefined;
  return typeof found === "string" ? found : undefined;
};

async function main() {
  const { values } = parseArgs({ options: { stage: { type: "string" }, headed: { type: "boolean" } } });
  if (!values.stage) throw new Error("Pass --stage, e.g. --stage pr-12, local or standalone.");
  const tag = `extension-${Date.now().toString(36)}`;
  const { origin, url, token } = await signInLink(values.stage, { as: tag, next: "/secrets" });
  const agent = scriptedAgent(origin, token, tag, { level: "write" });
  const built = build();
  const profile = mkdtempSync(join(tmpdir(), "kipi-profile-"));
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
    if (extension !== EXTENSION_ORIGIN)
      throw new Error(`the extension loaded as ${extension}, not ${EXTENSION_ORIGIN}`);
    done("she saves the portal's password, to ask for her passkey each time");

    const site = await context.newPage();
    await site.goto(url);
    await site.waitForURL((at) => !at.pathname.startsWith("/dev/"));
    await site.getByRole("button", { name: "Website login" }).click();
    await site.getByLabel("Website").fill(PORTAL);
    await site.getByLabel("Password").fill(PASSWORD);
    await site.getByRole("button", { name: "Save it" }).click();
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
    const ask = (message: object) =>
      options
        .evaluate(
          `chrome.tabs.query({ url: "https://portal.northvale.example/*" }).then(([tab]) =>
           chrome.runtime.sendMessage({ ...${JSON.stringify(message)}, tabId: tab?.id }))`,
        )
        .then(S.decodeUnknownSync(S.Json));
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
