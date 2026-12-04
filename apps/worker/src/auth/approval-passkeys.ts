// Brainiac's own passkeys for approvals (contract §4). Clerk's passkeys sign people in, but Clerk counts a passkey
// as a first factor, like an email code, so nothing in its session token says a passkey was checked. So the person
// keeps passkeys of Brainiac's own for approving, and the Worker checks each WebAuthn signature itself: a session that
// signed one of them just now may approve (identity.ts `checkedOf`), whatever Clerk says. Their wait is passkeys.ts's.
import { createHash } from "node:crypto";

import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

import type { Db } from "../registry.ts";
import { APPROVE_MS, proofOf, vouched, type Checked } from "./identity.ts";

/** How long a challenge this hands out may be answered. */
const CHALLENGE_MS = 5 * 60_000;
/** How long a session's row outlives its last ceremony: past both windows a check can count for. */
const KEEP_MS = 24 * 60 * 60_000;
/** The longest credential id kept or named: WebAuthn allows 1,023 bytes, which is 1,364 base64url characters. */
export const ID_LENGTH = 1_364;

/** One of the person's approval passkeys, as the account page lists it. */
export interface ApprovalPasskey {
  readonly credentialId: string;
  readonly addedAt: number;
}

/** The signed-in session a ceremony belongs to. */
export interface Asker {
  readonly userId: string;
  readonly sessionId: string;
}

interface Row {
  credentialId: string;
  publicKey: string;
  counter: string | number;
  transports: string;
  createdAt: Date;
}

// The browser's answers, as `PublicKeyCredential.toJSON()` makes them, rebuilt from the request body with only what
// SimpleWebAuthn reads; it checks every byte. Plain checks, not a schema library's: this loads during a request, and
// workerd refuses the code one compiles then.
const text = (value: unknown) => (typeof value === "string" && value.length <= 16_384 ? value : undefined);
const member = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Object.entries(value).find(([k]) => k === key)?.[1]
    : undefined;
const TRANSPORTS = ["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"] as const;

function credentialOf(body: unknown) {
  const id = text(member(body, "id"));
  const rawId = text(member(body, "rawId"));
  const response = member(body, "response");
  const clientDataJSON = text(member(response, "clientDataJSON"));
  if (!id || !rawId || !clientDataJSON || member(body, "type") !== "public-key") return undefined;
  return { id, rawId, type: "public-key" as const, clientExtensionResults: {}, response, clientDataJSON };
}

export function registrationOf(body: unknown): RegistrationResponseJSON | undefined {
  const credential = credentialOf(body);
  const attestationObject = text(member(credential?.response, "attestationObject"));
  if (!credential || !attestationObject) return undefined;
  const listed = member(credential.response, "transports");
  const transports = (Array.isArray(listed) ? listed : []).flatMap((named: unknown) =>
    TRANSPORTS.filter((transport) => transport === named),
  );
  const { clientDataJSON, response: _, ...rest } = credential;
  return { ...rest, response: { clientDataJSON, attestationObject, transports } };
}

export function assertionOf(body: unknown): AuthenticationResponseJSON | undefined {
  const credential = credentialOf(body);
  const authenticatorData = text(member(credential?.response, "authenticatorData"));
  const signature = text(member(credential?.response, "signature"));
  const userHandle = text(member(credential?.response, "userHandle"));
  if (!credential || !authenticatorData || !signature) return undefined;
  const { clientDataJSON, response: _, ...rest } = credential;
  return {
    ...rest,
    response: { clientDataJSON, authenticatorData, signature, ...(userHandle && { userHandle }) },
  };
}

const rows = (db: Db, userId: string) =>
  db
    .query<Row>(
      `select "credentialId", "publicKey", "counter", "transports", "createdAt" from "approval_passkeys" where "userId" = $1 order by "createdAt"`,
      [userId],
    )
    .then((result) => result.rows);

const transportsOf = (row: Row) => (row.transports ? row.transports.split(",") : []);

/** The person's approval passkeys, oldest first. */
export const approvalPasskeys = async (db: Db, userId: string): Promise<ApprovalPasskey[]> =>
  (await rows(db, userId)).map((row) => ({
    credentialId: row.credentialId,
    addedAt: new Date(row.createdAt).getTime(),
  }));

/** Hands this session a challenge for its next ceremony; the last one it was given no longer counts. */
async function remember(db: Db, asker: Asker, challenge: string, now: number) {
  // Rows of sessions long done go as new ones come, so the table stays the size of the sessions in use.
  await db.query(
    `delete from "passkey_checks" where greatest("checkedAt", "challengeAt") < $1 and "sessionId" <> $2`,
    [new Date(now - KEEP_MS), asker.sessionId],
  );
  await db.query(
    `insert into "passkey_checks" ("sessionId", "userId", "challenge", "challengeAt") values ($1, $2, $3, $4)
     on conflict ("sessionId") do update set "challenge" = excluded."challenge", "challengeAt" = excluded."challengeAt"
     where "passkey_checks"."userId" = excluded."userId"`,
    [asker.sessionId, asker.userId, challenge, new Date(now)],
  );
}

