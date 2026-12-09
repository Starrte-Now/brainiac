// Where signing in lands. An open redirect here would hand a signed-in person, or the Clerk session a link like
// `/sign-in?redirect_url=…` carries along, to any address an attacker picks.
import { describe, expect, it } from "vite-plus/test";

import { landing } from "./pages.ts";

const ORIGIN = "https://brainiac.test";
const CLERK = "https://example-1.clerk.accounts.dev";

describe("landing after sign-in", () => {
  it("goes back to Clerk's authorize step for an MCP client, and nowhere else on Clerk", () => {
    const authorize = `${CLERK}/oauth/authorize-with-immediate-redirect?client_id=c1&state=s1`;
    expect(landing(authorize, ORIGIN, CLERK)).toBe(authorize);
    expect(landing(`${CLERK}/oauth/authorize?client_id=c1`, ORIGIN, CLERK)).toBe(
      `${CLERK}/oauth/authorize?client_id=c1`,
    );
    for (const elsewhere of [
      // Clerk's own ticket redemption, and its other pages.
      `${CLERK}/v1/tickets/accept?ticket=t1`,
      `${CLERK}/oauth/authorize/../../v1/tickets/accept`,
      `${CLERK}/`,
      // Look-alike hosts and schemes.
      "https://example-1.clerk.accounts.dev.evil.example/oauth/authorize",
      "http://example-1.clerk.accounts.dev/oauth/authorize",
      "https://evil.example/oauth/authorize",
      "//evil.example/oauth/authorize",
      String.raw`/\evil.example`,
      "javascript:alert(1)",
    ])
      expect(landing(elsewhere, ORIGIN, CLERK)).toBe(`${ORIGIN}/account`);
    // A stage without Clerk has no authorize step to go back to.
    expect(landing(authorize, ORIGIN)).toBe(`${ORIGIN}/account`);
  });

  it("stays on this origin for the site's own pages, and lands on the account page without one", () => {
    expect(landing("/approvals/a1?x=1", ORIGIN, CLERK)).toBe(`${ORIGIN}/approvals/a1?x=1`);
    expect(landing(null, ORIGIN, CLERK)).toBe(`${ORIGIN}/account`);
    expect(landing("", ORIGIN, CLERK)).toBe(`${ORIGIN}/account`);
  });
});
