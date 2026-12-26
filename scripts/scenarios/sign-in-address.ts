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
    {
      name: "signed out, any page of the site goes straight to sign-in and remembers where she was",
      run: async (page) => {
        await page.goto(new URL("/?from=mail", page.url()).toString());
        await page.waitForURL(
          (url) => url.pathname === "/sign-in" && url.searchParams.get("next") === "/?from=mail",
        );
      },
    },
    {
      name: "a live session the site can't use stops there instead of going round",
      run: async (page) => {
        // The session sign-in would find for an account whose record was deleted.
        await page.route("**/auth.js", (route) =>
          route.fulfill({
            contentType: "text/javascript",
            body: `window.kipiAuth = { ready: Promise.resolve(), fresh: async () => {}, signedIn: async () => true, go: (url) => location.replace(url) };`,
          }),
        );
        await page.goto(new URL("/", page.url()).toString());
        await page.getByText("Sign in to see your record.").waitFor();
        if (new URL(page.url()).pathname !== "/") throw new Error(`it stopped at ${page.url()}`);
        await page.goto(new URL("/account", page.url()).toString());
        await page.getByText("Sign in to see your record.").waitFor();
      },
    },
    {
      name: "a browser nobody has signed in on is told what Kipi is, and one that has is asked for the passkey",
      run: async (page, { another }) => {
        const { page: theirs } = await another();
        const address = new URL("/sign-in", page.url()).href;
        await theirs.goto(address);
        await theirs.getByRole("heading", { level: 1, name: "Start your record." }).waitFor();
        await theirs.getByText(/^Keep every grade, score and date/).waitFor();
        await theirs.evaluate(() => localStorage.setItem("kipi:been", "1"));
        await theirs.goto(address);
        await theirs.getByRole("heading", { level: 1, name: "Sign in to your record." }).waitFor();
        await theirs.getByRole("button", { name: "Start your record" }).click();
        await theirs.getByRole("heading", { level: 1, name: "Start your record." }).waitFor();
      },
    },
  ],
} satisfies Scenario;