/**
 * The challenge the device signed, from its client data; SimpleWebAuthn checks it again with everything else. None
 * for a ceremony run in a frame on another site, which SimpleWebAuthn lets through when the browser doesn't say
 * which site that was.
 */
function answered(clientDataJSON: string): string | undefined {
  try {
    const data: unknown = JSON.parse(Buffer.from(clientDataJSON, "base64url").toString());
    if (member(data, "crossOrigin") === true) return undefined;
    return text(member(data, "challenge"));
  } catch {
    return undefined;
  }
}

/**
 * Takes the session's challenge if `clientDataJSON` answers it, once: a second answer finds none, and an old answer
 * from another tab leaves the newer challenge alone. `undefined` once it's too old.
 */
async function take(db: Db, asker: Asker, clientDataJSON: string, now: number): Promise<string | undefined> {
  const challenge = answered(clientDataJSON);
  if (!challenge) return undefined;
  const { rows: taken } = await db.query<{ challengeAt: Date }>(
    // Locked as it's read, so of two answers at once only one finds the challenge.
    `with given as (
       select "challengeAt" from "passkey_checks"
       where "sessionId" = $1 and "userId" = $2 and "challenge" = $3 for update
     )
     update "passkey_checks" set "challenge" = null from given where "sessionId" = $1
     returning given."challengeAt"`,
    [asker.sessionId, asker.userId, challenge],
  );
  const [row] = taken;
  return row && now - new Date(row.challengeAt).getTime() < CHALLENGE_MS ? challenge : undefined;
}

/**
 * When this session last signed with one of the person's approval passkeys, and when that passkey's own wait ends
 * (ms since epoch; `Infinity` before it has one), counted only while the passkey is still theirs: a check by one since
 * removed proves nothing. Read in one statement with both, so removing a passkey can't land between them.
 */
async function lastCheck(
  db: Db,
  asker: Asker,
): Promise<{ readonly at: number; readonly approvesAt: number } | undefined> {
  const { rows: found } = await db.query<{ checkedAt: Date; approvesAt: Date | null }>(
    `select c."checkedAt", w."approvesAt" from "passkey_checks" c
     join "approval_passkeys" p on p."credentialId" = c."checkedWith" and p."userId" = c."userId"
     left join "passkey_waits" w on w."passkeyId" = c."checkedWith" and w."userId" = c."userId"
     where c."sessionId" = $1 and c."userId" = $2 and c."checkedAt" is not null`,
    [asker.sessionId, asker.userId],
  );
  const [row] = found;
  if (!row) return undefined;
  return {
    at: new Date(row.checkedAt).getTime(),
    approvesAt: row.approvesAt ? new Date(row.approvesAt).getTime() : Number.POSITIVE_INFINITY,
  };
}

/** When this session last signed with an approval passkey that has waited: a check by one just added proves nothing. */
export async function checkedAt(db: Db, asker: Asker, now: number): Promise<number | undefined> {
  const check = await lastCheck(db, asker);
  return check && check.approvesAt <= now ? check.at : undefined;
}

/**
 * What `asker`'s approval passkey check allows (identity.ts `Checked`). `approvesAt` is the account's wait
 * (passkeys.ts), run first for what it writes: the dates of passkeys not yet seen, and their notices. Then one
 * statement reads the check, the passkey it was made with, and every wait the account has, so no removal can land
 * between them: the passkey must still be the person's and every one of theirs must have waited, at the same moment.
 */
