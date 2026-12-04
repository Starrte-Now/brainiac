// Brainiac's own approval passkeys, against real Postgres (PGlite) with every migration deploys apply, and a software
// passkey whose answers SimpleWebAuthn checks exactly as it would a browser's.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  addOptions,
  addPasskey,
  approvalPasskeys,
  assertionOf,
  checkedAt,
  checkOptions,
  checkPasskey,
  ID_LENGTH,
  sessionChecked,
  registrationOf,
  removePasskey,
  type Asker,
} from "./approval-passkeys.ts";
import { accountPage, authScript } from "./pages.ts";
import { approvesAt } from "./passkeys.ts";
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
/** When the accounts were made: long ago, unless a test signs up. */
let born = NOW - 30 * 24 * HOUR;
/** The end of each wait a notice was sent for. */
let notices: number[] = [];
beforeEach(() => {
  born = NOW - 30 * 24 * HOUR;
  notices = [];
});

/** The wait on `asker`'s passkeys as the route runs it right after one is added (index.ts `passkeysApproveAt`). */
const wait = async (asker: Asker, now: number) =>
  approvesAt(
    db,
    asker.userId,
    { createdAt: born, passkeys: (await approvalPasskeys(db, asker.userId)).map((p) => p.credentialId) },
    now,
    async (until) => void notices.push(until),
  );

/** `asker` adds a passkey made on `device`, as the route does: the ceremony, then its wait. */
async function add(asker: Asker, device = createAuthenticator(ORIGIN), now = NOW) {
  const options = await addOptions(db, asker, "nadia@example.com", ORIGIN, now);
  const added = await addPasskey(db, asker, registration(device.register(options)), ORIGIN, now);
  if ("added" in added) await wait(asker, now);
  return { device, added };
}

/** `asker` signs with `device`, `later` after being handed the challenge. */
async function sign(asker: Asker, device: ReturnType<typeof createAuthenticator>, now = NOW, later = 0) {
  const options = await checkOptions(db, asker, ORIGIN, now);
  if (!options) throw new Error("no passkey to sign with");
  return checkPasskey(db, asker, assertion(device.authenticate(options)), ORIGIN, now + later);
}

/** What the site's routes allow `asker` at `now` (index.ts `siteSession`). */
const allowed = (asker: Asker, now: number) => sessionChecked(db, asker, (at) => wait(asker, at), now);

/** A passkey of Nadia's that has long since waited, from a phone. */
async function maturePhone() {
  const phone = createAuthenticator(ORIGIN);
  await add({ ...NADIA, sessionId: "sess_phone" }, phone, NOW - 10 * 24 * HOUR);
  // Its notice went out ten days ago.
  notices = [];
  return phone;
}

