import type { Scenario } from "./scenario.ts";

const PLANTED = encodeURIComponent("https://clerk.example/v1/tickets/accept?ticket=t1");

export default {
  empty: true,
  next: "/account",
  steps: [
    {
      name: "a link's ticket and forced landing are gone before sign-in",
      run: async (page) => {
        await page.context().clearCookies();
        const own = new URL("/account", page.url()).toString();
        const ownParam = encodeURIComponent(own);
        await page.goto(
          `${String(new URL("/sign-in", page.url()))}?redirect_url=${ownParam}&__clerk_ticket=t2&sign_in_force_redirect_url=${PLANTED}` +
            `#/?sign_in_force_redirect_url=${ownParam}&sign_in_force_redirect_url=${PLANTED}&sign_up_force_redirect_url=${PLANTED}` +
            `&redirect_url=${PLANTED}&sign_in_fallback_redirect_url=${ownParam}&keep=1`,
        );
        await page.waitForURL((url) => {
          const fragment = new URLSearchParams(url.hash.split("?")[1]);
          return (
            [...url.searchParams.keys()].join() === "redirect_url" &&
            url.searchParams.get("redirect_url") === own &&
            [...fragment.keys()].join() === "sign_in_fallback_redirect_url,keep" &&
            fragment.get("sign_in_fallback_redirect_url") === own
          );
        });
      },
    },
    {
      name: "a forced landing put in its fragment later is gone too",
      run: async (page) => {
        // What a window that opened this one can do: change only the fragment, which doesn't load the page. The page
        // then reloads itself, since Clerk's router may already hold what was planted; a clean address alone isn't enough.
        await Promise.all([
          page.waitForEvent("load"),
          page.evaluate(`location.hash = "#/?sign_in_force_redirect_url=${PLANTED}&keep=2"`),
        ]);
        await page.waitForURL((url) => url.hash === "#/?keep=2");
      },
    },
  ],
} satisfies Scenario;
