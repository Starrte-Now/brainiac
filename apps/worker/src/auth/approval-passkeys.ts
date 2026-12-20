import { Buffer } from "../bytes.ts";
// Kipi's own passkeys, which sign people in and approve changes (contract §4). Clerk can't say which passkey
// answered which challenge: its session token records only a factor's age, and no Backend API hands over a Clerk
// passkey's public key. So the Worker keeps the keys and checks each WebAuthn signature itself, whatever Clerk says.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { Signature } from "@kipi/base";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

import type { Db } from "../registry.ts";
import { APPROVE_MS, checkedOf, isDevUser } from "./identity.ts";
import type { Checked } from "./identity.ts";

const CHALLENGE_MS = 5 * 60_000;
export const SIGN_IN_COOKIE = "__Host-kipi-passkey";
export const SIGN_IN_COOKIE_AGE = CHALLENGE_MS / 1_000;
const KEEP_MS = 24 * 60 * 60_000;
/** The longest credential id kept or named: WebAuthn allows 1,023 bytes, which is 1,364 base64url characters. */
export const ID_LENGTH = 1_364;
const DEV_CHECK = "dev";
const OPEN_CHECKS = 20;
type Ceremony = "add" | "check";

export interface Bound {
  readonly baseId: string;
  readonly action: string;
}

export interface ApprovalPasskey {
  readonly credentialId: string;
  readonly addedAt: number;
}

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
function fields(value: unknown) {
  if (!value || typeof value !== "object") return new Map<string, unknown>();
  return new Map<string, unknown>(Object.entries(value));
}
const TRANSPORTS = ["ble", "cable", "hybrid", "internal", "nfc", "smart-card", "usb"] as const;

function credentialOf(body: unknown) {
  const input = fields(body);
  const id = text(input.get("id"));
  const rawId = text(input.get("rawId"));
  const response = fields(input.get("response"));
  const clientDataJSON = text(response.get("clientDataJSON"));
  if (!id || !rawId || !clientDataJSON || input.get("type") !== "public-key") return undefined;
  return { id, rawId, type: "public-key" as const, clientExtensionResults: {}, response, clientDataJSON };
}

export function registrationOf(body: unknown): RegistrationResponseJSON | undefined {
  const credential = credentialOf(body);
  const attestationObject = text(credential?.response.get("attestationObject"));
  if (!credential || !attestationObject) return undefined;
  const listed: unknown = credential.response.get("transports");
  const transports = (Array.isArray(listed) ? listed : []).flatMap((named: unknown) =>
    TRANSPORTS.filter((transport) => transport === named),
  );
  const { clientDataJSON, response: _, ...rest } = credential;
  return { ...rest, response: { clientDataJSON, attestationObject, transports } };
}

