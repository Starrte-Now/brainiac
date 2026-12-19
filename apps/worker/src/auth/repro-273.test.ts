// #273: one candidate cause of `POST /sign-in/passkey/:x 503`. A single failed look at Clerk's Account Portal
// (a timeout or network error) is cached as "portal on" for 60 seconds, so passkey sign-in answers 503 in that
// isolate for a minute even after the portal answers 404 (off) again.
import { afterEach, expect, it, vi } from "vite-plus/test";

import { identityOf } from "./identity.ts";

const HOST = "repro-273.clerk.accounts.dev";
const env = {
  STAGE: "pr-1",
  CLERK_PUBLISHABLE_KEY: `pk_test_${btoa(`${HOST}$`)}`,
  CLERK_SECRET_KEY: "sk_test_never-sent-anywhere",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("keeps passkey sign-in shut for a minute after one failed portal look", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // No status is a portal that can't be reached; a status is what it answers.
  const portal: { status?: number } = {};
  const looks: Array<string> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    looks.push(request.url);
    if (portal.status === undefined) throw new TypeError("fetch failed");
    return new Response(null, { status: portal.status });
  });
  const tickets = (await identityOf(env)).passkeyTickets;

  // The first look fails once: sign-in is shut, which is correct for that request.
  expect(await tickets?.open()).toBe(false);

  // The portal is off again (404) a second later, but the failed look is still cached.
  portal.status = 404;
  vi.advanceTimersByTime(1_000);
  expect(await tickets?.open()).toBe(false);
  expect(looks).toHaveLength(1);

  // Only after the 60-second cache runs out does sign-in reopen.
  vi.advanceTimersByTime(60_000);
  expect(await tickets?.open()).toBe(true);
  expect(looks).toHaveLength(2);
});
