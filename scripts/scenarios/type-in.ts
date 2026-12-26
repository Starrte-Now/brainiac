import type { Scenario } from "./scenario.ts";

export default {
  empty: true,
  next: "/new",
  steps: [
    {
      name: "she types in a score, is told what's missing, and it opens as a private note",
      run: async (page) => {
        await page.getByRole("link", { name: "Test score" }).click();
        await page.getByRole("button", { name: "Keep it" }).click();
        await page.getByText("Fill in “Test” first.").waitFor();
        await page.getByRole("combobox", { name: "Test" }).click();
        await page.getByRole("option", { name: "GRE" }).click();
        await page.getByRole("listbox").waitFor({ state: "hidden" });
        await page.getByLabel("Score").fill("328");
        await page.getByLabel("Taken on").fill("2026-12-12");
        await page.getByRole("button", { name: "Keep it" }).click();
        await page.waitForURL(/\/n\/\w{26}$/);
        await page.getByRole("heading", { level: 1, name: "GRE, December 2026" }).waitFor();
        await page.locator(".badge.sensitive").waitFor();
      },
    },
    {
      name: "what she typed is there after a reload, and nothing of it is kept on the device",
      run: async (page) => {
        const { pathname } = new URL(page.url());
        const kept = await page.evaluate<string>(`(async () => {
          const all = [];
          for (const { name } of await indexedDB.databases()) {
            const db = await new Promise((done) => { const open = indexedDB.open(name); open.onsuccess = () => done(open.result); });
            for (const store of db.objectStoreNames)
              all.push(await new Promise((done) => { const get = db.transaction(store).objectStore(store).getAll(); get.onsuccess = () => done(get.result); }));
            db.close();
          }
          return JSON.stringify(all);
        })()`);
        if (kept.includes("GRE, December 2026")) throw new Error("the score is kept on this device");
        await page.reload();
        await page.getByRole("heading", { level: 1, name: "GRE, December 2026" }).waitFor();
        if (new URL(page.url()).pathname !== pathname) throw new Error(`the note moved to ${page.url()}`);
      },
    },
  ],
} satisfies Scenario;
