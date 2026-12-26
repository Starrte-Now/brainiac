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
        await page.getByRole("button", { name: /^Accept/ }).waitFor();
      },
    },
    {
      name: "one page has all of it: a line she checks where it stands, and its card a press away",
      run: async (page) => {
        await page.getByRole("heading", { name: /^Waiting for your answer/ }).waitFor();
        await page.getByRole("button", { name: /^Check the rest when you like/ }).click();
        const right = page.getByRole("button", { name: /^It's right: / });
        const before = await right.count();
        await right.first().click();
        await page.getByRole("button", { name: /^Undo: / }).click();
        await page.getByRole("button", { name: /^Undo: / }).waitFor({ state: "detached" });
        if ((await right.count()) !== before) throw new Error("a line didn't come back");
        const last = page.locator(".to-check .headline").last();
        const name = await last.innerText();
        await last.click();
        await page.waitForURL(/\/review\?from=/);
        await page.getByRole("heading", { level: 1, name }).waitFor();
        await page.getByRole("link", { name: "Needs you", exact: true }).click();
        await page.waitForURL(/\/today$/);
      },
    },
    {
      name: "an older address leads to its part of the page",
      run: async (page) => {
        await page.goto(new URL("/values", page.url()).href);
        await page.waitForURL(/\/today#to-check$/);
        await page.getByRole("button", { name: /^Check the rest when you like/, expanded: true }).waitFor();
        await page.goto(new URL("/proposals", page.url()).href);
        await page.waitForURL(/\/today$/);
      },
    },
    {
      name: "once she decides, it is counted no more",
      run: async (page) => {
        await page.getByRole("button", { name: /^Accept/ }).click();
        await page
          .getByRole("navigation", { name: "Main", exact: true })
          .getByRole("link", { name: "Needs you", exact: true })
          .waitFor();
      },
    },
  ],
} satisfies Scenario;
