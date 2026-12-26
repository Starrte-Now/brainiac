import type { Page } from "playwright";

import type { Scenario } from "./scenario.ts";

const at = (page: Page, path: string) => page.waitForURL((url) => url.pathname + url.hash === path);
const focused = (page: Page) =>
  page.evaluate<string>(
    "document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName",
  );

export default {
  next: "/",
  steps: [
    {
      name: "the number keys go to each place",
      run: async (page) => {
        await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
        for (const [key, path] of [
          ["3", "/files"],
          ["4", "/diary"],
          ["2", "/today"],
          ["1", "/"],
        ] as const) {
          await page.keyboard.press(key);
          await at(page, path);
        }
        await page.getByRole("heading", { level: 1, name: "Home" }).waitFor();
      },
    },
    {
      name: "the arrows turn the tabs, j and k move along the list, Enter opens and Esc goes back",
      run: async (page) => {
        await page.getByRole("button", { name: /^Study/ }).click();
        await page.getByRole("link", { name: /^Tests \d/ }).click();
        await at(page, "/#TestScore");
        await page.keyboard.press("ArrowLeft");
        await at(page, "/#Education");
        await page.keyboard.press("ArrowRight");
        await at(page, "/#TestScore");
        await page.keyboard.press("j");
        const first = await focused(page);
        await page.keyboard.press("j");
        const second = await focused(page);
        await page.keyboard.press("k");
        if (first === second || (await focused(page)) !== first)
          throw new Error(`j and k went from ${first} to ${second} to ${await focused(page)}`);
        await page.keyboard.press("Enter");
        await page.waitForURL(/\/n\/\w{26}$/);
        await page.getByRole("complementary").locator("[data-back]").waitFor();
        const opened = page.url();
        await page.keyboard.press("j");
        await page.waitForURL((url) => /\/n\/\w{26}$/.test(url.pathname) && url.href !== opened);
        await page.keyboard.press("Escape");
        await page.waitForURL((url) => url.pathname === "/");
      },
    },
    {
      name: "/ opens Find, where typing only types, and Esc closes it without leaving the page",
      run: async (page) => {
        await page.keyboard.press("3");
        await page.getByRole("heading", { level: 1, name: "No files yet." }).waitFor();
        const under = Number(await page.evaluate("document.documentElement.scrollHeight - innerHeight"));
        if (under > 0) throw new Error(`the empty page scrolls ${under}px to nothing`);
        await page.keyboard.press("/");
        const search = page.getByRole("combobox", { name: "Find anything" });
        await search.waitFor();
        await page.keyboard.type("b14?");
        if ((await search.inputValue()) !== "b14?") throw new Error("a shortcut took what was typed");
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "detached" });
        await at(page, "/files");
      },
    },
    {
      name: "? lists the keys, and turning them off leaves only ⌘K",
      run: async (page) => {
        await page.keyboard.press("?");
        const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
        await help.waitFor();
        await help.getByRole("switch", { name: /Single-key shortcuts/ }).click();
        await page.keyboard.press("Escape");
        await help.waitFor({ state: "detached" });
        await page.keyboard.press("1");
        await page.keyboard.press("ControlOrMeta+k");
        await page.getByRole("combobox", { name: "Find anything" }).waitFor();
        await at(page, "/files");
        await page.keyboard.type("hotkeys");
        await page.getByRole("option", { name: "Keyboard shortcuts" }).click();
        await help.getByRole("switch", { name: /Single-key shortcuts/ }).click();
        await page.keyboard.press("Escape");
        await help.waitFor({ state: "detached" });
        await page.keyboard.press("1");
        await at(page, "/");
      },
    },
  ],
} satisfies Scenario;
