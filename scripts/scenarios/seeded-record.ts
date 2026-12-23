import type { Scenario } from "./scenario.ts";

const score = "ielts-academic · 8.0 · 2026-11-02";

export default {
  next: "/record",
  steps: [
    {
      name: "the overview lists her record",
      run: async (page) => {
        await page.getByRole("link", { name: score }).waitFor();
        await page.getByText("TUM MSc Informatics, Winter 2027").waitFor();
        await page.getByText("superseded", { exact: true }).waitFor();
      },
    },
    {
      name: "a test score opens as a sensitive note",
      run: async (page) => {
        await page.getByRole("link", { name: score }).click();
        await page.waitForURL(/\/n\//);
        await page.getByText("facts/tests/ielts-2026-11.md", { exact: true }).waitFor();
        await page.getByText("sensitive", { exact: true }).waitFor();
      },
    },
  ],
} satisfies Scenario;