describe("an approval passkey", () => {
  it("lets the session that signed with it approve, which Clerk's own passkey check never could", async () => {
    // Signing up: her first passkey approves at once, and making it counted as signing with it.
    born = NOW - 10 * 60_000;
    expect(await checkOptions(db, NADIA, ORIGIN, NOW)).toBeUndefined();
    const { device, added } = await add(NADIA);
    expect(added).toEqual({ added: true });
    expect(await checkedAt(db, NADIA, NOW)).toBe(NOW);
    expect((await allowed(NADIA, NOW + 30_000)).proof).toMatchObject({ credentialId: NADIA.sessionId });
    expect(notices).toEqual([]);

    const later = NOW + HOUR;
    expect((await allowed(NADIA, later)).proof).toBeUndefined();
    expect(await sign(NADIA, device, later)).toEqual({ checked: true });
    expect((await allowed(NADIA, later + 30_000)).proof).toBeDefined();
    // Only her session: another of hers that never signed is let in to nothing.
    expect(await checkedAt(db, { ...NADIA, sessionId: "sess_other" }, later)).toBeUndefined();
  });

  it("counts adding one as a check only once it has waited, with its notice sent when it's added", async () => {
    const phone = await maturePhone();
    // Signed in by email alone: she adds a passkey, which waits 72 hours and tells her address.
    const { device } = await add(NADIA);
    expect(notices).toEqual([NOW + 72 * HOUR]);
    expect(await checkedAt(db, NADIA, NOW)).toBeUndefined();
    // Said as a wait with its end, not as if she never answered.
    expect(await allowed(NADIA, NOW)).toEqual({ passkey: false, waitsUntil: NOW + 72 * HOUR });
    // The phone's passkey still can't approve: the new one holds the whole account.
    expect(await sign(NADIA, phone)).toEqual({ checked: true });
    expect(await allowed(NADIA, NOW)).toMatchObject({ passkey: false, waitsUntil: NOW + 72 * HOUR });
    // Once it has waited, it signs like any other.
    const after = NOW + 72 * HOUR;
    expect(await sign(NADIA, device, after)).toEqual({ checked: true });
    expect((await allowed(NADIA, after)).proof).toBeDefined();
  });

  it("never approves for a session that added a passkey and took it out again", async () => {
    await maturePhone();
    const { device } = await add(NADIA);
    expect(await removePasskey(db, NADIA, device.id, NOW)).toBe("removed");
    // Only the phone's long-waited passkey is left, but this session never signed with it.
    expect(await wait(NADIA, NOW)).toBeLessThan(NOW);
    expect(await checkedAt(db, NADIA, NOW)).toBeUndefined();
    expect((await allowed(NADIA, NOW)).proof).toBeUndefined();
  });

  it("refuses a passkey that copies another's credential id, and counts no check for it", async () => {
    const phone = await maturePhone();
    // Anyone with her email can read the id off the account page; a device can claim any id it likes.
    const copy = createAuthenticator(ORIGIN, phone.id);
    expect((await add(NADIA, copy)).added).toEqual({ error: "That passkey is already added." });
    expect((await add(OMAR, createAuthenticator(ORIGIN, phone.id))).added).toHaveProperty("error");
    expect(await checkedAt(db, NADIA, NOW)).toBeUndefined();
    expect((await allowed(NADIA, NOW)).proof).toBeUndefined();
    expect(await approvalPasskeys(db, OMAR.userId)).toEqual([]);
  });

  it("never approves with a waiting passkey removed while the request reads the account's wait", async () => {
    await maturePhone();
    const { device } = await add(NADIA);
    // Its check is read, then it goes, then the account's wait is read with only the phone's long-waited one left.
    const checked = await sessionChecked(
      db,
      NADIA,
      async () => {
        expect(await removePasskey(db, NADIA, device.id, NOW)).toBe("removed");
        return wait(NADIA, NOW);
      },
      NOW,
    );
    expect(checked.proof).toBeUndefined();
    expect(checked.passkey).toBe(false);
  });

  it("never approves with a passkey revoked while the request writes the account's wait", async () => {
    const phone = await maturePhone();
    const key = createAuthenticator(ORIGIN);
    await add({ ...NADIA, sessionId: "sess_key" }, key, NOW - 9 * 24 * HOUR);
    // She signs with the key; someone's waiting passkey holds the account.
    expect(await sign(NADIA, key)).toEqual({ checked: true });
    const { device: intruder } = await add({ ...NADIA, sessionId: "sess_intruder" });
    // Mid-request she revokes the key she signed with, then the intruder's: only the phone is left, long waited.
    const checked = await sessionChecked(
      db,
      NADIA,
      async () => {
        expect(await removePasskey(db, NADIA, key.id, NOW)).toBe("removed");
        expect(await removePasskey(db, NADIA, intruder.id, NOW)).toBe("removed");
        return wait(NADIA, NOW);
      },
      NOW,
    );
    expect(checked).toEqual({ passkey: false });
    // Signing with the phone approves.
    expect(await sign(NADIA, phone)).toEqual({ checked: true });
    expect((await allowed(NADIA, NOW)).proof).toBeDefined();
  });

  it("writes a wait that failed to be written when the passkey was added, the next time she approves", async () => {
    born = NOW - 10 * 60_000;
    const device = createAuthenticator(ORIGIN);
    const options = await addOptions(db, NADIA, "nadia@example.com", ORIGIN, NOW);
    // The wait step after the add never ran (Clerk or Neon failed just then).
    expect(await addPasskey(db, NADIA, registration(device.register(options)), ORIGIN, NOW)).toEqual({
      added: true,
    });
    expect((await allowed(NADIA, NOW + 30_000)).proof).toBeDefined();
  });

  it("starts a wait of its own, never one left under the id it copies", async () => {
    // A Clerk passkey's wait from before approval passkeys, long over, under an id anyone can read and copy.
    const legacy = createAuthenticator(ORIGIN);
    await db.query(`insert into "passkey_waits" ("userId", "passkeyId", "approvesAt") values ($1, $2, $3)`, [
      NADIA.userId,
      legacy.id,
      new Date(NOW - 30 * 24 * HOUR),
    ]);
    const copy = createAuthenticator(ORIGIN, legacy.id);
    expect((await add(NADIA, copy)).added).toEqual({ added: true });
    expect(await allowed(NADIA, NOW)).toEqual({ passkey: false, waitsUntil: NOW + 72 * HOUR });
    expect(notices).toEqual([NOW + 72 * HOUR]);
  });

  it("never removes a passkey on a check by one removed while the request ran", async () => {
    const phone = await maturePhone();
    const key = createAuthenticator(ORIGIN);
    await add({ ...NADIA, sessionId: "sess_key" }, key, NOW - 9 * 24 * HOUR);
    expect(await sign(NADIA, key)).toEqual({ checked: true });
    // She takes out the key just as a request on its check goes to remove the phone.
    const racing: typeof db = Object.create(db);
    racing.query = async (text: string, values?: unknown[]) => {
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

  it("removes one still waiting on the session's word, and one that can approve only after a check just now", async () => {
    const phone = await maturePhone();
    const { device: intruder } = await add(NADIA);
    expect(await removePasskey(db, NADIA, phone.id, NOW)).toBe("needsPasskey");
    expect(await removePasskey(db, NADIA, intruder.id, NOW)).toBe("removed");
    expect(await removePasskey(db, NADIA, intruder.id, NOW)).toBe("missing");
    expect(await removePasskey(db, OMAR, phone.id, NOW)).toBe("missing");
    // Signing with it just now is what lets it go; two minutes on, it takes another check.
    expect(await sign(NADIA, phone)).toEqual({ checked: true });
    expect(await removePasskey(db, NADIA, phone.id, NOW + 2 * 60_000)).toBe("needsPasskey");
    expect(await removePasskey(db, NADIA, phone.id, NOW)).toBe("removed");
    expect(await approvalPasskeys(db, NADIA.userId)).toEqual([]);
    expect(await checkOptions(db, NADIA, ORIGIN, NOW)).toBeUndefined();
    const { rows } = await db.query(`select * from "passkey_waits" where "userId" = $1`, [NADIA.userId]);
    expect(rows).toEqual([]);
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
    expect(await checkedAt(db, NADIA, NOW)).toBeUndefined();
  });

  it("never lets one person's passkey, or one never added, or one on another site, check for someone", async () => {
    const { device: omars } = await add(OMAR);
    const nadias = await maturePhone();
    const options = await checkOptions(db, NADIA, ORIGIN, NOW);
    if (!options) throw new Error("no options");
    // Only her own passkeys are offered to the device.
    expect(options.allowCredentials?.map((credential) => credential.id)).toEqual([nadias.id]);
    expect(await checkPasskey(db, NADIA, assertion(omars.authenticate(options)), ORIGIN, NOW)).toEqual({
      error: "That passkey isn't one of your passkeys for approvals.",
    });
    expect(await sign(NADIA, createAuthenticator(ORIGIN))).toHaveProperty("error");
    // A page on another site that got her to sign: its origin is in what the device signed.
    const phishing = createAuthenticator("https://brainiac.evil");
    expect((await add(NADIA, phishing)).added).toHaveProperty("error");
    expect(await sign(NADIA, nadias)).toEqual({ checked: true });
  });

  it("is kept apart from the person's sign-in passkey on their device", async () => {
    const options = await addOptions(db, NADIA, "nadia@example.com", ORIGIN, NOW);
    // The same user handle as Clerk's would replace her sign-in passkey for this site.
    expect(Buffer.from(options.user.id, "base64url").toString()).not.toContain(NADIA.userId);
    expect(options.user.displayName).toBe("nadia@example.com (approvals)");
    expect(options.authenticatorSelection?.userVerification).toBe("required");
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
      expect(() => new Function(script)).not.toThrow();
    }
    const html = await accountPage("nadia@example.com", {
      list: [{ credentialId: "abc", addedAt: NOW }],
      approveAt: NOW,
    }).text();
    // The page's own inline scripts, which it writes as plain `<script>` tags.
    const scripts = html
      .split("<script>")
      .slice(1)
      .map((part) => part.split("</script>")[0] ?? "");
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) expect(() => new Function(script)).not.toThrow();
  });
});
