// Who a request speaks for, and what its passkey check allows. Clerk's SDK checks the tokens; these build them as
// Clerk does (the claims of a real development session token), signed with a key made here and handed over as
// CLERK_JWT_KEY, so nothing reaches Clerk.
import { generateKeyPairSync } from "node:crypto";

import fc from "fast-check";
import { SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { serveDev } from "../dev.ts";
import { accountPortal, checkedOf, frontendApi, identityOf, vouched } from "./identity.ts";
import type { Who } from "./identity.ts";

const ORIGIN = "https://brainiac.test";
const FRONTEND_API = "https://example-1.clerk.accounts.dev";
const DEV_TOKEN = "a-dev-sign-in-token-for-tests";

const clerkKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
const strangerKey = generateKeyPairSync("rsa", { modulusLength: 2048 });

const env = {
  STAGE: "pr-1",
  CLERK_PUBLISHABLE_KEY: `pk_test_${btoa(`${new URL(FRONTEND_API).host}$`)}`,
  CLERK_SECRET_KEY: "sk_test_never-sent-anywhere",
  CLERK_JWT_KEY: clerkKey.publicKey.export({ type: "spki", format: "pem" }).toString(),
};

interface Token {
  /** Minutes since a first and a second factor were checked, -1 for never: Clerk's `fva`. */
  readonly fva?: readonly [number, number];
  /** The origin whose page the token was made for: Clerk's `azp`. */
  readonly azp?: string;
  readonly key?: typeof clerkKey;
  /** Seconds ago it was made. A session token lives 60. */
  readonly age?: number;
}

/** A session token as Clerk mints it, for `user_nadia`. */
function sessionToken({ fva = [0, -1], azp = ORIGIN, key = clerkKey, age = 1 }: Token = {}) {
  const iat = Math.floor(Date.now() / 1000) - age;
  return (
    new SignJWT({ fva, sid: "sess_1", sts: "active", v: 2, azp })
      // `cat` is how Clerk's SDK tells a session token from its other tokens; this is the real one's.
      .setProtectedHeader({ alg: "RS256", kid: "ins_test", typ: "JWT", cat: "cl_B7d4PD111AAA" })
      .setSubject("user_nadia")
      .setIssuer(FRONTEND_API)
      .setIssuedAt(iat)
      .setNotBefore(iat - 10)
      .setExpirationTime(iat + 60)
      .sign(key.privateKey)
  );
}

/** The request a page of ours makes with `token` as its session. */
const withToken = (token: string) =>
  new Request(`${ORIGIN}/api/session`, { headers: { authorization: `Bearer ${token}`, origin: ORIGIN } });

const who = async (token: Token = {}, settings: Parameters<typeof identityOf>[0] = env) =>
  (await identityOf(settings)).who(withToken(await sessionToken(token)));

/** Who it is, when the test needs there to be someone. */
async function signedIn(token: Token): Promise<Who> {
  const found = await who(token);
  if (!found) throw new Error("the token signed nobody in");
  return found;
}

describe("a Clerk session", () => {
  it("signs in the person it names, for this origin's pages only", async () => {
    expect(await who()).toEqual({ userId: "user_nadia", sessionId: "sess_1" });
    // Another site on the same Clerk instance, a key that isn't Clerk's, and a token past its minute.
    expect(await who({ azp: "https://evil.example" })).toBeUndefined();
    expect(await who({ key: strangerKey })).toBeUndefined();
    expect(await who({ age: 600 })).toBeUndefined();
    expect(await (await identityOf(env)).who(new Request(`${ORIGIN}/api/session`))).toBeUndefined();
  });

  it("never says a passkey was checked, whatever Clerk's token says: the Worker checks its own (approval-passkeys.ts)", async () => {
    // Clerk counts a passkey as a first factor, so a passkey check and an email code make the same token: [0, -1].
    // A second factor is never a passkey either: Clerk turns on MFA only for an authenticator app or a text code.
    for (const fva of [
      [0, -1],
      [30, 0],
      [0, 0],
      [-1, -1],
    ] as const) {
      const signed = await signedIn({ fva });
      expect(signed).toEqual({ userId: "user_nadia", sessionId: "sess_1" });
      expect(vouched(signed)).toBe(false);
    }
  });

  it("is nobody on a stage without Clerk's keys", async () => {
    expect(await who({}, { STAGE: "standalone" })).toBeUndefined();
  });

  it("reads Clerk's Frontend API from the publishable key", () => {
    expect(frontendApi(env.CLERK_PUBLISHABLE_KEY)).toBe(FRONTEND_API);
  });
});

/** The cookie the dev sign-in link sets for the fixture student. */
const devCookie = async () => {
  const res = await serveDev(
    new Request(`${ORIGIN}/dev/sign-in`, {
      method: "POST",
      headers: { authorization: `Bearer ${DEV_TOKEN}` },
    }),
    DEV_TOKEN,
    async () => undefined,
    async () => false,
  );
  return res.headers.get("set-cookie")?.split(";")[0] ?? "";
};
const asked = async (settings: Parameters<typeof identityOf>[0]) =>
  (await identityOf(settings)).who(
    new Request(`${ORIGIN}/api/session`, { headers: { cookie: await devCookie() } }),
  );

const NOW = Date.UTC(2026, 11, 2, 12);
/** A session that last checked a passkey at `passkeyAt`, if it did. */
const session = (passkeyAt?: number): Who => ({
  userId: "user_nadia",
  sessionId: "sess_1",
  ...(passkeyAt !== undefined && { passkeyAt }),
});

describe("what a passkey check allows", () => {
  it("opens originals for ten minutes after a check, never approves a change, and allows nothing without one", () => {
    expect(checkedOf(session(), NOW)).toEqual({ passkey: false });
    expect(checkedOf(session(NOW - 11 * 60_000), NOW)).toEqual({ passkey: false });
    // Approving takes a check made for that change (approval-passkeys.ts `approvalOf`), not the session's.
    expect(checkedOf(session(NOW - 30_000), NOW)).toEqual({ passkey: true });
    expect(checkedOf(session(NOW - 5 * 60_000), NOW)).toEqual({ passkey: true });
  });
});

describe("what a passkey check allows, for every age of the check", () => {
  /** Every second from a minute in the future (a clock ahead of ours) to well past both windows. */
  const ages = Array.from({ length: 800 }, (_, i) => (i - 60) * 1000);

  it("opens vault originals for ten minutes after a check, and gives up at its limit", () => {
    for (const age of ages) expect(vouched(session(NOW - age), NOW)).toBe(age < 10 * 60_000);
    expect(vouched(session(), NOW)).toBe(false);
  });
});

/** An OAuth access token as Clerk mints one for an MCP client that asked for `resource`. */
function accessToken(resource: string | undefined, key = clerkKey) {
  const iat = Math.floor(Date.now() / 1000) - 1;
  return new SignJWT({
    client_id: "https://claude.ai/oauth/client.json",
    scope: "profile email",
    ...(resource && { aud: resource }),
  })
    .setProtectedHeader({ alg: "RS256", kid: "ins_test", typ: "at+jwt" })
    .setSubject("user_nadia")
    .setIssuer(FRONTEND_API)
    .setJti("oat_1")
    .setIssuedAt(iat)
    .setNotBefore(iat - 10)
    .setExpirationTime(iat + 86_400)
    .sign(key.privateKey);
}

/** Whose record a request to /mcp with `token` opens, and for which client. */
const client = async (token: string) =>
  (await identityOf(env)).oauth?.client(
    new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}` } }),
  );

describe("an MCP client's token from Clerk", () => {
  it("opens the record of the person it names, only when it was issued for this origin's /mcp", async () => {
    expect(await client(await accessToken(`${ORIGIN}/mcp`))).toEqual({
      userId: "user_nadia",
      clientId: "https://claude.ai/oauth/client.json",
    });
    // A token Clerk issued to some other client of the same instance, for another resource or for none.
    expect(await client(await accessToken("https://other.example/mcp"))).toBeUndefined();
    expect(await client(await accessToken(undefined))).toBeUndefined();
    expect(await client(await accessToken(`${ORIGIN}/mcp`, strangerKey))).toBeUndefined();
    // A session token is for the site's own pages, never for /mcp.
    expect(await client(await sessionToken())).toBeUndefined();
  });

  // Clerk signs tokens for every OAuth client of its instance, and at first any of them opened /mcp. The rule, over
  // every audience a token can carry: it opens this origin's /mcp exactly when it names it, to the letter.
  it("opens /mcp exactly when the token names this origin's /mcp among its audiences (property)", async () => {
    const mine = `${ORIGIN}/mcp`;
    const audience = fc.constantFrom(
      mine,
      `${mine}/`,
      `${mine}2`,
      `${mine}?x=1`,
      ORIGIN,
      `${ORIGIN}/`,
      `${ORIGIN}/MCP`,
      mine.toUpperCase(),
      mine.replace("https:", "http:"),
      "https://other.example/mcp",
      `https://evil.example/?${mine}`,
      `${ORIGIN}.evil.example/mcp`,
      "",
      "*",
    );
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constant(undefined), audience, fc.array(audience, { maxLength: 4 })),
        async (aud) => {
          const iat = Math.floor(Date.now() / 1000) - 1;
          const token = await new SignJWT({
            client_id: "https://claude.ai/oauth/client.json",
            scope: "profile email",
            ...(aud !== undefined && { aud }),
          })
            .setProtectedHeader({ alg: "RS256", kid: "ins_test", typ: "at+jwt" })
            .setSubject("user_nadia")
            .setIssuer(FRONTEND_API)
            .setJti("oat_1")
            .setIssuedAt(iat)
            .setNotBefore(iat - 10)
            .setExpirationTime(iat + 86_400)
            .sign(clerkKey.privateKey);
          const named = [aud].flat().includes(mine);
          expect((await client(token))?.userId).toBe(named ? "user_nadia" : undefined);
        },
      ),
      { numRuns: 120 },
    );
  });

  it("has no OAuth server on a stage without Clerk", async () => {
    expect((await identityOf({ STAGE: "standalone" })).oauth).toBeUndefined();
    expect((await identityOf(env)).oauth?.issuer).toBe(FRONTEND_API);
  });
});

