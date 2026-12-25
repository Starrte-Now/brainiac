import { join } from "node:path";

import type { Locator, Page } from "playwright";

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
  { path: "tomas/notes/senior-engineer-fjordlast.md", shows: ".markdown p" },
  { path: "grace/02_Licences/02_BLS.svg", shows: "iframe" },
] as const;

/** What a preview says in a file's place: it has no second domain to serve files from. */
const noFiles = (view: Locator) =>
  view.getByRole("alert").filter({ hasText: "This stage has no usercontent domain" });

async function add(page: Page, path: string) {
  await page.goto(new URL("/", page.url()).href);
  await page.locator('input[type="file"]').first().setInputFiles(join(PEOPLE, path));
  await page.waitForURL(/\/n\/[0-9A-HJKMNP-TV-Z]{26}$/);
}

export default {
  next: "/",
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
          const unavailable = noFiles(view);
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
      name: "she finds a word inside her Word CV, and the page lights it",
      run: async (page) => {
        await add(page, "aisha/final FINAL cv (2).docx");
        await page.getByLabel("Find in this file").fill("community CLINIC");
        await page.getByText("1 of 1", { exact: true }).waitFor();
        await page.getByLabel("Find in this file").fill("surgery");
        await page.getByText("Not in it", { exact: true }).waitFor();
      },
    },
    {
      name: "she sees the CV as the text her Claude reads, and finds it later by a word inside it",
      run: async (page) => {
        const cv = page.url();
        await page.getByRole("button", { name: "CV", exact: true }).click();
        await page.getByRole("button", { name: "Text", exact: true }).click();
        const text = page.locator(".reader-text");
        await text.getByText("Community clinic, two evenings a week since 2023").waitFor();
        await page.goto(new URL("/", page.url()).href);
        await page.getByRole("button", { name: "Find anything" }).click();
        await page.getByRole("combobox", { name: "Find anything" }).fill("two evenings");
        await page.getByRole("option", { name: /Community clinic, two evenings/ }).click();
        await page.waitForURL(/\/files\//);
        if (page.url() === cv || page.url().includes("evenings"))
          throw new Error("The search opened the wrong page, or left her words in its address");
        const places = page.getByText("1 of 1", { exact: true });
        await places.or(noFiles(page.locator(".file-view"))).waitFor();
      },
    },
    {
      name: "a file nobody has sorted waits on her files, and any word she types is what it is",
      run: async (page) => {
        await page.goto(new URL("/files", page.url()).href);
        await page.getByRole("link", { name: "Say what index.json is" }).click();
        await page.getByRole("button", { name: "Something else" }).click();
        await page.getByRole("textbox", { name: "What is it?" }).fill("Birth certificate");
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await page.getByText("Birth certificate. Saved.").first().waitFor();
        await page.goto(new URL("/", page.url()).href);
        await page.getByRole("link", { name: /^Show all \d+: Documents$/ }).click();
        await page.getByRole("link", { name: "Birth certificate", exact: true }).waitFor();
      },
    },
  ],
} satisfies Scenario;