export async function sessionChecked(
  db: Db,
  asker: Asker,
  approvesAt: (now: number) => Promise<number | undefined>,
  now: number,
): Promise<Checked> {
  const first = await lastCheck(db, asker);
  // A session that checked nothing lately is allowed nothing, without the call to Clerk the wait costs.
  if (!first || !vouched({ ...asker, passkeyAt: first.at }, now)) return { passkey: false };
  // At the same `now` as the read below: a date written for the sign-up hour is `now`, which must count as over.
  await approvesAt(now);
  const { rows: found } = await db.query<{
    checkedAt: Date;
    waited: boolean;
    undated: boolean;
    latest: Date | null;
  }>(
    `select c."checkedAt",
       bool_and(w."approvesAt" is not null and w."approvesAt" <= $3) as "waited",
       bool_or(w."approvesAt" is null) as "undated",
       max(w."approvesAt") as "latest"
     from "passkey_checks" c
     join "approval_passkeys" used on used."credentialId" = c."checkedWith" and used."userId" = c."userId"
     join "approval_passkeys" p on p."userId" = c."userId"
     left join "passkey_waits" w on w."passkeyId" = p."credentialId" and w."userId" = p."userId"
     where c."sessionId" = $1 and c."userId" = $2 and c."checkedAt" is not null
     group by c."checkedAt", c."checkedWith"`,
    [asker.sessionId, asker.userId, new Date(now)],
  );
  const [row] = found;
  if (!row) return { passkey: false };
  const who = { ...asker, passkeyAt: new Date(row.checkedAt).getTime() };
  if (!vouched(who, now)) return { passkey: false };
  if (!row.waited)
    // A passkey with no date yet is one whose notice couldn't be sent.
    return {
      passkey: false,
      waitsUntil: row.undated || !row.latest ? Number.POSITIVE_INFINITY : new Date(row.latest).getTime(),
    };
  const proof = proofOf(who, now);
  return { passkey: true, ...(proof && { proof }) };
}

const checked = (db: Db, asker: Asker, credentialId: string, now: number) =>
  db.query(
    `update "passkey_checks" set "checkedAt" = $3, "checkedWith" = $4 where "sessionId" = $1 and "userId" = $2`,
    [asker.sessionId, asker.userId, new Date(now), credentialId],
  );

/**
 * Its own user handle, never Clerk's: a passkey made for the same site and user handle would replace the person's
 * sign-in passkey on their device.
 */
const userHandle = (userId: string) =>
  new Uint8Array(createHash("sha256").update(`brainiac approvals ${userId}`).digest());

/** What the browser needs to make a new approval passkey on this device. */
export async function addOptions(
  db: Db,
  asker: Asker,
  email: string | undefined,
  origin: string,
  now: number,
) {
  const { generateRegistrationOptions } = await import("@simplewebauthn/server");
  const options = await generateRegistrationOptions({
    rpName: "Brainiac",
    rpID: new URL(origin).hostname,
    userID: userHandle(asker.userId),
    userName: email ?? "Brainiac",
    // Shown in the device's passkey list beside the sign-in passkey, so the two can be told apart.
    userDisplayName: `${email ?? "Your record"} (approvals)`,
    attestationType: "none",
    excludeCredentials: (await rows(db, asker.userId)).map((row) => ({
      id: row.credentialId,
      transports: transportsOf(row),
    })),
    // Not discoverable where the device lets it choose: signing names it (`allowCredentials`), and one offered at
    // Clerk's passkey sign-in would only fail there.
    authenticatorSelection: { residentKey: "discouraged", userVerification: "required" },
  });
  await remember(db, asker, options.challenge, now);
  return options;
}

/**
 * Keeps the passkey the browser made, once its answer checks out. Making it took the person's fingerprint, face or
 * PIN, so the session counts as having just checked it, once its wait is over (`checkedAt`): at once while signing
 * up. A credential id that's already kept, anyone's, is refused: a device picks its own ids, and one copying a
 * passkey's id proves nothing about that passkey. Nor does it take over a wait left under that id (a Clerk passkey's,
 * from before these, or one that outlived its passkey): that goes in the same statement, so its own starts afresh.
 */
export async function addPasskey(
  db: Db,
  asker: Asker,
  response: RegistrationResponseJSON,
  origin: string,
  now: number,
): Promise<{ readonly added: true } | { readonly error: string }> {
  const challenge = await take(db, asker, response.response.clientDataJSON, now);
  if (!challenge) return { error: "That took too long. Try again." };
  const { verifyRegistrationResponse } = await import("@simplewebauthn/server");
  const verified = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: new URL(origin).hostname,
    requireUserVerification: true,
  }).catch(() => undefined);
  if (!verified?.verified) return { error: "Your device's answer didn't check out. Try again." };
  const { credential } = verified.registrationInfo;
  if (credential.id.length > ID_LENGTH) return { error: "Your device's answer didn't check out. Try again." };
  const { rows: kept } = await db.query(
    `with kept as (
       insert into "approval_passkeys" ("credentialId", "userId", "publicKey", "counter", "transports", "createdAt")
       values ($1, $2, $3, $4, $5, $6) on conflict do nothing returning "credentialId"
     ), cleared as (
       delete from "passkey_waits" where "passkeyId" in (select "credentialId" from kept)
     )
     select "credentialId" from kept`,
    [
      credential.id,
      asker.userId,
      Buffer.from(credential.publicKey).toString("base64url"),
      credential.counter,
      (credential.transports ?? []).join(","),
      new Date(now),
    ],
  );
  if (kept.length === 0) return { error: "That passkey is already added." };
  await checked(db, asker, credential.id, now);
  return { added: true };
}