export function assertionOf(body: unknown): AuthenticationResponseJSON | undefined {
  const credential = credentialOf(body);
  const authenticatorData = text(credential?.response.get("authenticatorData"));
  const signature = text(credential?.response.get("signature"));
  const userHandle = text(credential?.response.get("userHandle"));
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

export const approvalPasskeys = async (db: Db, userId: string): Promise<Array<ApprovalPasskey>> =>
  (await rows(db, userId)).map((row) => ({
    credentialId: row.credentialId,
    addedAt: new Date(row.createdAt).getTime(),
  }));

async function remember(db: Db, asker: Asker, challenge: string, now: number) {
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

async function bind(db: Db, asker: Asker, bound: Bound, challenge: string, now: number, ceremony: Ceremony) {
  await db.query(`delete from "passkey_approvals" where "challengeAt" < $1`, [
    new Date(now - CHALLENGE_MS - APPROVE_MS),
  ]);
  await db.query(
    `delete from "passkey_approvals" where "sessionId" = $1 and "answeredAt" is null and "challenge" not in (
       select "challenge" from "passkey_approvals" where "sessionId" = $1 and "answeredAt" is null
       order by "challengeAt" desc limit $2
     )`,
    [asker.sessionId, OPEN_CHECKS - 1],
  );
  await db.query(
    `insert into "passkey_approvals" ("challenge", "sessionId", "userId", "baseId", "action", "challengeAt", "ceremony")
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [challenge, asker.sessionId, asker.userId, bound.baseId, bound.action, new Date(now), ceremony],
  );
}

async function takeBound(db: Db, asker: Asker, clientDataJSON: string, now: number, ceremony: Ceremony) {
  const challenge = answered(clientDataJSON);
  if (!challenge) return undefined;
  const { rows: taken } = await db.query(
    `update "passkey_approvals" set "answeredAt" = $4
     where "challenge" = $1 and "sessionId" = $2 and "userId" = $3 and "answeredAt" is null and "challengeAt" > $5
       and "ceremony" = $6
     returning "challenge"`,
    [challenge, asker.sessionId, asker.userId, new Date(now), new Date(now - CHALLENGE_MS), ceremony],
  );
  return taken.length > 0 ? challenge : undefined;
}

export async function approvalOf(
  db: Db,
  asker: Asker,
  bound: Bound,
  now: number,
): Promise<Signature | undefined> {
  const { rows: taken } = await db.query<{ checkedAt: Date; checkedWith: string }>(
    `delete from "passkey_approvals" a
     where a."sessionId" = $1 and a."userId" = $2 and a."baseId" = $3 and a."action" = $4 and a."checkedAt" > $5
       and (($6 and a."checkedWith" = '${DEV_CHECK}') or exists (
         select 1 from "approval_passkeys" used
         where used."credentialId" = a."checkedWith" and used."userId" = a."userId"
       ))
     returning a."checkedAt", a."checkedWith"`,
    [
      asker.sessionId,
      asker.userId,
      bound.baseId,
      bound.action,
      new Date(now - APPROVE_MS),
      isDevUser(asker.userId),
    ],
  );
  const [row] = taken.toSorted((a, b) => new Date(b.checkedAt).getTime() - new Date(a.checkedAt).getTime());
  if (!row) return undefined;
  return {
    credentialId: asker.sessionId,
    counter: 0,
    assertion: JSON.stringify({
      user: asker.userId,
      session: asker.sessionId,
      record: bound.baseId,
      action: bound.action,
      passkey: row.checkedWith,
      checkedAt: new Date(row.checkedAt).getTime(),
    }),
  };
}

export async function standInApproval(db: Db, asker: Asker, bound: Bound, now: number): Promise<void> {
  if (!isDevUser(asker.userId)) throw new Error("Only a dev session's check is stood in for.");
  const challenge = `${DEV_CHECK}:${crypto.randomUUID()}`;
  await bind(db, asker, bound, challenge, now, "check");
  await db.query(
    `update "passkey_approvals" set "answeredAt" = $2, "checkedAt" = $2, "checkedWith" = $3 where "challenge" = $1`,
    [challenge, new Date(now), DEV_CHECK],
  );
}

/**
 * The challenge the device signed, from its client data; SimpleWebAuthn checks it again with everything else. None
 * for a ceremony run in a frame on another site, which SimpleWebAuthn lets through when the browser doesn't say
 * which site that was.
 */
function answered(clientDataJSON: string): string | undefined {
  try {
    const data = fields(JSON.parse(Buffer.from(clientDataJSON, "base64url").toString()));
    if (data.get("crossOrigin") === true) return undefined;
    return text(data.get("challenge"));
  } catch {
    return undefined;
  }
}

async function take(db: Db, asker: Asker, clientDataJSON: string, now: number): Promise<string | undefined> {
  const challenge = answered(clientDataJSON);
  if (!challenge) return undefined;
  const { rows: taken } = await db.query<{ challengeAt: Date }>(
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

export async function checkedAt(db: Db, asker: Asker): Promise<number | undefined> {
  const { rows: found } = await db.query<{ checkedAt: Date }>(
    `select c."checkedAt" from "passkey_checks" c
     join "approval_passkeys" p on p."credentialId" = c."checkedWith" and p."userId" = c."userId"
     where c."sessionId" = $1 and c."userId" = $2 and c."checkedAt" is not null`,
    [asker.sessionId, asker.userId],
  );
  const [row] = found;
  return row && new Date(row.checkedAt).getTime();
}

export async function sessionChecked(db: Db, asker: Asker, now: number): Promise<Checked> {
  const passkeyAt = await checkedAt(db, asker);
  return passkeyAt === undefined ? { passkey: false } : checkedOf({ ...asker, passkeyAt }, now);
}

const checked = (db: Db, asker: Asker, credentialId: string, now: number) =>
  db.query(
    `update "passkey_checks" set "checkedAt" = $3, "checkedWith" = $4 where "sessionId" = $1 and "userId" = $2`,
    [asker.sessionId, asker.userId, new Date(now), credentialId],
  );

/**
 * Its own user handle, never Clerk's: a passkey made for the same site and user handle would replace the person's
 * Clerk passkey on their device. Unchanged since these only approved, so the ones made then sign in too.
 */
const userHandle = (userId: string) =>
  new Uint8Array(createHash("sha256").update(`kipi approvals ${userId}`).digest());

export async function addOptions(
  db: Db,
  asker: Asker,
  email: string | undefined,
  origin: string,
  now: number,
  bound?: Bound,
) {
  const { generateRegistrationOptions } = await import("@simplewebauthn/server");
  const options = await generateRegistrationOptions({
    rpName: "Kipi",
    rpID: new URL(origin).hostname,
    userID: userHandle(asker.userId),
    userName: email ?? "Kipi",
    userDisplayName: `${email ?? "Your record"} (Kipi)`,
    attestationType: "none",
    excludeCredentials: (await rows(db, asker.userId)).map((row) => ({
      id: row.credentialId,
      transports: transportsOf(row),
    })),
    // Discoverable where the device can, so signing in can offer it before anyone says who they are. An old security
    // key that can't still approves; it just doesn't sign in.
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  if (bound) await bind(db, asker, bound, options.challenge, now, "add");
  else await remember(db, asker, options.challenge, now);
  return options;
}

export async function addPasskey(
  db: Db,
  asker: Asker,
  response: RegistrationResponseJSON,
  origin: string,
  now: number,
): Promise<{ readonly added: true } | { readonly error: string }> {
  const { clientDataJSON } = response.response;
  const bound = await takeBound(db, asker, clientDataJSON, now, "add");
  const challenge = bound ?? (await take(db, asker, clientDataJSON, now));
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
     ), approval as (
       update "passkey_approvals" set "checkedAt" = $6, "checkedWith" = kept."credentialId"
       from kept where "challenge" = $7
     ), session as (
       update "passkey_checks" set "checkedAt" = $6, "checkedWith" = kept."credentialId"
       from kept where $7 is null and "sessionId" = $8 and "userId" = $2
     )
     select "credentialId" from kept`,
    [
      credential.id,
      asker.userId,
      Buffer.from(credential.publicKey).toString("base64url"),
      credential.counter,
      (credential.transports ?? []).join(","),
      new Date(now),
      bound ?? null,
      asker.sessionId,
    ],
  );
  if (kept.length === 0) return { error: "That passkey is already added." };
  return { added: true };
}

export async function checkOptions(db: Db, asker: Asker, origin: string, now: number, bound?: Bound) {
  const passkeys = await rows(db, asker.userId);
  if (passkeys.length === 0) return undefined;
  const { generateAuthenticationOptions } = await import("@simplewebauthn/server");
  const options = await generateAuthenticationOptions({
    rpID: new URL(origin).hostname,
    allowCredentials: passkeys.map((row) => ({ id: row.credentialId, transports: transportsOf(row) })),
    userVerification: "required",
  });
  if (bound) await bind(db, asker, bound, options.challenge, now, "check");
  else await remember(db, asker, options.challenge, now);
  return options;
}

export async function checkPasskey(
  db: Db,
  asker: Asker,
  response: AuthenticationResponseJSON,
  origin: string,
  now: number,
): Promise<{ readonly checked: true } | { readonly error: string }> {
  const passkey = (await rows(db, asker.userId)).find((row) => row.credentialId === response.id);
  const { clientDataJSON } = response.response;
  const bound = await takeBound(db, asker, clientDataJSON, now, "check");
  const challenge = bound ?? (await take(db, asker, clientDataJSON, now));
  if (!passkey) return { error: "That passkey isn't one of your Kipi passkeys." };
  if (!challenge) return { error: "That took too long. Try again." };
  const next = await authenticationCounter(passkey, response, challenge, origin);
  if (next === undefined) return { error: "Your passkey's answer didn't check out. Try again." };
  // Only forward, or 0 to 0 for a device that keeps no counter: a concurrent answer never moves it back.
  const { rows: moved } = await db.query(
    `update "approval_passkeys" set "counter" = $3 where "credentialId" = $1 and "userId" = $2
     and ("counter" < $3 or ("counter" = 0 and $3 = 0)) returning "credentialId"`,
    [passkey.credentialId, asker.userId, next],
  );
  if (moved.length === 0) return { error: "Your passkey's answer didn't check out. Try again." };
  if (bound)
    await db.query(
      `update "passkey_approvals" set "checkedAt" = $2, "checkedWith" = $3 where "challenge" = $1`,
      [bound, new Date(now), passkey.credentialId],
    );
  else await checked(db, asker, passkey.credentialId, now);
  return { checked: true };
}

async function authenticationCounter(
  passkey: Row,
  response: AuthenticationResponseJSON,
  challenge: string,
  origin: string,
) {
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
  return verified?.verified ? verified.authenticationInfo.newCounter : undefined;
}

const sealSignInChallenge = (secret: string, origin: string, challenge: string, expiry: string) =>
  createHmac("sha256", secret).update(`passkey sign-in ${origin} ${challenge} ${expiry}`).digest();

export async function signInOptions(origin: string, secret: string, now: number) {
  const { generateAuthenticationOptions } = await import("@simplewebauthn/server");
  const options = await generateAuthenticationOptions({
    rpID: new URL(origin).hostname,
    userVerification: "required",
  });
  const expiry = String(now + CHALLENGE_MS);
  const mac = sealSignInChallenge(secret, origin, options.challenge, expiry).toString("base64url");
  return { options, cookie: `${options.challenge}.${expiry}.${mac}` };
}

export async function signInPasskey(
  db: Db,
  {
    cookie,
    response,
    origin,
    secret,
    now,
  }: {
    cookie: string | undefined;
    response: AuthenticationResponseJSON;
    origin: string;
    secret: string;
    now: number;
  },
): Promise<{ readonly userId: string } | { readonly error: string }> {
  const refused = { error: "Your passkey couldn't sign you in. Try again." };
  const sealed = /^([\w-]{43})\.(\d{13})\.([\w-]{43})$/.exec(cookie ?? "");
  if (!sealed) return refused;
  const [, challenge, expiry, mac] = sealed;
  if (!challenge || !expiry || !mac || Number(expiry) <= now) return refused;
  if (answered(response.response.clientDataJSON) !== challenge) return refused;
  if (!timingSafeEqual(sealSignInChallenge(secret, origin, challenge, expiry), Buffer.from(mac, "base64url")))
    return refused;

  const { rows: found } = await db.query<Row & { userId: string }>(
    `select "credentialId", "userId", "publicKey", "counter", "transports", "createdAt"
     from "approval_passkeys" where "credentialId" = $1`,
    [response.id],
  );
  const [passkey] = found;
  // Most likely a Clerk passkey for the same site, which the device offers too: only Clerk can check that one.
  if (!passkey)
    return {
      error: `That isn't one of your Kipi passkeys. If you made it before, press "Use an older passkey on this browser"; if you removed it, sign in with email below.`,
    };
  // Nobody was named before the ceremony, so the device must say whose passkey it is (WebAuthn §7.2 step 6).
  if (response.response.userHandle !== Buffer.from(userHandle(passkey.userId)).toString("base64url"))
    return refused;
  const counter = await authenticationCounter(passkey, response, challenge, origin);
  if (counter === undefined) return refused;

  const { rows: moved } = await db.query<{ userId: string }>(
    `with expired as (
       delete from "passkey_sign_ins" where "expiresAt" < $5
     ), used as (
       insert into "passkey_sign_ins" ("challenge", "expiresAt") values ($4, $6)
       on conflict do nothing returning "challenge"
     )
     update "approval_passkeys" set "counter" = $3 where "credentialId" = $1 and "userId" = $2
       and ("counter" < $3 or ("counter" = 0 and $3 = 0)) and exists (select 1 from used)
     returning "userId"`,
    [
      passkey.credentialId,
      passkey.userId,
      counter,
      challenge,
      new Date(now - CHALLENGE_MS),
      new Date(Number(expiry)),
    ],
  );
  const [user] = moved;
  return user ? { userId: user.userId } : refused;
}

export async function removePasskey(
  db: Db,
  asker: Asker,
  credentialId: string,
  now: number,
): Promise<"removed" | "needsPasskey" | "missing"> {
  const { rows: removed } = await db.query(
    `delete from "approval_passkeys" p where p."userId" = $1 and p."credentialId" = $2 and exists (
       select 1 from "passkey_checks" c
       join "approval_passkeys" used on used."credentialId" = c."checkedWith" and used."userId" = c."userId"
       where c."sessionId" = $3 and c."userId" = $1 and c."checkedAt" > $4
     ) returning p."credentialId"`,
    [asker.userId, credentialId, asker.sessionId, new Date(now - APPROVE_MS)],
  );
  if (removed.length > 0) return "removed";
  const { rows: still } = await db.query(
    `select 1 from "approval_passkeys" where "userId" = $1 and "credentialId" = $2`,
    [asker.userId, credentialId],
  );
  return still.length > 0 ? "needsPasskey" : "missing";
}

export const newPasskeyNotice = (to: string, accountURL: string) => ({
  to,
  subject: "A passkey was added to your Kipi account",
  text: [
    "A passkey was added to your Kipi account. It can sign in and approve changes to your record now.",
    "If you added it, there's nothing to do.",
    `If you didn't, someone else is in your account. Sign in, remove the passkey under "Passkeys", sign out your other sessions under "Manage sign-in", and change your email account's password: ${accountURL}`,
  ].join("\n\n"),
});
