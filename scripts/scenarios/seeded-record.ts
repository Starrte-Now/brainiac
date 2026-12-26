import type { Scenario } from "./scenario.ts";

const score = "ielts-academic · 8.0 · 2026-11-02";

export default {
  next: "/",
  steps: [
    {
      name: "the overview lists her record",
      run: async (page) => {
        await page.getByRole("list", { name: "Ready to copy" }).getByText("8.0").waitFor();
        await page.getByRole("button", { name: /^Applying to/ }).click();
        await page.getByRole("listitem").getByText("TUM MSc Informatics, Winter 2027").first().waitFor();
        await page.getByRole("button", { name: /^Study/ }).click();
        await page.getByRole("link", { name: score }).waitFor();
        await page.getByText("replaced", { exact: true }).waitFor();
      },
    },
    {
      name: "a test score opens, and says only she can see it",
      run: async (page) => {
        await page.getByRole("link", { name: score }).click();
        await page.waitForURL(/\/n\//);
        await page.getByRole("heading", { level: 1, name: "IELTS Academic, November 2026" }).waitFor();
        await page.getByRole("button", { name: "Only you can see it" }).waitFor();
      },
    },
  ],
} satisfies Scenario;
