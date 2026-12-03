// Who a request speaks for, and what its passkey check allows. Clerk's SDK checks the tokens; these build them as
// Clerk does (the claims of a real development session token), signed with a key made here and handed over as
// CLERK_JWT_KEY, so nothing reaches Clerk.
import { generateKeyPairSync } from "node:crypto";

import fc from "fast-check";
import { SignJWT } from "jose";
import { describe, expect, it } from "vite-plus/test";

import { serveDev } from "../dev.ts";
import { checkedOf, frontendApi, identityOf, passkeyIds, proofOf, vouched, type Who } from "./identity.ts";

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

/**
 * A passkey as Clerk's Backend API lists it (`Passkey` in its spec, 2026-08-20): no creation time, which is why
 * passkeys.ts keeps its own.
 */
const passkey = (id: string) => ({
  id,
  object: "passkey",
  name: "Phone",
  last_used_at: 0,
  verification: null,
});

describe("a Clerk session", () => {
  it("signs in the person it names, for this origin's pages only", async () => {
    expect(await who()).toEqual({ userId: "user_nadia", sessionId: "sess_1" });
    // Another site on the same Clerk instance, a key that isn't Clerk's, and a token past its minute.
    expect(await who({ azp: "https://evil.example" })).toBeUndefined();
    expect(await who({ key: strangerKey })).toBeUndefined();
    expect(await who({ age: 600 })).toBeUndefined();
    expect(await (await identityOf(env)).who(new Request(`${ORIGIN}/api/session`))).toBeUndefined();
  });

  it("approves only just after a passkey check, and opens vault originals for ten minutes", async () => {
    // Signed in by an email code a moment ago: a first factor is never enough.
    const byEmail = await signedIn({ fva: [0, -1] });
    expect(proofOf(byEmail)).toBeUndefined();
    expect(vouched(byEmail)).toBe(false);

    const justNow = await signedIn({ fva: [30, 0] });
    expect(vouched(justNow)).toBe(true);
    expect(proofOf(justNow)).toMatchObject({ credentialId: "sess_1", counter: 0 });
    expect(JSON.parse(proofOf(justNow)?.assertion ?? "{}")).toMatchObject({
      user: "user_nadia",
      session: "sess_1",
    });

    const minutesAgo = await signedIn({ fva: [30, 4] });
    expect(proofOf(minutesAgo)).toBeUndefined();
    expect(vouched(minutesAgo)).toBe(true);

    const longAgo = await signedIn({ fva: [30, 12] });
    expect(proofOf(longAgo)).toBeUndefined();
    expect(vouched(longAgo)).toBe(false);
  });

  it("is nobody on a stage without Clerk's keys", async () => {
    expect(await who({}, { STAGE: "standalone" })).toBeUndefined();
  });

  it("reads a person's passkeys from Clerk's own JSON, and refuses a list it can't read", () => {
    expect(passkeyIds({ id: "user_nadia", passkeys: [passkey("idn_1"), passkey("idn_2")] })).toEqual([
      "idn_1",
      "idn_2",
    ]);
    expect(passkeyIds({ id: "user_nadia", passkeys: [] })).toEqual([]);
    // Nothing to go on is no passkeys; a list that isn't one must never read as "none waiting".
    expect(passkeyIds({ id: "user_nadia" })).toEqual([]);
    expect(() => passkeyIds({ passkeys: "idn_1" })).toThrow();
    expect(() => passkeyIds({ passkeys: [{ name: "Phone" }] })).toThrow();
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
/** Every passkey on the account waited long ago. */
const waited = async () => NOW - 30 * 24 * 60 * 60_000;
/** The account lookup of a session that must never need one. */
const neverAsked = () => Promise.reject(new Error("asked about the account for a session with no check"));

describe("what a passkey check allows", () => {
  it("allows nothing without a recent check, and doesn't ask Clerk about the account for it", async () => {
    expect(await checkedOf(session(), neverAsked, NOW)).toEqual({ passkey: false });
    expect(await checkedOf(session(NOW - 11 * 60_000), neverAsked, NOW)).toEqual({ passkey: false });
  });

  it("approves just after a check and opens originals for ten minutes, once the account's passkeys have waited", async () => {
    const fresh = await checkedOf(session(NOW - 30_000), waited, NOW);
    expect(fresh.passkey).toBe(true);
    expect(fresh.proof).toMatchObject({ credentialId: "sess_1" });
    expect(await checkedOf(session(NOW - 5 * 60_000), waited, NOW)).toEqual({ passkey: true });
  });

  it("allows nothing while a passkey new to the account waits, and says until when", async () => {
    const until = NOW + 71 * 60 * 60_000;
    expect(await checkedOf(session(NOW - 30_000), async () => until, NOW)).toEqual({
      passkey: false,
      waitsUntil: until,
    });
    // The wait ends on its minute, not before.
    expect(await checkedOf(session(NOW - 30_000), async () => NOW + 1, NOW)).toHaveProperty("waitsUntil");
    expect(await checkedOf(session(NOW - 30_000), async () => NOW, NOW)).toHaveProperty("proof");
    // Its notice couldn't be sent: it waits with no end yet.
    expect(await checkedOf(session(NOW - 30_000), async () => Number.POSITIVE_INFINITY, NOW)).toEqual({
      passkey: false,
      waitsUntil: Number.POSITIVE_INFINITY,
    });
  });

  it("allows nothing when the account has no passkey left, and asks for one rather than a wait", async () => {
    expect(await checkedOf(session(NOW - 30_000), async () => undefined, NOW)).toEqual({ passkey: false });
  });
});

/** Clerk's side, as its token reports it: whole minutes between a passkey check and the token's making. */
const reported = (checkedSecondsAgo: number, tokenAge: number): readonly [number, number] => [
  30,
  Math.floor((checkedSecondsAgo - tokenAge) / 60),
];

describe("what a passkey check allows, for every age of the check", () => {
  /** Every second from a minute in the future (a clock ahead of ours) to well past both windows. */
  const ages = Array.from({ length: 800 }, (_, i) => (i - 60) * 1000);

  it("never approves with a check too old to open a vault original, and gives up both at their limits", () => {
    for (const age of ages) {
      const asking = session(NOW - age);
      // Approving is the narrower window, so a proof always comes with the wider one.
      if (proofOf(asking, NOW)) expect(vouched(asking, NOW)).toBe(true);
      expect(proofOf(asking, NOW) !== undefined).toBe(age < 2 * 60_000);
      expect(vouched(asking, NOW)).toBe(age < 10 * 60_000);
    }
    expect(proofOf(session(), NOW)).toBeUndefined();
    expect(vouched(session(), NOW)).toBe(false);
  });

  it("allows only what the check and the account's passkeys both allow, whatever the two say", async () => {
    const answers = [undefined, 0, NOW - 1, NOW, NOW + 1, NOW + 72 * 60 * 60_000, Number.POSITIVE_INFINITY];
    for (const age of ages.filter((_, i) => i % 7 === 0)) {
      for (const at of answers) {
        let calls = 0;
        const asking = session(NOW - age);
        const checked = await checkedOf(asking, async () => (calls++, at), NOW);
        const hasWaited = at !== undefined && at <= NOW;
        expect(checked.passkey).toBe(vouched(asking, NOW) && hasWaited);
        expect(checked.proof !== undefined).toBe(proofOf(asking, NOW) !== undefined && hasWaited);
        // A wait is named only for a session that would otherwise be let in, and never alongside being let in.
        expect(checked.waitsUntil).toBe(
          vouched(asking, NOW) && at !== undefined && at > NOW ? at : undefined,
        );
        // The account is calls about (a call to Clerk) only for a session whose check is recent enough to matter.
        expect(calls).toBe(vouched(asking, NOW) ? 1 : 0);
      }
    }
  });

  it("counts a check as fresh for under three minutes: Clerk says its age in whole minutes, so two can be nearly three", async () => {
    // Every second a check can be old, with a token made any second of its one-minute life.
    for (let checkedSecondsAgo = 0; checkedSecondsAgo <= 400; checkedSecondsAgo++) {
      for (let tokenAge = 0; tokenAge <= Math.min(59, checkedSecondsAgo); tokenAge++) {
        const [, minutes] = reported(checkedSecondsAgo, tokenAge);
        // identity.ts `passkeyAtOf`: the token's time less the minutes it reports.
        const asking = session(NOW - tokenAge * 1000 - minutes * 60_000);
        if (proofOf(asking, NOW)) expect(checkedSecondsAgo).toBeLessThan(180);
        if (checkedSecondsAgo < 120) expect(proofOf(asking, NOW)).toBeDefined();
      }
    }
    // The same through Clerk's own token: checked 170 seconds ago, on a token made 55 seconds ago, still approves.
    const late = await signedIn({ fva: reported(170, 55), age: 55 });
    expect(proofOf(late)).toBeDefined();
    const tooLate = await signedIn({ fva: reported(185, 1), age: 1 });
    expect(proofOf(tooLate)).toBeUndefined();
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