/**
 * Clerk as seen from a stage whose Frontend API is `host`: its Account Portal's sign-in page answers `portal`, and its
 * Backend API mints a ticket. Each test takes its own host, since an isolate remembers what a portal answered.
 */
async function ticketsFor(host: string, portal: () => Promise<Response>) {
  const requests: Array<string> = [];
  const minted: Array<unknown> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(`${request.method} ${request.url}`);
    if (request.url === "https://api.clerk.com/v1/sign_in_tokens") {
      minted.push(await request.json());
      return Response.json({
        object: "sign_in_token",
        id: "sit_1",
        user_id: "user_ravi",
        token: "ticket_1",
        status: "pending",
        url: "",
        created_at: 0,
        updated_at: 0,
      });
    }
    if (new URL(request.url).pathname === "/sign-in") {
      // Asked without following redirects: a redirect that ends on a 404 must not read as a portal that's off.
      expect(request.redirect).toBe("manual");
      return portal();
    }
    return new Response(null, { status: 500 });
  });
  const tickets = (await identityOf({ ...env, CLERK_PUBLISHABLE_KEY: `pk_test_${btoa(`${host}$`)}` }))
    .passkeyTickets;
  return { tickets, requests, minted };
}

describe("a passkey sign-in ticket", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // A ticket is a bearer token, and the portal's sign-in page redeems one from its address: while it answers, a link
  // to it carrying a ticket someone minted for their own account signs the visitor in to that account (issue #225).
  it("is never minted while the instance's Account Portal answers, or when it can't be reached", async () => {
    for (const [slug, portal] of [
      ["portal-on", async () => new Response("<html>")],
      [
        "portal-redirects",
        async () => new Response(null, { status: 302, headers: { location: "/sign-in/" } }),
      ],
      ["portal-down", async () => new Response(null, { status: 503 })],
      ["portal-unreachable", () => Promise.reject(new TypeError("fetch failed"))],
    ] as const) {
      const { tickets, requests } = await ticketsFor(`${slug}.clerk.accounts.dev`, portal);
      expect(await tickets?.open()).toBe(false);
      expect(await tickets?.mint("user_ravi")).toBeUndefined();
      // Clerk was never asked for a ticket, and the portal was looked at once.
      expect(requests).toEqual([`GET https://${slug}.accounts.dev/sign-in`]);
    }
  });

  it("is never minted for a Frontend API whose portal it can't name, which would look at the wrong host", async () => {
    // A Frontend API answers 404 at /sign-in itself, which must not read as a portal that's off.
    const { tickets, requests } = await ticketsFor(
      "auth.brainiac.example",
      async () => new Response(null, { status: 404 }),
    );
    expect(await tickets?.open()).toBe(false);
    expect(await tickets?.mint("user_ravi")).toBeUndefined();
    expect(requests).toEqual([]);
  });

  it("is minted for 60 seconds once the portal is off, which Clerk shows by a 404 on every portal page", async () => {
    const { tickets, requests, minted } = await ticketsFor(
      "portal-off.clerk.accounts.dev",
      async () => new Response(null, { status: 404 }),
    );
    expect(await tickets?.open()).toBe(true);
    expect(await tickets?.mint("user_ravi")).toBe("ticket_1");
    expect(minted).toEqual([{ user_id: "user_ravi", expires_in_seconds: 60 }]);
    expect(requests).toEqual([
      "GET https://portal-off.accounts.dev/sign-in",
      "POST https://api.clerk.com/v1/sign_in_tokens",
    ]);
  });

  it("shuts again within a minute of the portal coming back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let status = 404;
    const { tickets, requests } = await ticketsFor(
      "portal-back.clerk.accounts.dev",
      async () => new Response(null, { status }),
    );
    expect(await tickets?.open()).toBe(true);
    status = 200;
    vi.setSystemTime(Date.now() + 59_999);
    expect(await tickets?.open()).toBe(true);
    vi.setSystemTime(Date.now() + 1);
    expect(await tickets?.open()).toBe(false);
    expect(await tickets?.mint("user_ravi")).toBeUndefined();
    expect(requests).toEqual([
      "GET https://portal-back.accounts.dev/sign-in",
      "GET https://portal-back.accounts.dev/sign-in",
    ]);
  });

  it("looks for the portal beside Clerk's Frontend API, on production and development instances", () => {
    expect(accountPortal("https://clerk.brainiac.example")).toBe("https://accounts.brainiac.example");
    expect(accountPortal("https://example-1.clerk.accounts.dev")).toBe("https://example-1.accounts.dev");
    expect(accountPortal("https://auth.brainiac.example")).toBeUndefined();
  });

  it("has no tickets on a stage without Clerk", async () => {
    expect((await identityOf({ STAGE: "standalone" })).passkeyTickets).toBeUndefined();
  });
});

