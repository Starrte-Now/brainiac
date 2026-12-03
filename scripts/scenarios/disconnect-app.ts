import type { Scenario } from "./scenario.ts";

// She disconnects an app on her account page. Whoever signs people in may go on honouring the app's token, so the
// record itself keeps it out: its calls are refused until she allows it again, when it starts from the floor.
// The app is the account's scripted agent (agent.ts), which the account page lists by the dev token's client id.
const APP = "brainiac-dev";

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
