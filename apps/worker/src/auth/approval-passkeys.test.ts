// Brainiac's own passkeys, for signing in and approving, against real Postgres (PGlite) with every migration deploys apply, and a software
// passkey whose answers SimpleWebAuthn checks exactly as it would a browser's.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  addOptions,
  addPasskey,
  approvalOf,
  approvalPasskeys,
  assertionOf,
  checkedAt,
  checkOptions,
  checkPasskey,
  ID_LENGTH,
  sessionChecked,
  signInOptions,
  signInPasskey,
  registrationOf,
  removePasskey,
  standInApproval,
} from "./approval-passkeys.ts";
import type { Asker, Bound } from "./approval-passkeys.ts";
import { devUserId } from "./identity.ts";
import { accountPage, authScript } from "./pages.ts";
import { createAuthenticator } from "./test-authenticator.ts";

const MIGRATIONS = join(import.meta.dirname, "../../../../infra/migrations");
const ORIGIN = "https://brainiac.test";
const NOW = Date.UTC(2026, 11, 4, 12);
const NADIA: Asker = { userId: "user_nadia", sessionId: "sess_nadia" };
const OMAR: Asker = { userId: "user_omar", sessionId: "sess_omar" };

let db: PGlite;

beforeEach(async () => {
  db = new PGlite();
  for (const file of readdirSync(MIGRATIONS).toSorted()) {
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
});

/** The body the browser posts, through the shape check the route makes. */
const registration = (body: unknown) => {
  const parsed = registrationOf(JSON.parse(JSON.stringify(body)));
  if (!parsed) throw new Error("the route would refuse this registration's shape");
  return parsed;
};
const assertion = (body: unknown) => {
  const parsed = assertionOf(JSON.parse(JSON.stringify(body)));
  if (!parsed) throw new Error("the route would refuse this answer's shape");
  return parsed;
};

const HOUR = 60 * 60_000;

/** `asker` adds a passkey made on `device`, as the route does. */
async function add(asker: Asker, device = createAuthenticator(ORIGIN), now = NOW) {
  const options = await addOptions(db, asker, "nadia@example.com", ORIGIN, now);
  const added = await addPasskey(db, asker, registration(device.register(options)), ORIGIN, now);
  return { device, added };
}

/** `asker` signs with `device`, `later` after being handed the challenge. */
async function sign(asker: Asker, device: ReturnType<typeof createAuthenticator>, now = NOW, later = 0) {
  const options = await checkOptions(db, asker, ORIGIN, now);
  if (!options) throw new Error("no passkey to sign with");
  return checkPasskey(db, asker, assertion(device.authenticate(options)), ORIGIN, now + later);
}

/** What `asker`'s session check allows at `now` (index.ts `siteSession.checked`): opening originals. */
const allowed = (asker: Asker, now: number) => sessionChecked(db, asker, now);

/** Nadia's record, and a change on it a page asks her to approve: a plan's hash. */
const PLAN: Bound = { baseId: "base_nadia", action: "a".repeat(64) };

/** `asker` signs with `device` for the change `bound` names, `later` after being handed the challenge. */
async function signFor(
  asker: Asker,
  device: ReturnType<typeof createAuthenticator>,
  bound: Bound = PLAN,
  now = NOW,
  later = 0,
) {
  const options = await checkOptions(db, asker, ORIGIN, now, bound);
  if (!options) throw new Error("no passkey to sign with");
  return checkPasskey(db, asker, assertion(device.authenticate(options)), ORIGIN, now + later);
}

/** What the request approving `bound` gets at `now`, taking it (index.ts `siteSession.approval`). */
const approval = (asker: Asker, now: number, bound: Bound = PLAN) => approvalOf(db, asker, bound, now);

/** A passkey of Nadia's added ten days ago, from a phone. */
async function maturePhone() {
  const phone = createAuthenticator(ORIGIN);
  await add({ ...NADIA, sessionId: "sess_phone" }, phone, NOW - 10 * 24 * HOUR);
  return phone;
}

describe("a Brainiac passkey", () => {
  it("lets the session that signed with it approve, which Clerk's own passkey check never could", async () => {
    // Her first passkey counts at once, and making it counted as the session's check.
    expect(await checkOptions(db, NADIA, ORIGIN, NOW)).toBeUndefined();
    const { device, added } = await add(NADIA);
    expect(added).toEqual({ added: true });
    expect(await checkedAt(db, NADIA)).toBe(NOW);
    expect(await allowed(NADIA, NOW + 30_000)).toEqual({ passkey: true });
    // A change takes a check of its own, which her new passkey makes.
    expect(await signFor(NADIA, device)).toEqual({ checked: true });
    expect(await approval(NADIA, NOW + 30_000)).toMatchObject({ credentialId: NADIA.sessionId });

    const later = NOW + HOUR;
    expect((await allowed(NADIA, later)).passkey).toBe(false);
    expect(await sign(NADIA, device, later)).toEqual({ checked: true });
    expect((await allowed(NADIA, later + 30_000)).passkey).toBe(true);
    // Only her session: another of hers that never signed is let in to nothing.
    expect(await checkedAt(db, { ...NADIA, sessionId: "sess_other" })).toBeUndefined();
  });

  it("approves at once with a passkey added to an account long after sign-up, with no wait", async () => {
    const phone = await maturePhone();
    // A month-old account, signed in by email: her new laptop's passkey approves straight away.
    const { device } = await add(NADIA);
    expect(await signFor(NADIA, device)).toEqual({ checked: true });
    expect(await approval(NADIA, NOW)).toBeDefined();
    // And the phone's still does too.
    expect(await signFor(NADIA, phone, PLAN, NOW + HOUR)).toEqual({ checked: true });
    expect(await approval(NADIA, NOW + HOUR)).toBeDefined();
    expect(await sign(NADIA, device, NOW + 2 * HOUR)).toEqual({ checked: true });
    expect((await allowed(NADIA, NOW + 2 * HOUR)).passkey).toBe(true);
  });

  it("never approves for a session that added a passkey and took it out again", async () => {
    await maturePhone();
    const { device } = await add(NADIA);
    expect(await removePasskey(db, NADIA, device.id, NOW)).toBe("removed");
    // Only the phone's passkey is left, but this session never signed with it.
    expect(await checkedAt(db, NADIA)).toBeUndefined();
    expect((await allowed(NADIA, NOW)).passkey).toBe(false);
  });

  it("refuses a passkey that copies another's credential id, and counts no check for it", async () => {
    const phone = await maturePhone();
    // Anyone with her email can read the id off the account page; a device can claim any id it likes.
    const copy = createAuthenticator(ORIGIN, phone.id);
    expect((await add(NADIA, copy)).added).toEqual({ error: "That passkey is already added." });
    expect((await add(OMAR, createAuthenticator(ORIGIN, phone.id))).added).toHaveProperty("error");
    expect(await checkedAt(db, NADIA)).toBeUndefined();
    expect((await allowed(NADIA, NOW)).passkey).toBe(false);
    expect(await approvalPasskeys(db, OMAR.userId)).toEqual([]);
  });

  it("never approves with a passkey she removed after signing with it", async () => {
    const phone = await maturePhone();
    const key = createAuthenticator(ORIGIN);
    await add({ ...NADIA, sessionId: "sess_key" }, key, NOW - 9 * 24 * HOUR);
    expect(await sign(NADIA, key)).toEqual({ checked: true });
    expect(await signFor(NADIA, key)).toEqual({ checked: true });
    expect(await sign({ ...NADIA, sessionId: "sess_phone" }, phone)).toEqual({ checked: true });
    expect(await removePasskey(db, { ...NADIA, sessionId: "sess_phone" }, key.id, NOW)).toBe("removed");
    expect(await allowed(NADIA, NOW)).toEqual({ passkey: false });
    expect(await approval(NADIA, NOW)).toBeUndefined();
  });

  it("never removes a passkey on a check by one removed while the request ran", async () => {
    const phone = await maturePhone();
    const key = createAuthenticator(ORIGIN);
    await add({ ...NADIA, sessionId: "sess_key" }, key, NOW - 9 * 24 * HOUR);
    expect(await sign(NADIA, key)).toEqual({ checked: true });
    // She takes out the key just as a request on its check goes to remove the phone.
    const racing: typeof db = Object.create(db);
    racing.query = async (text: string, values?: Array<unknown>) => {
      if (text.includes(`delete from "approval_passkeys"`))
        await db.query(`delete from "approval_passkeys" where "credentialId" = $1`, [key.id]);
      return db.query(text, values);
    };
    expect(await removePasskey(racing, NADIA, phone.id, NOW)).toBe("needsPasskey");
    expect((await approvalPasskeys(db, NADIA.userId)).map((p) => p.credentialId)).toEqual([phone.id]);
  });

  it("takes an id as long as WebAuthn allows, and removes it again", async () => {
    const long = createAuthenticator(ORIGIN, Buffer.alloc(1023, 7).toString("base64url"));
    expect(long.id.length).toBe(ID_LENGTH);
    expect((await add(NADIA, long)).added).toEqual({ added: true });
    expect(await removePasskey(db, NADIA, long.id, NOW)).toBe("removed");
  });

  it("removes a passkey only after a check just now with one still hers", async () => {
    const phone = await maturePhone();
    const { device: laptop } = await add({ ...NADIA, sessionId: "sess_laptop" });
    // Signed in by email alone, a session can't take her passkeys away.
    expect(await removePasskey(db, NADIA, phone.id, NOW)).toBe("needsPasskey");
    expect(await removePasskey(db, NADIA, laptop.id, NOW)).toBe("needsPasskey");
    expect(await removePasskey(db, OMAR, phone.id, NOW)).toBe("missing");
    // Signing with the phone just now lets either go; two minutes on, it takes another check.
    expect(await sign(NADIA, phone)).toEqual({ checked: true });
    expect(await removePasskey(db, NADIA, laptop.id, NOW + 2 * 60_000)).toBe("needsPasskey");
    expect(await removePasskey(db, NADIA, laptop.id, NOW)).toBe("removed");
    expect(await removePasskey(db, NADIA, laptop.id, NOW)).toBe("missing");
    expect(await removePasskey(db, NADIA, phone.id, NOW)).toBe("removed");
    expect(await approvalPasskeys(db, NADIA.userId)).toEqual([]);
    expect(await checkOptions(db, NADIA, ORIGIN, NOW)).toBeUndefined();
  });

  it("takes each challenge once, from the session it was handed to, for five minutes", async () => {
    const phone = await maturePhone();
    const options = await checkOptions(db, NADIA, ORIGIN, NOW);
    if (!options) throw new Error("no options");
    const answer = assertion(phone.authenticate(options));
    // Another session of hers can't answer it: the challenge is the asking session's.
    const other = { ...NADIA, sessionId: "sess_other" };
    expect(await checkPasskey(db, other, answer, ORIGIN, NOW)).toHaveProperty("error");
    expect(await checkPasskey(db, NADIA, answer, ORIGIN, NOW)).toEqual({ checked: true });
    // The same answer again finds no challenge.
    expect(await checkPasskey(db, NADIA, answer, ORIGIN, NOW)).toHaveProperty("error");
    // Answered too late.
    expect(await sign(NADIA, phone, NOW, 5 * 60_000)).toHaveProperty("error");
    // An answer to an older challenge, from another tab, leaves the newer one to be answered.
    const first = await checkOptions(db, NADIA, ORIGIN, NOW);
    const second = await checkOptions(db, NADIA, ORIGIN, NOW);
    if (!first || !second) throw new Error("no options");
    expect(await checkPasskey(db, NADIA, assertion(phone.authenticate(first)), ORIGIN, NOW)).toHaveProperty(
      "error",
    );
    expect(await checkPasskey(db, NADIA, assertion(phone.authenticate(second)), ORIGIN, NOW)).toEqual({
      checked: true,
    });
  });

  it("keeps a session's new challenge while another session's ceremony prunes the old ones", async () => {
    const phone = await maturePhone();
    // Her last check was two days ago; she's handed a challenge now, and Omar starts a ceremony a moment later.
    expect(await sign(NADIA, phone, NOW - 48 * HOUR)).toEqual({ checked: true });
    const options = await checkOptions(db, NADIA, ORIGIN, NOW);
    if (!options) throw new Error("no options");
    await addOptions(db, OMAR, "omar@example.com", ORIGIN, NOW);
    expect(await checkPasskey(db, NADIA, assertion(phone.authenticate(options)), ORIGIN, NOW)).toEqual({
      checked: true,
    });
  });

  it("never lets its counter go back: an answer that lost the race to a newer one doesn't count", async () => {
    const phone = await maturePhone();
    const tab = { ...NADIA, sessionId: "sess_tab" };
    const early = await checkOptions(db, NADIA, ORIGIN, NOW);
    const late = await checkOptions(db, tab, ORIGIN, NOW);
    if (!early || !late) throw new Error("no options");
    const first = assertion(phone.authenticate(early));
    const second = assertion(phone.authenticate(late));
    expect(await checkPasskey(db, tab, second, ORIGIN, NOW)).toEqual({ checked: true });
    expect(await checkPasskey(db, NADIA, first, ORIGIN, NOW)).toHaveProperty("error");
    expect(await checkedAt(db, NADIA)).toBeUndefined();
  });

  it("never lets one person's passkey, or one never added, or one on another site, check for someone", async () => {
    const { device: omars } = await add(OMAR);
    const nadias = await maturePhone();
    const options = await checkOptions(db, NADIA, ORIGIN, NOW);
    if (!options) throw new Error("no options");
    // Only her own passkeys are offered to the device.
    expect(options.allowCredentials?.map((credential) => credential.id)).toEqual([nadias.id]);
    expect(await checkPasskey(db, NADIA, assertion(omars.authenticate(options)), ORIGIN, NOW)).toEqual({
      error: "That passkey isn't one of your Brainiac passkeys.",
    });
    expect(await sign(NADIA, createAuthenticator(ORIGIN))).toHaveProperty("error");
    // A page on another site that got her to sign: its origin is in what the device signed.
    const phishing = createAuthenticator("https://brainiac.evil");
    expect((await add(NADIA, phishing)).added).toHaveProperty("error");
    expect(await sign(NADIA, nadias)).toEqual({ checked: true });
  });

  it("is kept apart from the person's Clerk passkey on their device", async () => {
    const options = await addOptions(db, NADIA, "nadia@example.com", ORIGIN, NOW);
    // The same user handle as Clerk's would replace her Clerk passkey for this site.
    expect(Buffer.from(options.user.id, "base64url").toString()).not.toContain(NADIA.userId);
    expect(options.user.displayName).toBe("nadia@example.com (Brainiac)");
    expect(options.authenticatorSelection?.userVerification).toBe("required");
  });
});

describe("approving one change", () => {
  it("uses first passkey registration as approval for exactly the change shown, once", async () => {
    const device = createAuthenticator(ORIGIN);
    const options = await addOptions(db, NADIA, "nadia@example.com", ORIGIN, NOW, PLAN);
    const response = registration(device.register(options));
    expect(await approval(NADIA, NOW)).toBeUndefined();
    expect(await addPasskey(db, { ...NADIA, sessionId: "sess_other" }, response, ORIGIN, NOW)).toHaveProperty(
      "error",
    );
    expect(await addPasskey(db, OMAR, response, ORIGIN, NOW)).toHaveProperty("error");
    expect(await addPasskey(db, NADIA, response, ORIGIN, NOW)).toEqual({ added: true });
    expect(await approval(NADIA, NOW, { ...PLAN, action: "another" })).toBeUndefined();
    expect(await approval(NADIA, NOW, { ...PLAN, baseId: "base_other" })).toBeUndefined();
    expect(await approval({ ...NADIA, sessionId: "sess_other" }, NOW)).toBeUndefined();
    expect(await approval(NADIA, NOW)).toMatchObject({ credentialId: NADIA.sessionId });
    expect(await approval(NADIA, NOW)).toBeUndefined();
    expect(await addPasskey(db, NADIA, response, ORIGIN, NOW)).toHaveProperty("error");
  });

  it("never takes a challenge handed out to sign as one to make a passkey, or the other way round", async () => {
    const phone = await maturePhone();
    const signing = await checkOptions(db, NADIA, ORIGIN, NOW, PLAN);
    if (!signing) throw new Error("no passkey to sign with");
    const made = registration(createAuthenticator(ORIGIN).register(signing));
    expect(await addPasskey(db, NADIA, made, ORIGIN, NOW)).toHaveProperty("error");
    expect(await approval(NADIA, NOW)).toBeUndefined();
    await db.query(`delete from "approval_passkeys"`);
    const making = await addOptions(db, NADIA, "nadia@example.com", ORIGIN, NOW, PLAN);
    await add(NADIA, phone);
    expect(await checkPasskey(db, NADIA, assertion(phone.authenticate(making)), ORIGIN, NOW)).toHaveProperty(
      "error",
    );
    expect(await approval(NADIA, NOW)).toBeUndefined();
  });

  it("never approves with a first passkey made too late, or made for no change, or with its prompt canceled", async () => {
    // Canceled: the device made nothing, so nothing is answered and nothing approves.
    await addOptions(db, NADIA, "nadia@example.com", ORIGIN, NOW, PLAN);
    expect(await approval(NADIA, NOW)).toBeUndefined();
    // Too late: the challenge ran out, so the passkey isn't kept either.
    const late = createAuthenticator(ORIGIN);
    const stale = await addOptions(db, NADIA, "nadia@example.com", ORIGIN, NOW, PLAN);
    expect(
      await addPasskey(db, NADIA, registration(late.register(stale)), ORIGIN, NOW + 5 * 60_000),
    ).toHaveProperty("error");
    expect(await approval(NADIA, NOW + 5 * 60_000)).toBeUndefined();
    // Made on the account page, for no change: kept, and approves nothing until it signs for one.
    const { device, added } = await add(NADIA);
    expect(added).toEqual({ added: true });
    expect(await approval(NADIA, NOW)).toBeUndefined();
    expect(await signFor(NADIA, device)).toEqual({ checked: true });
    expect(await approval(NADIA, NOW)).toBeDefined();
  });

  it("approves exactly the change the passkey signed for, on that record, from that session, once", async () => {
    const phone = await maturePhone();
    expect(await signFor(NADIA, phone)).toEqual({ checked: true });
    // Another change, a plan that moved on (its hash is another), another record, another of her sessions, another
    // person: nothing.
    for (const [asker, bound] of [
      [NADIA, { ...PLAN, action: "b".repeat(64) }],
      [NADIA, { ...PLAN, baseId: "base_other" }],
      [{ ...NADIA, sessionId: "sess_other" }, PLAN],
      [OMAR, PLAN],
    ] as const)
      expect(await approvalOf(db, asker, bound, NOW)).toBeUndefined();
    // The change it was made for: once, with what the record keeps naming that change, the passkey and the time.
    const taken = await approval(NADIA, NOW + 30_000);
    expect(JSON.parse(taken?.assertion ?? "{}")).toEqual({
      user: NADIA.userId,
      session: NADIA.sessionId,
      record: PLAN.baseId,
      action: PLAN.action,
      passkey: phone.id,
      checkedAt: NOW,
    });
    // A replay, or a retry after the change was approved, finds nothing to take.
    expect(await approval(NADIA, NOW + 30_000)).toBeUndefined();
  });

  it("never lets the session's own check, or a check for another change, approve", async () => {
    const phone = await maturePhone();
    // Signed with no change named (to open an original): it approves nothing. On main it approved anything.
    expect(await sign(NADIA, phone)).toEqual({ checked: true });
    expect((await allowed(NADIA, NOW)).passkey).toBe(true);
    expect(await approval(NADIA, NOW)).toBeUndefined();
    // Signed for plan B while plan A's request asks: A gets nothing, and B's check is still B's.
    const other = { ...PLAN, action: "b".repeat(64) };
    expect(await signFor(NADIA, phone, other)).toEqual({ checked: true });
    expect(await approval(NADIA, NOW)).toBeUndefined();
    expect(await approval(NADIA, NOW, other)).toBeDefined();
  });

  it("refuses a check for a change that's too old, and a challenge answered too late", async () => {
    const phone = await maturePhone();
    expect(await signFor(NADIA, phone)).toEqual({ checked: true });
    expect(await approval(NADIA, NOW + 2 * 60_000)).toBeUndefined();
    // Handed out, then answered after five minutes: no check is kept.
    expect(await signFor(NADIA, phone, PLAN, NOW + HOUR, 5 * 60_000)).toHaveProperty("error");
    expect(await approval(NADIA, NOW + HOUR + 5 * 60_000)).toBeUndefined();
  });

  it("lets two requests for a change, from two tabs or a retry, take its check once", async () => {
    // PGlite answers one query at a time, so this shows a replay refused, not a race. The race rests on Postgres:
    // the second `delete … returning` waits on the row's lock, then finds the row gone.
    const phone = await maturePhone();
    expect(await signFor(NADIA, phone)).toEqual({ checked: true });
    const both = await Promise.all([approval(NADIA, NOW), approval(NADIA, NOW)]);
    expect(both.filter(Boolean).length).toBe(1);
    // Two tabs both signed the same change: still one approval between them.
    expect(await signFor(NADIA, phone)).toEqual({ checked: true });
    expect(await signFor(NADIA, phone)).toEqual({ checked: true });
    const again = await Promise.all([approval(NADIA, NOW), approval(NADIA, NOW), approval(NADIA, NOW)]);
    expect(again.filter(Boolean).length).toBe(1);
  });

  it("lets two tabs approve two changes, each with its own check, and each answer only once", async () => {
    const phone = await maturePhone();
    const other = { ...PLAN, action: "b".repeat(64) };
    const first = await checkOptions(db, NADIA, ORIGIN, NOW, PLAN);
    const second = await checkOptions(db, NADIA, ORIGIN, NOW, other);
    if (!first || !second) throw new Error("no options");
    // She answers the second tab first; the first tab's challenge is still there to answer.
    expect(await checkPasskey(db, NADIA, assertion(phone.authenticate(second)), ORIGIN, NOW)).toEqual({
      checked: true,
    });
    const answer = assertion(phone.authenticate(first));
    expect(await checkPasskey(db, NADIA, answer, ORIGIN, NOW)).toEqual({ checked: true });
    expect(await checkPasskey(db, NADIA, answer, ORIGIN, NOW)).toHaveProperty("error");
    // Another session can't answer a challenge handed to hers.
    const third = await checkOptions(db, NADIA, ORIGIN, NOW, PLAN);
    if (!third) throw new Error("no options");
    const elsewhere = { ...NADIA, sessionId: "sess_other" };
    expect(
      await checkPasskey(db, elsewhere, assertion(phone.authenticate(third)), ORIGIN, NOW),
    ).toHaveProperty("error");
    expect(await approval(NADIA, NOW)).toBeDefined();
    expect(await approval(NADIA, NOW, other)).toBeDefined();
    // Neither counted as the session's own check, which opens originals.
    expect(await allowed(NADIA, NOW)).toEqual({ passkey: false });
  });

  it("stands in for a dev session's check only for a dev account, for its one change, once", async () => {
    const dev = { userId: devUserId("nadia.karim@example.edu"), sessionId: "dev_session" };
    await standInApproval(db, dev, PLAN, NOW);
    expect(await approvalOf(db, dev, { ...PLAN, action: "b".repeat(64) }, NOW)).toBeUndefined();
    expect(await approvalOf(db, dev, PLAN, NOW)).toBeDefined();
    expect(await approvalOf(db, dev, PLAN, NOW)).toBeUndefined();
    // A real person's account never takes a stand-in.
    await expect(standInApproval(db, NADIA, PLAN, NOW)).rejects.toThrow(
      "Only a dev session's check is stood in for.",
    );
  });
});

describe("signing in with a Brainiac passkey", () => {
  const secret = "fixture-stage-signing-secret";

  it("signs in with a previously enrolled approval passkey, without another enrollment", async () => {
    const phone = await maturePhone();
    const { options, cookie } = await signInOptions(ORIGIN, secret, NOW);
    const response = assertion(phone.authenticate(options));
    expect(await signInPasskey(db, { cookie, response, origin: ORIGIN, secret, now: NOW })).toEqual({
      userId: NADIA.userId,
    });
    // Replayed, the same answer finds its challenge taken.
    expect(await signInPasskey(db, { cookie, response, origin: ORIGIN, secret, now: NOW })).toHaveProperty(
      "error",
    );
    expect(await approval(NADIA, NOW)).toBeUndefined();
    expect(await signFor(NADIA, phone)).toEqual({ checked: true });
    expect(await approval(NADIA, NOW)).toBeDefined();
    expect(await approvalPasskeys(db, NADIA.userId)).toHaveLength(1);
  });

  it("takes each challenge once for a synced passkey that keeps no counter, and wants its user handle", async () => {
    const { device } = await add(NADIA, createAuthenticator(ORIGIN, undefined, { counter: false }));
    const { options, cookie } = await signInOptions(ORIGIN, secret, NOW);
    const response = assertion(device.authenticate(options));
    const request = { cookie, response, origin: ORIGIN, secret, now: NOW };
    const { userHandle: _, ...anonymous } = response.response;
    expect(
      await signInPasskey(db, { ...request, response: { ...response, response: anonymous } }),
    ).toHaveProperty("error");
    expect(await signInPasskey(db, request)).toEqual({ userId: NADIA.userId });
    // The counter stays at 0, so only the taken challenge stops the same answer, even a minute later.
    expect(await signInPasskey(db, request)).toHaveProperty("error");
    expect(await signInPasskey(db, { ...request, now: NOW + 60_000 })).toHaveProperty("error");
  });

  it("requires the browser's fresh challenge and a passkey still enrolled with Brainiac", async () => {
    const { device } = await add(NADIA);
    const { options, cookie } = await signInOptions(ORIGIN, secret, NOW);
    const request = {
      cookie,
      response: assertion(device.authenticate(options)),
      origin: ORIGIN,
      secret,
      now: NOW,
    };
    const other = await signInOptions(ORIGIN, secret, NOW);
    expect(await signInPasskey(db, { ...request, cookie: other.cookie })).toHaveProperty("error");
    expect(await signInPasskey(db, { ...request, secret: "another-stage" })).toHaveProperty("error");
    expect(await signInPasskey(db, { ...request, origin: "https://elsewhere.example" })).toHaveProperty(
      "error",
    );
    expect(await signInPasskey(db, { ...request, now: NOW + 5 * 60_000 })).toHaveProperty("error");
    const clerkOnly = createAuthenticator(ORIGIN);
    expect(
      await signInPasskey(db, { ...request, response: assertion(clerkOnly.authenticate(options)) }),
    ).toEqual({ error: expect.stringContaining("Use an older passkey") });
    expect(await removePasskey(db, NADIA, device.id, NOW)).toBe("removed");
    expect(await signInPasskey(db, request)).toHaveProperty("error");
  });
});

describe("the pages that run the ceremonies", () => {
  it("serve scripts that parse, in every mode: a typo there would fail every approval in the browser", async () => {
    const modes = [
      { dev: false, clerk: { key: "pk_test_x", frontendApi: "https://x.example" } },
      { dev: true },
    ];
    for (const mode of modes) {
      const script = await authScript(mode).text();
      // oxlint-disable-next-line typescript/no-implied-eval -- compiling the page's script is the check.
      expect(() => new Function(script)).not.toThrow();
    }
    const html = await accountPage("nadia@example.com", [{ credentialId: "abc", addedAt: NOW }]).text();
    // The page's own inline scripts, which it writes as plain `<script>` tags.
    const scripts = html
      .split("<script>")
      .slice(1)
      .map((part) => part.split("</script>")[0] ?? "");
    expect(scripts.length).toBeGreaterThan(0);
    // oxlint-disable-next-line typescript/no-implied-eval -- compiling the page's scripts is the check.
    for (const script of scripts) expect(() => new Function(script)).not.toThrow();
  });
});
