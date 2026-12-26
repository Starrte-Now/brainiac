import type { Page } from "playwright";

import { authScript } from "../../apps/worker/src/auth/pages.ts";
import type { Scenario } from "./scenario.ts";

const SECRET = "login.portal.northvale.example";

const CLERK = "https://clerk.fixture.test";

async function useVirtualPasskey(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.route(`${CLERK}/**`, (route) =>
    route.fulfill({
      contentType: "text/javascript",
      headers: { "access-control-allow-origin": "*" },
      body: `window.Clerk = {
        load: async () => {},
        session: { getToken: async () => {} },
      };`,
    }),
  );
  await page.route("**/auth.js", async (route) => {
    const script = authScript({ dev: false, clerk: { key: "pk_test_fixture", frontendApi: CLERK } });
    await route.fulfill({ contentType: "text/javascript", body: await script.text() });
  });
  await page.reload();
}

export default {
  empty: true,
  next: "/secrets",
  steps: [
    {
      name: "a secret that fills without asking waits for her passkey",
      run: async (page) => {
        await useVirtualPasskey(page);
        await page.getByRole("button", { name: "Website login" }).click();
        await page.getByLabel("Website").fill("https://portal.northvale.example/login");
        await page.getByLabel("Password").fill("a-fixture-password");
        await page.getByText("When it fills in a form").first().click();
        await page.getByRole("combobox", { name: "When it fills in a form" }).click();
        await page.getByRole("option", { name: "Fill on its domain without asking" }).click();
        await page.getByRole("button", { name: "Save it" }).click();
        await page.getByRole("button", { name: "Approve with your passkey" }).waitFor();
        const res = await page.request.get(new URL("/api/secrets", page.url()).toString());
        const listed = JSON.stringify(await res.json());
        if (listed.includes(SECRET)) throw new Error(`the secret was saved before she approved: ${listed}`);
      },
    },
    {
      name: "her first approval saves it after one passkey prompt",
      run: async (page) => {
        await page.getByRole("button", { name: "Approve with your passkey" }).click();
        await page.getByRole("button", { name: "Approve with your passkey" }).waitFor({ state: "detached" });
        const ceremonies = await page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .map(({ name }) => new URL(name).pathname)
            .filter((path) => /^\/account\/passkeys\/(add|check)$/.test(path)),
        );
        if (ceremonies.join() !== "/account/passkeys/add")
          throw new Error(`first approval ceremonies: ${ceremonies.join(", ")}`);
        const res = await page.request.get(new URL("/api/secrets", page.url()).toString());
        const listed = JSON.stringify(await res.json());
        if (!listed.includes(`"name":"${SECRET}"`) || !listed.includes('"policy":"allow"'))
          throw new Error(`the record lists ${listed}`);
      },
    },
    {
      name: "her passkey check approves no other change",
      run: async (page) => {
        const url = new URL("/api/secrets", page.url());
        const headers = { origin: url.origin, "content-type": "application/json" };
        const save = (name: string, challenge?: string) =>
          page.request.post(url.toString(), {
            headers,
            data: { name, value: `${name}-password`, domain: `${name}.example`, policy: "allow", challenge },
          });
        const challengeOf = async (name: string) => {
          const asked = await save(name);
          const body: unknown = await asked.json();
          const challenge =
            body && typeof body === "object" && "challenge" in body ? body.challenge : undefined;
          if (asked.status() !== 409 || typeof challenge !== "string")
            throw new Error(`saving ${name} answered ${asked.status()} with no challenge`);
          return challenge;
        };
        const mine = await challengeOf("portal.mine");
        const other = await challengeOf("portal.other");
        const checked = await page.evaluate((action) => globalThis.kipiAuth?.passkey(action) ?? false, mine);
        if (!checked) throw new Error("her passkey check didn't go through");
        const sneaked = await save("portal.other", other);
        if (sneaked.status() !== 403)
          throw new Error(
            `a change she never approved answered ${sneaked.status()}: ${await sneaked.text()}`,
          );
        const saved = await save("portal.mine", mine);
        if (saved.status() !== 200)
          throw new Error(`her own change answered ${saved.status()}: ${await saved.text()}`);
        const again = await save("portal.mine", mine);
        if (again.status() !== 403) throw new Error(`her check counted twice: ${again.status()}`);
      },
    },
    {
      name: "sign out returns to sign-in",
      run: async (page, { tag }) => {
        await page.unroute("**/auth.js");
        await page.unroute(`${CLERK}/**`);
        await page.goto(new URL("/account", page.url()).toString());
        await page.getByText(`+${tag}@`).waitFor();
        await page.locator("#sign-out").click();
        await page.waitForURL(/\/sign-in$/);
        const session = await page.request.get(new URL("/api/session", page.url()).toString());
        if (session.status() !== 401)
          throw new Error(`/api/session answered ${session.status()} after sign-out`);
      },
    },
  ],
} satisfies Scenario;
