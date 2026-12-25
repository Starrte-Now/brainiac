import type { Scenario } from "./scenario.ts";

const ROLE = "01M6AGSCW0VCVQ4638KZVD05RK";

export default {
  next: "/",
  steps: [
    {
      name: "what her agent suggests is counted beside Needs you, whatever page she is on",
      run: async (page, { agent }) => {
        const bar = page.getByRole("navigation", { name: "Main", exact: true });
        await bar.getByRole("link", { name: /^Needs you/ }).waitFor();
        const updated = await agent.call("update", {
          id: ROLE,
          rev: 1,
          set: { title_short: "Robotics intern" },
        });
        if (!updated.ok) throw new Error(`the agent couldn't suggest it: ${updated.error}`);
        await bar.getByRole("link", { name: /^Needs you: \d+ waiting$/ }).click();
        await page.waitForURL(/\/today$/);
        await page.getByRole("button", { name: "Accept" }).waitFor();
      },
    },
    {
      name: "each kind of thing that waits is one press from the others",
      run: async (page) => {
        const kinds = page.getByRole("navigation", { name: "What needs you" });
        await kinds.getByRole("link", { name: "1 proposal" }).click();
        await page.getByRole("heading", { level: 1, name: "Proposals" }).waitFor();
        await kinds.getByRole("link", { name: /to check$/ }).click();
        await page.getByRole("heading", { level: 1, name: "To check" }).waitFor();
        const first = page.getByRole("checkbox", { name: / is correct$/ }).first();
        await first.click();
        await page.getByText(/^1 of \d+ checked$/).waitFor();
        await first.click();
        await page.getByText(/^0 of \d+ checked$/).waitFor();
        const last = page.locator(".to-check .headline").last();
        const name = await last.innerText();
        await last.click();
        await page.waitForURL(/\/review\?from=/);
        await page.getByRole("heading", { level: 1, name }).waitFor();
        await kinds.getByRole("link", { name: "One at a time" }).click();
        await page.waitForURL(/\/today$/);
      },
    },
    {
      name: "once she decides, it is counted no more",
      run: async (page) => {
        await page.getByRole("button", { name: "Accept" }).click();
        await page
          .getByRole("navigation", { name: "What needs you" })
          .getByRole("link", { name: "1 proposal" })
          .waitFor({ state: "detached" });
      },
    },
  ],
} satisfies Scenario;
