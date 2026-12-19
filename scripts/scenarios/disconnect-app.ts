import type { Agent } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

// She disconnects an app on her account page. Whoever signs people in may go on honouring the app's token, so the
// record itself keeps it out: its calls are refused until she allows it again, when it starts from the floor.
// The app is the account's scripted agent (agent.ts), which the account page lists by the dev token's client id.
const APP = "brainiac-dev";
const secret = "portal.northvale";
const password = "fictional-portal-password";

async function expectSensitiveOnly(agent: Agent) {
  const names = await agent.call("describe", { sections: ["secrets"] });
  const view = names.ok ? JSON.stringify(names.value) : "";
  if (
    !view.includes(secret) ||
    view.includes(password) ||
    !view.includes('"sensitive":true') ||
    !view.includes('"directReads":false')
  )
    throw new Error("expected sensitive access with the secret name alone");
  const denied = await agent.call("get", { secrets: [secret] });
  if (denied.ok || !denied.error.includes("separate passkey approval"))
    throw new Error("expected a direct-read refusal");
}

export default {
  next: "/account",
  steps: [
    {
      name: "her account page lists the app once it has called",
      run: async (page, { agent }) => {
        const first = await agent.call("describe", {});
        if (!first.ok) throw new Error(`the agent's first call failed: ${first.error}`);
        await page.reload();
        await page.locator(`[data-disconnect="${APP}"]`).waitFor();
      },
    },
    {
      name: "granting sensitive notes and canceling direct reads leave the password private",
      run: async (page, { agent }) => {
        const saved = await page.request.post(new URL("/api/secrets", page.url()).href, {
          headers: { origin: new URL(page.url()).origin },
          data: { name: secret, value: password, domain: "portal.northvale.example" },
        });
        if (!saved.ok()) throw new Error("could not save the fixture password");
        page.once("dialog", (dialog) => void dialog.accept());
        await page.getByRole("button", { name: "Let it see sensitive notes" }).click();
        page.once("dialog", (dialog) => void dialog.dismiss());
        await page.getByRole("button", { name: "Allow direct reads" }).click();
        await expectSensitiveOnly(agent);
      },
    },
    {
      name: "the same agent can read after approval and loses only direct reads when she stops it",
      run: async (page, { agent }) => {
        page.once("dialog", (dialog) => void dialog.accept());
        await page.getByRole("button", { name: "Allow direct reads" }).click();
        const stop = page.getByRole("button", { name: "Stop direct reads" });
        await stop.waitFor();
        const read = await agent.call("get", { secrets: [secret] });
        if (!read.ok || !JSON.stringify(read.value).includes(password)) throw new Error("direct read failed");
        await stop.click();
        await page.getByRole("button", { name: "Allow direct reads" }).waitFor();
        await expectSensitiveOnly(agent);
        await page.getByText(`get: secret:${secret}`, { exact: true }).waitFor({ state: "attached" });
        if ((await page.content()).includes(password)) throw new Error("the account page leaked a password");
      },
    },
    {
      name: "she disconnects it, and its calls are refused",
      run: async (page, { agent }) => {
        page.once("dialog", (dialog) => void dialog.accept());
        await page.locator(`[data-disconnect="${APP}"]`).click();
        await page.locator(`[data-allow="${APP}"]`).waitFor();
        const refused = await agent.call("describe", {});
        if (refused.ok || !refused.error.includes("disconnected this app"))
          throw new Error(`a disconnected app got an answer: ${JSON.stringify(refused)}`);
        // Refused, not reconnected: the page still offers to allow it, and lists no connection for it.
        await page.reload();
        await page.locator(`[data-allow="${APP}"]`).waitFor();
        if ((await page.locator(`[data-disconnect="${APP}"]`).count()) > 0)
          throw new Error("the refused call connected the app again");
      },
    },
    {
      name: "she allows it again, and it starts from the floor",
      run: async (page, { agent }) => {
        await page.locator(`[data-allow="${APP}"]`).click();
        await page.locator(`[data-allow="${APP}"]`).waitFor({ state: "detached" });
        const back = await agent.call("describe", {});
        const you: unknown =
          back.ok && back.value && typeof back.value === "object" && "you" in back.value
            ? back.value.you
            : undefined;
        if (!you || typeof you !== "object" || !("level" in you) || you.level !== "propose")
          throw new Error(`the app didn't come back at the floor: ${JSON.stringify(back)}`);
      },
    },
  ],
} satisfies Scenario;