describe("a dev session", () => {
  it("signs the fixture student in where dev sign-in exists, and never on prod", async () => {
    const dev = { ...env, DEV_SIGN_IN_TOKEN: DEV_TOKEN };
    expect((await asked(dev))?.userId).toBe("dev:nadia.karim@example.edu");
    // Standalone: no Clerk at all, and the dev session still works.
    expect((await asked({ STAGE: "standalone", DEV_SIGN_IN_TOKEN: DEV_TOKEN }))?.userId).toBe(
      "dev:nadia.karim@example.edu",
    );
    expect(await asked(env)).toBeUndefined();
    // Even if the dev token were ever bound there.
    expect(await asked({ ...dev, STAGE: "prod" })).toBeUndefined();
  });

  it("names the fixture account's address without asking Clerk, and never on prod", async () => {
    const dev = { STAGE: "pr-1", DEV_SIGN_IN_TOKEN: DEV_TOKEN };
    const identity = await identityOf(dev);
    expect(await identity.emailOf("dev:nadia.karim@example.edu")).toBe("nadia.karim@example.edu");
    expect(await identity.emailsOf(["dev:nadia.karim+a@example.edu"])).toEqual(
      new Map([["dev:nadia.karim+a@example.edu", "nadia.karim+a@example.edu"]]),
    );
    const prod = await identityOf({ ...dev, STAGE: "prod" });
    expect(await prod.emailOf("dev:nadia.karim@example.edu")).toBeUndefined();
  });
});
