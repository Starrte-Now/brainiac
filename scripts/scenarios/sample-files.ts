import { join } from "node:path";

import type { Page } from "playwright";

import type { Scenario } from "./scenario.ts";

const PEOPLE = join(import.meta.dirname, "../../fixtures/people");

/** What proves each kind of file opened: its own picture, page, table or words, never an empty frame. */
const FILES = [
  { path: "aisha/IMG_0042.heic", shows: "img" },
  { path: "leila/identity/residence-card.webp", shows: "img" },
  { path: "kenji/shared/証明写真 L判.jpg", shows: "img" },
  { path: "kenji/shared/TOEFL score report.pdf", shows: ".pdf-page [data-pdf-text-layer] span" },
  { path: "tomas/2024/Pass 2024.pdf", shows: ".pdf-page canvas" },
  { path: "aisha/final FINAL cv (2).docx", shows: ".office-page" },
  { path: "tomas/2025/applications.xlsx", shows: ".office-grid" },
  { path: "tomas/2025/lön.csv", shows: '[role="table"]' },
  { path: "leila/index.json", shows: "pre" },
  { path: "grace/02_Licences/02_BLS.svg", shows: "iframe" },
] as const;

async function add(page: Page, path: string) {
  await page.goto(new URL("/record", page.url()).href);
  await page.locator('input[type="file"]').first().setInputFiles(join(PEOPLE, path));
  await page.waitForURL(/\/n\/[0-9A-HJKMNP-TV-Z]{26}$/);
}

export default {
  next: "/record",
  steps: [
    {
      name: "every kind of file people keep opens under the name they gave it",
      run: async (page) => {
        for (const { path, shows } of FILES) {
          await add(page, path);
          await page.getByRole("heading", { level: 1, name: path.split("/").at(-1) ?? path }).waitFor();
          const view = page.locator(".file-view");
          // One passkey check opens every private file for ten minutes.
          const unlock = view.getByRole("button", { name: "Check with your passkey" });
          // A preview has no second domain to serve files from, so there the page says so and shows nothing.
          const unavailable = view
            .getByRole("alert")
            .filter({ hasText: "This stage has no usercontent domain" });
          await unlock.or(view.locator(shows).first()).or(unavailable).waitFor();
          if (new URL(page.url()).hostname.endsWith(".workers.dev") && (await unavailable.isVisible()))
            continue;
          if (await unlock.isVisible()) await unlock.click();
          await view.locator(shows).first().waitFor();
          if (await view.getByRole("alert").count()) throw new Error(`${path} opened with a problem`);
        }
      },
    },
    {
      name: "Today asks what each one is, and one press answers",
      run: async (page) => {
        await page.goto(new URL("/", page.url()).href);
        const asked = page.locator(".sorting");
        const name = asked.locator("h2 + p");
        const first = await name.textContent();
        if (!first) throw new Error("Today asked about a file with no name");
        await asked.getByRole("button", { name: "Something else" }).click();
        await asked.getByRole("textbox", { name: "What is it?" }).fill("Birth certificate");
        await asked.getByRole("button", { name: "Save" }).click();
        await asked.getByText(first, { exact: true }).waitFor({ state: "detached" });
        await page.goto(new URL("/record", page.url()).href);
        await page.getByRole("link", { name: "Birth certificate", exact: true }).waitFor();
      },
    },
  ],
} satisfies Scenario;
