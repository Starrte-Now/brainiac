import type { Scenario } from "./scenario.ts";

const TITLE = "Fixture profile awaiting an outside check";
const WHY = "LinkedIn couldn't be checked: drift checks aren't set up here yet";

// Correct vouches for the record's values even when an outside read was unavailable. Keep that evidence on the
// card, but don't ask the person to verify the connector's snapshot or let it undo their own check.
export default {
  next: "/",
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "her agent files the fixture profile with an unavailable outside check",
      run: async (page, { agent }) => {
        const made = await agent.call("create", {
          type: "Profile",
          fields: {
            title: TITLE,
            site: "linkedin",
            url: "https://www.linkedin.com/in/brainiac-fixture-review",
            name: "Nadia Karim",
            synced: {
              url: "https://www.linkedin.com/in/brainiac-fixture-review",
              unchecked: "drift checks aren't set up here yet",
            },
          },
        });
        if (!made.ok) throw new Error(`create answered ${JSON.stringify(made)}`);
        await page.getByRole("link", { name: TITLE }).waitFor();
      },
    },
    {
      name: "the review card explains the unavailable check",
      run: async (page) => {
        await page.goto(new URL("/review", page.url()).toString());
        const heading = page.getByRole("heading", { level: 1 });
        for (let shown = await heading.textContent(), skipped = 0; shown !== TITLE; skipped++) {
          if (shown === null || skipped > 40) throw new Error("review never reached the profile");
          await page.getByRole("button", { name: /^Skip/ }).click();
          await page
            .getByRole("heading", { level: 1, name: shown, exact: true })
            .waitFor({ state: "detached" });
          shown = await heading.textContent();
        }
        await page.getByText(WHY, { exact: false }).waitFor();
      },
    },
    {
      name: "Correct marks the profile checked despite the unavailable outside check",
      run: async (page) => {
        await page.getByRole("button", { name: /^Correct/ }).click();
        await page.getByText("Marked correct").first().waitFor();
        await page.goto(new URL("/", page.url()).toString());
        await page
          .getByRole("listitem")
          .filter({ has: page.getByRole("link", { name: TITLE }) })
          .getByRole("img", { name: "Checked", exact: true })
          .waitFor();
      },
    },
  ],
} satisfies Scenario;