/** What the browser needs to sign with one of the person's approval passkeys; `undefined` while they have none. */
export async function checkOptions(db: Db, asker: Asker, origin: string, now: number) {
  const passkeys = await rows(db, asker.userId);
  if (passkeys.length === 0) return undefined;
  const { generateAuthenticationOptions } = await import("@simplewebauthn/server");
  const options = await generateAuthenticationOptions({
    rpID: new URL(origin).hostname,
    // Only these: the device's sign-in passkey for the same site is never offered.
    allowCredentials: passkeys.map((row) => ({ id: row.credentialId, transports: transportsOf(row) })),
    userVerification: "required",
  });
  await remember(db, asker, options.challenge, now);
  return options;
}

/** Checks the browser's signature with one of the person's approval passkeys, and notes that this session did. */
export async function checkPasskey(
  db: Db,
  asker: Asker,
  response: AuthenticationResponseJSON,
  origin: string,
  now: number,
): Promise<{ readonly checked: true } | { readonly error: string }> {
  const passkey = (await rows(db, asker.userId)).find((row) => row.credentialId === response.id);
  // Taken whatever happens next, so a wrong answer can't be retried against the same challenge.
  const challenge = await take(db, asker, response.response.clientDataJSON, now);
  if (!passkey) return { error: "That passkey isn't one of your passkeys for approvals." };
  if (!challenge) return { error: "That took too long. Try again." };
  const { verifyAuthenticationResponse } = await import("@simplewebauthn/server");
  const verified = await verifyAuthenticationResponse({
    response,
    expectedChallenge: challenge,
    expectedOrigin: origin,
    expectedRPID: new URL(origin).hostname,
    credential: {
      id: passkey.credentialId,
      publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
      counter: Number(passkey.counter),
      transports: transportsOf(passkey),
    },
    requireUserVerification: true,
  }).catch(() => undefined);
  if (!verified?.verified) return { error: "Your passkey's answer didn't check out. Try again." };
  // Only forward, or 0 to 0 for a device that keeps no counter: of two answers at once, one that lost the race to a
  // higher counter doesn't count, and never moves it back.
  const next = verified.authenticationInfo.newCounter;
  const { rows: moved } = await db.query(
    `update "approval_passkeys" set "counter" = $3 where "credentialId" = $1 and "userId" = $2
     and ("counter" < $3 or ("counter" = 0 and $3 = 0)) returning "credentialId"`,
    [passkey.credentialId, asker.userId, next],
  );
  if (moved.length === 0) return { error: "Your passkey's answer didn't check out. Try again." };
  await checked(db, asker, passkey.credentialId, now);
  return { checked: true };
}

/**
 * Removes one of the person's approval passkeys, and its wait with it. One still waiting goes on the asking session's
 * word, so whoever added it, the person can take it out; one that can approve needs the session to have signed just
 * now (as an approval would, identity.ts `proofOf`) with a passkey that has waited and is still theirs, or anyone with
 * the email address could leave the person unable to approve for three days.
 */
export async function removePasskey(
  db: Db,
  asker: Asker,
  credentialId: string,
  now: number,
): Promise<"removed" | "needsPasskey" | "missing"> {
  // One statement: the check it goes on, the passkey and its wait. A wait left behind could be taken up by a passkey
  // copying the id, and the passkey that made the check may be removed by another request meanwhile.
  const { rows: removed } = await db.query(
    `with gone as (
       delete from "approval_passkeys" p where p."userId" = $1 and p."credentialId" = $2 and (
         not exists (
           select 1 from "passkey_waits" w where w."userId" = $1 and w."passkeyId" = $2 and w."approvesAt" <= $3
         ) or exists (
           select 1 from "passkey_checks" c
           join "approval_passkeys" used on used."credentialId" = c."checkedWith" and used."userId" = c."userId"
           join "passkey_waits" w on w."passkeyId" = c."checkedWith" and w."userId" = c."userId"
           where c."sessionId" = $4 and c."userId" = $1 and c."checkedAt" > $5 and w."approvesAt" <= $3
         )
       ) returning p."credentialId"
     ), cleared as (
       delete from "passkey_waits" where "passkeyId" in (select "credentialId" from gone)
     )
     select "credentialId" from gone`,
    [asker.userId, credentialId, new Date(now), asker.sessionId, new Date(now - APPROVE_MS)],
  );
  if (removed.length > 0) return "removed";
  const { rows: still } = await db.query(
    `select 1 from "approval_passkeys" where "userId" = $1 and "credentialId" = $2`,
    [asker.userId, credentialId],
  );
  return still.length > 0 ? "needsPasskey" : "missing";
}
