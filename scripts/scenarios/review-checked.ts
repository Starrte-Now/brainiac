import type { Scenario } from "./scenario.ts";

const TITLE = "Grade 8 piano, distinction";
const BODY = "Passed the Grade 8 piano exam with distinction in June 2024.\n";

export default {
  empty: true,
  next: "/",
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "her agent files one fixture fact to review",
      run: async (page, { agent }) => {
        const made = await agent.call("create", {
          type: "Fact",
          fields: { title: TITLE, tags: ["music"] },
          body: BODY,
        });
        if (!made.ok) throw new Error(`create answered ${JSON.stringify(made)}`);
        await page.goto(new URL("/#Fact", page.url()).href);
        await page.getByRole("link", { name: TITLE }).waitFor();
      },
    },
    {
      name: "saying it's right checks it, undo brings it back in the session, and the overview marks it checked",
      run: async (page) => {
        await page.goto(new URL("/review", page.url()).toString());
        await page.getByRole("heading", { level: 1, name: TITLE }).waitFor();
        await page.getByRole("button", { name: /^It's right/ }).click();
        await page.getByText("All 1 checked.").waitFor();
        await page.getByRole("button", { name: /Undo the last one/ }).click();
        await page.getByRole("heading", { level: 1, name: TITLE }).waitFor();
        await page.getByRole("img", { name: "Not checked or not proven", exact: true }).waitFor();
        await page
          .getByRole("region", { name: "body" })
          .getByRole("img", { name: "checked" })
          .waitFor({ state: "detached" });
        await page.getByRole("button", { name: /^It's right/ }).click();
        await page.getByText("All 1 checked.").waitFor();
        await page.getByRole("link", { name: "Back to Needs you" }).click();
        await page.getByRole("heading", { level: 1, name: "Nothing needs you." }).waitFor();
        await page.getByRole("link", { name: "Back to Home" }).click();
        await page.getByRole("button", { name: /^Everything else/ }).click();
        await page
          .getByRole("listitem")
          .filter({ has: page.getByRole("link", { name: TITLE }) })
          .getByRole("img", { name: "Checked", exact: true })
          .waitFor();
      },
    },
    {
      name: "reopening Review leaves the checked item out and shows the empty state",
      run: async (page) => {
        await page.goto(new URL("/review", page.url()).toString());
        await page.getByText("Nothing is left to check.").waitFor();
      },
    },
    {
      name: "deleting the checked fact returns to the record only after passkey approval",
      run: async (page) => {
        await page.goto(new URL("/#Fact", page.url()).href);
        await page.getByRole("link", { name: TITLE }).click();
        await page.getByRole("button", { name: "More" }).click();
        await page.getByRole("menuitem", { name: "Delete" }).click();
        await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
        const flashed = await page.evaluateHandle<() => boolean>(`(() => {
          let seen = false;
          const observer = new MutationObserver(() => {
            if (document.querySelector('main a[href="/deleted"]')) seen = true;
          });
          observer.observe(document.body, { childList: true, subtree: true });
          return () => {
            observer.disconnect();
            return seen;
          };
        })()`);
        await page.getByRole("button", { name: "Approve with your passkey" }).click();
        await page.waitForURL((url) => url.pathname === "/");
        await page.getByRole("button", { name: "Recently deleted", exact: true }).waitFor();
        await page.getByText(/Keep what every form asks for/).waitFor();
        if (await flashed.evaluate((read) => read()))
          throw new Error("The missing-note screen flashed during delete");
      },
    },
  ],
} satisfies Scenario;
