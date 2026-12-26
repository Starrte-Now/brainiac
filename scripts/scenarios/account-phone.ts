import type { Scenario } from "./scenario.ts";

const BAR = "Main, at the bottom";

/** Account is the Worker's own page, so its bar is written apart from the site's and can fall behind it. */
export default {
  next: "/account",
  steps: [
    {
      name: "on a phone Account has the same bar as the site, in the same place",
      run: async (page) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const bar = page.getByRole("navigation", { name: BAR });
        const look = async () => {
          await bar.waitFor();
          const boxes = await Promise.all(
            [
              ...(await bar.getByRole("link", { name: /Home|Needs you|Files/ }).all()),
              bar.getByText("Add", { exact: true }),
              bar.getByLabel("Find"),
            ].map((one) => one.boundingBox()),
          );
          return boxes.map((box) => box && [box.x, box.y, box.width, box.height].map(Math.round).join(" "));
        };
        await page.getByRole("heading", { level: 1, name: /open your record/ }).waitFor();
        if (await page.getByRole("navigation", { name: "Main", exact: true }).isVisible())
          throw new Error("the places are on top too");
        const account = await look();
        await bar.getByRole("link", { name: "Files" }).click();
        await page.waitForURL((url) => url.pathname === "/files");
        const site = await look();
        if (account.length !== 5 || account.join() !== site.join())
          throw new Error(`Account's bar is at ${account.join(", ")} and the site's at ${site.join(", ")}`);
      },
    },
    {
      name: "Find on Account opens the site's, once",
      run: async (page) => {
        await page.goto(new URL("/account", page.url()).href);
        await page.getByRole("navigation", { name: BAR }).getByLabel("Find").click();
        const find = page.getByRole("combobox", { name: /find/i });
        await find.waitFor();
        await page.waitForURL((url) => url.pathname === "/" && url.hash === "");
        await page.reload();
        await page.getByRole("heading", { level: 1, name: "Your data" }).waitFor();
        if (await find.isVisible()) throw new Error("Find opened again");
      },
    },
  ],
} satisfies Scenario;
