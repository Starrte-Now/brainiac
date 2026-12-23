import type { Page } from "playwright";

import type { Agent, ToolAnswer } from "./agent.ts";
import { press } from "./press.ts";
import type { Scenario } from "./scenario.ts";

const statusOf = (answer: ToolAnswer) =>
  answer.ok && answer.value && typeof answer.value === "object" && "status" in answer.value
    ? answer.value.status
    : undefined;

const save = async (agent: Agent, title: string, status: string) => {
  const made = await agent.call("create", { type: "Fact", fields: { title } });
  if (statusOf(made) !== status)
    throw new Error(`expected "${title}" to be ${status}: ${JSON.stringify(made)}`);
};

const choose = async (page: Page, level: "Read" | "Suggest" | "Edit") => {
  await press(page.getByRole("button", { name: /^What it can do/ }));
  await page.getByRole("radio", { name: level }).check();
};

/** Saving loads the page again, and only then does the agent's sentence say the new level. */
const now = (page: Page, says: string | RegExp) =>
  page.locator("#connection-permissions .sentence").filter({ hasText: says }).waitFor();

export default {
  next: "/account",
  steps: [
    {
      name: "a new agent only suggests, and leaving the form changes nothing",
      run: async (page, { agent }) => {
        await save(agent, "Suggested first", "proposed");
        await page.reload();
        await choose(page, "Edit");
        await page.getByRole("button", { name: "Save with your passkey" }).waitFor();
        await page.getByRole("button", { name: "Cancel" }).click();
        await now(page, "It suggests changes to");
        await save(agent, "Suggested second", "proposed");
      },
    },
    {
      name: "she lets it edit with her passkey, and its next note saves at once",
      run: async (page, { agent }) => {
        await choose(page, "Edit");
        await page.getByLabel("Changed facts wait").selectOption({ label: "7 days" });
        await page.getByRole("button", { name: "Save with your passkey" }).click();
        await now(page, /It edits .*Changed facts wait 7 days\./s);
        await save(agent, "Saved at once", "applied");
      },
    },
    {
      name: "she sets it to read only without a passkey, and it can change nothing",
      run: async (page, { agent }) => {
        await choose(page, "Read");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await now(page, "It reads");
        await save(agent, "Refused", "forbidden");
      },
    },
  ],
} satisfies Scenario;
