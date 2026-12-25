import { readdirSync } from "node:fs";
import { join } from "node:path";

import type { Scenario } from "./scenario.ts";

const LEILA = join(import.meta.dirname, "../../fixtures/people/leila");
const papers = ["education", "identity"].flatMap((folder) =>
  readdirSync(join(LEILA, folder)).map((name) => join(LEILA, folder, name)),
);

export default {
  empty: true,
  next: "/",
  steps: [
    {
      name: "she adds a pile of files at once, and the one that can't be added says why",
      run: async (page) => {
        await page.locator('input[type="file"]').first().setInputFiles(papers);
        await page.waitForURL((url) => url.pathname === "/files");
        await page.getByText(`${papers.length} files added`).waitFor();
        await page
          .locator('input[type="file"]')
          .first()
          .setInputFiles({ name: "blank.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(0) });
        await page.getByRole("heading", { name: "One wasn't added" }).waitFor();
        await page.getByText("It's empty.").waitFor();
        await page.getByRole("button", { name: "Put away: blank.pdf" }).click();
        await page.getByRole("heading", { name: "One wasn't added" }).waitFor({ state: "detached" });
      },
    },
    {
      name: "one press takes Kipi's guess, and the page goes to its pile",
      run: async (page) => {
        const guess = page.getByRole("button", { name: "transcript-ba-linguistics.pdf is: Transcript" });
        await guess.click();
        await guess.waitFor({ state: "detached" });
        await page.getByRole("button", { name: /^Transcripts\b/ }).waitFor();
      },
    },
    {
      name: "she says what several are in one go",
      run: async (page) => {
        await page.getByRole("button", { name: "Choose several" }).click();
        for (const name of ["passport-columbia-2025.jpg", "passport-qasreyn-2023.jpg"])
          await page.getByRole("button", { name }).click();
        await page.getByLabel("Say what the chosen files are").click();
        await page.getByRole("option", { name: "Passport", exact: true }).click();
        await page.getByText("2 files: Passport").first().waitFor();
      },
    },
    {
      name: "she goes through them one by one, fixes the details, and they're kept",
      run: async (page) => {
        await page.goto(new URL("/files", page.url()).toString());
        await page.getByRole("link", { name: "Go through them" }).click();
        const place = page.locator(".place span");
        await place.filter({ hasText: `1 of ${papers.length}` }).waitFor();
        const first = await page.getByRole("heading", { level: 1 }).textContent();
        await page.getByRole("textbox", { name: "Issuer", exact: true }).fill("Qasreyn National University");
        await page.getByRole("button", { name: "Next" }).click();
        await place.filter({ hasText: `2 of ${papers.length}` }).waitFor();
        await page.keyboard.press("ArrowLeft");
        await page.getByRole("heading", { level: 1, name: first ?? "" }).waitFor();
        await page.waitForFunction(
          "document.querySelector('#field-issuer')?.value === 'Qasreyn National University'",
        );
        for (let n = 2; n <= papers.length; n++) {
          await page.getByRole("button", { name: "Next" }).click();
          await place.filter({ hasText: `${n} of ${papers.length}` }).waitFor();
        }
        await page.getByRole("link", { name: "Done" }).click();
        await page.waitForURL((url) => url.pathname === "/files");
      },
    },
  ],
} satisfies Scenario;
