import type { Page } from "playwright";

import type { Scenario } from "./scenario.ts";

const TEST = "01M6A9XNM0AR4BM0ESE4KX8KVB";

/** The note as a page that has just loaded reads it, so an edit still in this tab doesn't pass for a saved one. */
async function reopen(page: Page) {
  await page.getByRole("status").filter({ hasText: "Saved" }).first().waitFor();
  await page.reload();
  await page.getByRole("heading", { level: 1 }).waitFor();
}

async function shows(page: Page, label: string, value: string) {
  const field = page.getByRole("textbox", { name: label, exact: true });
  await field.waitFor();
  const seen = await field.inputValue();
  if (seen !== value) throw new Error(`${label} reads ${seen}, not ${value}`);
}

export default {
  next: `/n/${TEST}`,
  steps: [
    {
      name: "she renames a note where its title stands, and Escape puts back what she didn't mean",
      run: async (page) => {
        await page.getByRole("button", { name: "IELTS Academic, March 2025" }).click();
        const title = page.getByRole("textbox", { name: "Title", exact: true });
        await title.fill("Not this");
        await title.press("Escape");
        await page.getByRole("button", { name: "IELTS Academic, March 2025" }).click();
        await title.fill("My first IELTS");
        await title.press("Enter");
        await page.getByRole("heading", { level: 1, name: "My first IELTS" }).waitFor();
        await reopen(page);
        await page.getByRole("heading", { level: 1, name: "My first IELTS" }).waitFor();
      },
    },
    {
      name: "one section's score changes on its own, and a word in its place is refused",
      run: async (page) => {
        const writing = page.getByRole("textbox", { name: "Writing", exact: true });
        await writing.fill("seven");
        await page.getByRole("alert").getByText("Writing must be a number").waitFor();
        await writing.fill("7.5");
        await writing.press("Enter");
        await page.getByText(/^Not saved/).waitFor({ state: "detached" });
        // The check beside the field is drawn once the record has the change.
        await page.locator("label", { has: writing }).locator(".kept").waitFor();
        await reopen(page);
        await shows(page, "Writing", "7.5");
        await shows(page, "Reading", "7.0");
      },
    },
    {
      name: "a date reads as people say it, and saves when she leaves it",
      run: async (page) => {
        await page.getByText("15 March 2025", { exact: true }).waitFor();
        const date = page.getByLabel("Date", { exact: true });
        await date.fill("2025-03-22");
        await date.press("Enter");
        await page.locator("label", { has: date }).locator(".kept").waitFor();
        await reopen(page);
        await page.getByText("22 March 2025", { exact: true }).waitFor();
      },
    },
    {
      name: "pressing the text writes in it, and the record page shows the rest",
      run: async (page) => {
        await page.locator(".preview").getByText("First attempt. Writing held the score back.").click();
        const text = page.getByRole("textbox", { name: "Note body (markdown)" });
        await text.press("ControlOrMeta+End");
        await text.pressSequentially(" Took it again in November.");
        await page.getByRole("button", { name: "Done" }).click();
        await reopen(page);
        await page.locator(".preview").getByText("Took it again in November.").waitFor();
      },
    },
    {
      name: "what she typed last is kept when the page closes on it at once",
      run: async (page) => {
        const reading = page.getByRole("textbox", { name: "Reading", exact: true });
        await reading.fill("8.5");
        await page.reload();
        await page.waitForFunction("document.querySelector('#field-sections-reading')?.value === '8.5'");
        await page.locator(".preview").getByText("Took it again in November.").click();
        const text = page.getByRole("textbox", { name: "Note body (markdown)" });
        await text.press("ControlOrMeta+End");
        await text.pressSequentially(" Closed at once.", { delay: 0 });
        await page.reload();
        await page.locator(".preview").getByText("Closed at once.").waitFor();
      },
    },
    {
      name: "her years are laid out on the record, and one of them opens its note",
      run: async (page) => {
        await page.goto(new URL("/record", page.url()).toString());
        const years = page.getByRole("region", { name: "Your years" });
        await years.getByRole("link", { name: "IELTS Academic 8.0" }).waitFor();
        await years.getByRole("link", { name: "BSc Computer Science" }).click();
        await page
          .getByRole("heading", { level: 1, name: "BSc Computer Science, Northvale University" })
          .waitFor();
      },
    },
    {
      name: "the background she picks stays on her account page, a page that isn't there and the app",
      run: async (page) => {
        const background = () => page.evaluate("getComputedStyle(document.body).backgroundColor");
        await page.goto(new URL("/account", page.url()).toString());
        await page.getByRole("radio", { name: "Cream" }).check({ force: true });
        const cream = await background();
        for (const path of ["/record", "/no-such-page", "/account"]) {
          await page.goto(new URL(path, page.url()).toString());
          await page.getByRole("heading", { level: 1 }).waitFor();
          if ((await background()) !== cream) throw new Error(`${path} lost the background she picked`);
        }
        await page.getByRole("radio", { name: "Black" }).check({ force: true });
        if ((await background()) !== "rgb(0, 0, 0)")
          throw new Error("the background didn't go back to black");
      },
    },
  ],
} satisfies Scenario;
