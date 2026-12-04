import type { Scenario } from "./scenario.ts";

// A session can't approve until it checks a passkey. She saves a secret that fills its portal without asking, which
// hands the secret out more freely, so the record holds it; it is saved only once she approves with her passkey.
// The account is a dev session, whose passkey check is the stage's stand-in for an approval passkey's
// (apps/worker/src/dev.ts), so this shows the record's side of an approval end to end, not the device's ceremony.
// Then she signs out.
const SECRET = "portal.northvale";

export default {
  empty: true,
  next: "/secrets",
  steps: [
    {
      name: "a secret that fills without asking waits for her passkey",
      run: async (page) => {
        await page.getByLabel("Name").fill(SECRET);
        await page.getByLabel("Value").fill("a-fixture-password");
        await page.getByLabel("The portal's address").fill("https://portal.northvale.example/login");
        await page.getByLabel("When").selectOption({ label: "Fill on its domain without asking" });
        await page.getByRole("button", { name: "Save secret" }).click();
        await page.getByRole("button", { name: "Approve with your passkey" }).waitFor();
        // Held, not saved: the record lists no secret yet.
        const res = await page.request.get(new URL("/api/secrets", page.url()).toString());
        const listed = JSON.stringify(await res.json());
        if (listed.includes(SECRET)) throw new Error(`the secret was saved before she approved: ${listed}`);
      },
    },
    {
      name: "approving with her passkey saves it",
      run: async (page) => {
        await page.getByRole("button", { name: "Approve with your passkey" }).click();
        await page.getByRole("button", { name: "Approve with your passkey" }).waitFor({ state: "detached" });
        const res = await page.request.get(new URL("/api/secrets", page.url()).toString());
        const listed = JSON.stringify(await res.json());
        if (!listed.includes(`"name":"${SECRET}"`) || !listed.includes('"policy":"allow"'))
          throw new Error(`the record lists ${listed}`);
      },
    },
    {
      name: "sign out returns to sign-in",
      run: async (page, { tag }) => {
        await page.goto(new URL("/account", page.url()).toString());
        await page.getByText(new RegExp(`Signed in as \\S+\\+${tag}@`)).waitFor();
        await page.locator("#sign-out").click();
        await page.waitForURL(/\/sign-in$/);
        const session = await page.request.get(new URL("/api/session", page.url()).toString());
        if (session.status() !== 401)
          throw new Error(`/api/session answered ${session.status()} after sign-out`);
      },
    },
  ],
} satisfies Scenario;
