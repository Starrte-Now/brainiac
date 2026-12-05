import type { Scenario } from "./scenario.ts";

// /sign-in drops what a link could plant in its address for Clerk's form to act on: a sign-in ticket (anyone with a
// passkey can mint one for their own account, #225) and a forced landing, which Clerk reads from the fragment too and
// prefers to where the page means to land; only a landing that is the page's own stays. Signed out, on any stage, on
// Clerk's start route, which Clerk never moves away from: the page cleans its address before Clerk loads.
const PLANTED = encodeURIComponent("https://clerk.example/v1/tickets/accept?ticket=t1");

export default {
  empty: true,
  next: "/account",
  steps: [
    {
      name: "a link's ticket and forced landing are gone before sign-in",
      run: async (page) => {
        await page.context().clearCookies();
        const signIn = new URL("/sign-in", page.url());
        // Clerk's own round trip carries the page's landing (the account page here), which stays.
        const own = encodeURIComponent(new URL("/account", page.url()).toString());
        await page.goto(
          `${signIn}?__clerk_ticket=t2&sign_in_force_redirect_url=${PLANTED}#/?sign_in_force_redirect_url=${PLANTED}&sign_up_force_redirect_url=${PLANTED}&redirect_url=${PLANTED}&sign_in_fallback_redirect_url=${own}&keep=1`,
        );
        await page.waitForURL((url) => {
          const fragment = new URLSearchParams(url.hash.split("?")[1]);
          return (
            url.search === "" &&
            [...fragment.keys()].join() === "sign_in_fallback_redirect_url,keep" &&
            fragment.get("sign_in_fallback_redirect_url") === decodeURIComponent(own)
          );
        });
      },
    },
    {
      name: "a forced landing put in its fragment later is gone too",
      run: async (page) => {
        // What a window that opened this one can do: change only the fragment, so the page doesn't load again.
        await page.evaluate(`location.hash = "#/?sign_in_force_redirect_url=${PLANTED}&keep=2"`);
        await page.waitForURL((url) => url.hash === "#/?keep=2");
      },
    },
  ],
} satisfies Scenario;
