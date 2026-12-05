import type { Page } from "playwright";

import type { Scenario } from "./scenario.ts";

// /sign-in drops what a link could plant in its address for Clerk's form to act on: a sign-in ticket (anyone with a
// passkey can mint one for their own account, #225) and a forced landing, which Clerk reads from the fragment too and
// prefers to where the page means to land. Signed out, on any stage: the page cleans its address before Clerk loads.
const PLANTED = encodeURIComponent("https://clerk.example/v1/tickets/accept?ticket=t1");

const address = (page: Page) => page.evaluate(() => location.pathname + location.search + location.hash);

export default {
  empty: true,
  next: "/account",
  steps: [
    {
      name: "a link's ticket and forced landing are gone before sign-in",
      run: async (page) => {
        await page.context().clearCookies();
        await page.goto(
          new URL(
            `/sign-in?__clerk_ticket=t2&sign_in_force_redirect_url=${PLANTED}#/factor-one?sign_in_force_redirect_url=${PLANTED}&sign_up_force_redirect_url=${PLANTED}&keep=1`,
            page.url(),
          ).toString(),
        );
        await page.waitForFunction(() => location.hash === "#/factor-one?keep=1");
        const seen = await address(page);
        if (seen !== "/sign-in#/factor-one?keep=1") throw new Error(`the address kept: ${seen}`);
      },
    },
    {
      name: "a forced landing put in its fragment later is gone too",
      run: async (page) => {
        // What a window that opened this one can do: change only the fragment, so the page doesn't load again.
        await page.evaluate((planted) => {
          location.hash = `#/?sign_in_force_redirect_url=${planted}&keep=2`;
        }, PLANTED);
        await page.waitForFunction(() => location.hash === "#/?keep=2");
      },
    },
  ],
} satisfies Scenario;
