// The wait on a new passkey (contract §4). Whoever takes over a person's email address can sign in and add a
// passkey; this keeps that passkey from approving for 72 hours and tells the address, so its owner can remove it
// first. Clerk holds the passkeys but not when each was added, so Brainiac writes each one down the first time it
// sees it (`passkey_waits`, infra/migrations/0008_passkey_waits.sql): on the account page, when one is added there,
// and whenever a session that just checked one asks to approve.
import type { Db } from "../registry.ts";

/**
 * A passkey first seen while its account is this new approves at once: that is signing up. An account that took
 * over a record from before sign-in moved to Clerk (registry.ts `claim`) is as old as that record, or whoever
 * controls an address could sign up to Clerk with it, inherit the record, and approve within the hour.
 */
export const SIGN_UP_MS = 60 * 60_000;
/** How long any other new passkey waits. */
export const WAIT_MS = 72 * 60 * 60_000;

/** A person's account as Clerk has it now. */
export interface Account {
  /** When the account was made (ms since epoch). */
  readonly createdAt: number;
  /** The ids of its passkeys. */
  readonly passkeys: readonly string[];
}

/**
 * When the person's passkeys may approve (ms since epoch): `undefined` with no passkey, a time in the past once
 * every one has waited, the latest wait's end while one hasn't, and `Infinity` while a new one's notice couldn't be
 * sent. Every passkey must have waited, not just one: a session's token says a passkey was checked, never which,
 * so a new one that might be an intruder's holds approvals for the whole account until it has waited or is removed.
 *
 * A passkey seen here for the first time gets its date now. `notify` tells the person's address about one that
 * waits, and runs before its date is written: if the notice fails nothing is written, so a passkey nobody was told
 * about never approves, and the next call tries again.
 */
export async function approvesAt(
  db: Db,
  userId: string,
  account: Account,
  now: number,
  notify: (approvesAt: number) => Promise<void>,
): Promise<number | undefined> {
  if (account.passkeys.length === 0) return undefined;
  const dates = async () => {
    const { rows } = await db.query<{ passkeyId: string; approvesAt: Date }>(
      `select "passkeyId", "approvesAt" from "passkey_waits" where "userId" = $1`,
      [userId],
    );
    return new Map(rows.map((row) => [row.passkeyId, new Date(row.approvesAt).getTime()]));
  };
  let known = await dates();
  const unseen = account.passkeys.filter((id) => !known.has(id));
  if (unseen.length > 0) {
    const record = await db.query<{ createdAt: Date }>(
      `select "createdAt" from "bases" where "ownerId" = $1`,
      [userId],
    );
    const since = Math.min(account.createdAt, ...record.rows.map((row) => new Date(row.createdAt).getTime()));
    const signingUp = now - since <= SIGN_UP_MS;
    const at = signingUp ? now : now + WAIT_MS;
    try {
      if (!signingUp) await notify(at);
    } catch (error) {
      console.error("new passkey notice failed", { user: userId, error: String(error) });
      return Number.POSITIVE_INFINITY;
    }
    // Two first sights at once both write: the first one's date stands, and both read it back.
    for (const id of unseen) {
      await db.query(
        `insert into "passkey_waits" ("userId", "passkeyId", "approvesAt") values ($1, $2, $3) on conflict do nothing`,
        [userId, id, new Date(at)],
      );
    }
    known = await dates();
  }
  return Math.max(...account.passkeys.map((id) => known.get(id) ?? Number.POSITIVE_INFINITY));
}

/** The notice a waiting passkey's owner gets: what happened, until when, and what to do if it wasn't them. */
export const newPasskeyNotice = (to: string, until: number, accountURL: string) => ({
  to,
  subject: "A new passkey was added to your Brainiac account",
  text: [
    "A passkey was added to your Brainiac account.",
    `Nothing on your record can be approved until ${new Date(until).toUTCString()}. After that, this passkey can approve changes like your others.`,
    "If you added it, there's nothing to do.",
    `If you didn't, someone else is in your account. Sign in, remove the passkey under "Manage sign-in and passkeys", and change your email account's password: ${accountURL}`,
  ].join("\n\n"),
});
