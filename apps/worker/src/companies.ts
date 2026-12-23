import { createHash, randomBytes } from "node:crypto";

import { must } from "@kipi/core";
import type { Role } from "@kipi/core";

import { DAY_MS } from "@kipi/base";
import type { CompanyProject } from "@kipi/base";
import type { Db } from "./registry.ts";

export const INVITE_MS = 7 * DAY_MS;
/** Enough for any small team, and few enough that an account can't be used to mail strangers. */
export const OPEN_INVITES = 25;
export const COMPANIES_EACH = 10;

/** Whose name a company's record is under in the registry. No sign-in provider's user id starts so. */
const OWNER_ID = "company:";

export interface Company {
  readonly id: string;
  readonly name: string;
  readonly baseId: string;
  readonly role: Role;
  /** The change to its members this person's place is from. */
  readonly rev: number;
}

export interface MemberRow {
  readonly userId: string;
  readonly role: Role;
  readonly rev: number;
  readonly joinedAt: Date;
}

export interface Invite {
  readonly id: string;
  readonly companyId: string;
  readonly company: string;
  readonly email: string;
  readonly role: Role;
  readonly invitedBy: string;
  readonly expiresAt: Date;
}

/** `db` is one connection (the server's pools hold one), so the statements of a transaction all reach it. */
async function transaction<T>(db: Db, run: () => Promise<T>): Promise<T> {
  await db.query("begin", []);
  try {
    const result = await run();
    await db.query("commit", []);
    return result;
  } catch (error) {
    await db.query("rollback", []);
    throw error;
  }
}

export async function createCompany(
  db: Db,
  { id, baseId, name, userId }: Pick<Company, "id" | "baseId" | "name"> & { readonly userId: string },
): Promise<void> {
  await db.query(
    `with base as (insert into "bases" ("id", "ownerId", "usageSharing") values ($2, $3, false) returning "id"),
     company as (insert into "companies" ("id", "baseId", "name") select $1, "id", $4 from base returning "id")
     insert into "company_members" ("companyId", "userId", "role") select "id", $5, 'owner' from company`,
    [id, baseId, `${OWNER_ID}${id}`, name, userId],
  );
}

const MINE = `select c."id", c."name", c."baseId", m."role", m."rev" from "company_members" m
  join "companies" c on c."id" = m."companyId"
  join "bases" b on b."id" = c."baseId" and b."deletedAt" is null
  where m."userId" = $1`;

export const companiesOf = async (db: Db, userId: string): Promise<Array<Company>> =>
  (await db.query<Company>(`${MINE} order by lower(c."name"), c."id"`, [userId])).rows;

export const companyFor = async (db: Db, id: string, userId: string): Promise<Company | undefined> =>
  (await db.query<Company>(`${MINE} and c."id" = $2`, [userId, id])).rows[0];

export const membersOf = async (db: Db, companyId: string): Promise<Array<MemberRow>> =>
  (
    await db.query<MemberRow>(
      `select "userId", "role", "rev", "joinedAt" from "company_members" where "companyId" = $1 order by "joinedAt", "userId"`,
      [companyId],
    )
  ).rows;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Invites `email`, in place of any invite it had. The link's token is returned here once and never kept. The inviter is
 * checked under the lock `changeMember` takes, so an owner removed meanwhile invites nobody.
 */
export async function invite(
  db: Db,
  { companyId, email, role, invitedBy }: Pick<Invite, "companyId" | "email" | "role" | "invitedBy">,
  now: number,
): Promise<{ readonly id: string; readonly token: string } | "full" | "not-owner"> {
  const id = randomBytes(12).toString("base64url");
  const token = randomBytes(32).toString("base64url");
  return transaction(db, async () => {
    await db.query(`select 1 from "companies" where "id" = $1 for update`, [companyId]);
    const inviter = (await membersOf(db, companyId)).find((member) => member.userId === invitedBy);
    if (inviter?.role !== "owner") return "not-owner";
    await db.query(
      `delete from "company_invites" where "companyId" = $1 and ("expiresAt" <= $2 or lower("email") = lower($3))`,
      [companyId, new Date(now), email],
    );
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from "company_invites" where "companyId" = $1`,
      [companyId],
    );
    if ((rows[0]?.n ?? 0) >= OPEN_INVITES) return "full";
    await db.query(
      `insert into "company_invites" ("id", "companyId", "email", "role", "tokenHash", "invitedBy", "expiresAt")
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, companyId, email, role, tokenHash(token), invitedBy, new Date(now + INVITE_MS)],
    );
    return { id, token };
  });
}

/** What one account may send in a day, and one address may get: an invite is mail to someone who never asked for it. */
const MAILS_SENT = 20;
const MAILS_GOT = 3;

/** One mailbox, however its address is written: capitals, a `+tag`, and the dots Gmail ignores all reach the same one. */
function mailbox(email: string): string {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  const plain = local.split("+")[0] ?? "";
  return domain === "gmail.com" || domain === "googlemail.com"
    ? `${plain.replaceAll(".", "")}@gmail.com`
    : `${plain}@${domain}`;
}

/**
 * Whether an invite may be emailed, counted as sent if so. Withdrawing or replacing an invite takes nothing off the
 * count, and a mailbox hears from one account once a day. Past that the owner still has the link to send themselves.
 * One at a time, under a lock: requests sent together would each count before any of them is written.
 */
export function mayMail(
  db: Db,
  { userId, email }: { readonly userId: string; readonly email: string },
  now: number,
): Promise<boolean> {
  return transaction(db, async () => {
    await db.query(`select pg_advisory_xact_lock(hashtext('invite_emails'))`, []);
    await db.query(`delete from "invite_emails" where "sentAt" <= $1`, [new Date(now - DAY_MS)]);
    const { rows } = await db.query(
      `insert into "invite_emails" ("userId", "email", "sentAt")
       select $1, $2, $3
       where (select count(*) from "invite_emails" where "userId" = $1) < ${MAILS_SENT}
         and (select count(*) from "invite_emails" where "email" = $2) < ${MAILS_GOT}
       on conflict do nothing returning "email"`,
      [userId, mailbox(email), new Date(now)],
    );
    return rows.length > 0;
  });
}

const INVITES = `select i."id", i."companyId", c."name" as "company", i."email", i."role", i."invitedBy", i."expiresAt"
  from "company_invites" i join "companies" c on c."id" = i."companyId" where i."expiresAt" > $1`;

export const invitesOf = async (db: Db, companyId: string, now: number): Promise<Array<Invite>> =>
  (
    await db.query<Invite>(`${INVITES} and i."companyId" = $2 order by i."expiresAt"`, [
      new Date(now),
      companyId,
    ])
  ).rows;

export const invitesTo = async (db: Db, email: string, now: number): Promise<Array<Invite>> =>
  (
    await db.query<Invite>(`${INVITES} and lower(i."email") = lower($2) order by i."expiresAt"`, [
      new Date(now),
      email,
    ])
  ).rows;

/** How someone shows an invite is theirs: the link it was sent in, or being signed in with the address it names. */
export type Claim = { readonly token: string } | { readonly id: string; readonly email: string };

const held = (claim: Claim): readonly [string, Array<string>] =>
  "token" in claim
    ? [`i."tokenHash" = $2`, [tokenHash(claim.token)]]
    : [`i."id" = $2 and lower(i."email") = lower($3)`, [claim.id, claim.email]];

export async function inviteFor(db: Db, claim: Claim, now: number): Promise<Invite | undefined> {
  const [where, values] = held(claim);
  return (await db.query<Invite>(`${INVITES} and ${where}`, [new Date(now), ...values])).rows[0];
}

/** Takes the invite once and joins. Someone already in keeps the role they have: an invite never lowers an owner. */
export async function joinCompany(
  db: Db,
  claim: Claim,
  userId: string,
  now: number,
): Promise<string | undefined> {
  const [where, values] = held(claim);
  const { rows } = await db.query<{ companyId: string }>(
    `with taken as (
       delete from "company_invites" i where i."expiresAt" > $1 and ${where} returning i."companyId", i."role"
     ), next as (
       update "companies" set "rev" = "rev" + 1 where "id" in (select "companyId" from taken) returning "id", "rev"
     ), joined as (
       insert into "company_members" ("companyId", "userId", "role", "rev")
       select "companyId", $${values.length + 2}, "role", next."rev" from taken join next on next."id" = "companyId"
       on conflict do nothing
     )
     select "companyId" from taken`,
    [new Date(now), ...values, userId],
  );
  return rows[0]?.companyId;
}

export async function declineInvite(db: Db, claim: Claim, now: number): Promise<boolean> {
  const [where, values] = held(claim);
  const { rows } = await db.query(
    `delete from "company_invites" i where i."expiresAt" > $1 and ${where} returning i."id"`,
    [new Date(now), ...values],
  );
  return rows.length > 0;
}

/** `by` is checked as it is deleted, so someone just lowered takes back no owner's invite. */
export const withdrawInvite = async (
  db: Db,
  { companyId, id, by }: { readonly companyId: string; readonly id: string; readonly by: string },
): Promise<boolean> =>
  (
    await db.query(
      `delete from "company_invites" where "companyId" = $1 and "id" = $2 and exists (
         select 1 from "company_members" where "companyId" = $1 and "userId" = $3 and "role" = 'owner'
       ) returning "id"`,
      [companyId, id, by],
    )
  ).rows.length > 0;

export type Refused = "gone" | "last-owner" | "not-owner" | "moved";

/**
 * Gives a member another role, or takes them out. The company's row is locked first, so two owners who lower each
 * other at once can't leave it with none, and `by` is checked under that lock: an owner just removed changes nothing.
 * What an owner invited goes when they stop being one. A new role is given only over the role in `from`: what was
 * signed, or needed no signature, was that step and no other.
 */
export function changeMember(
  db: Db,
  {
    companyId,
    userId,
    by,
    to,
  }: {
    readonly companyId: string;
    readonly userId: string;
    readonly by: string;
    /** Left out, they leave or are removed. */
    readonly to?: { readonly role: Role; readonly from: Role } | undefined;
  },
): Promise<{ readonly rev: number } | Refused> {
  return transaction(db, async () => {
    await db.query(`select 1 from "companies" where "id" = $1 for update`, [companyId]);
    const members = await membersOf(db, companyId);
    const owners = members.filter((member) => member.role === "owner");
    const leaving = !to && by === userId;
    if (!leaving && !owners.some((member) => member.userId === by)) return "not-owner";
    const current = members.find((member) => member.userId === userId);
    if (!current) return "gone";
    if (to && current.role !== to.from) return "moved";
    const [last, another] = owners;
    if (to?.role !== "owner" && last?.userId === userId && !another) return "last-owner";
    const { rows } = await db.query<{ rev: number }>(
      `update "companies" set "rev" = "rev" + 1 where "id" = $1 returning "rev"`,
      [companyId],
    );
    const rev = must(rows[0], "the company's row").rev;
    if (!to)
      await db.query(`delete from "company_members" where "companyId" = $1 and "userId" = $2`, [
        companyId,
        userId,
      ]);
    else
      await db.query(
        `update "company_members" set "role" = $3, "rev" = $4 where "companyId" = $1 and "userId" = $2`,
        [companyId, userId, to.role, rev],
      );
    if (to?.role !== "owner")
      await db.query(`delete from "company_invites" where "companyId" = $1 and "invitedBy" = $2`, [
        companyId,
        userId,
      ]);
    return { rev };
  });
}

export type Tell = (companyBase: string, told: Omit<CompanyProject, "company">) => Promise<void>;

/**
 * Tells the people in a company now, each in their own record, what one of its projects says. Which of them kept it
 * only their record knows, so it goes to all, and nobody who left is on the list.
 */
export const tell =
  (db: Db, hear: (baseId: string, told: CompanyProject) => Promise<void>): Tell =>
  async (companyBase, told) => {
    const { rows } = await db.query<{ id: string; name: string; baseId: string }>(
      `select c."id", c."name", b."id" as "baseId" from "companies" c
       join "company_members" m on m."companyId" = c."id"
       join "bases" b on b."ownerId" = m."userId" and b."deletedAt" is null
       where c."baseId" = $1`,
      [companyBase],
    );
    const heard = await Promise.allSettled(
      rows.map(({ id, name, baseId }) => hear(baseId, { ...told, company: { id, name } })),
    );
    // One record that failed keeps no other from hearing. The job runs again, and each takes a revision once.
    const failed = heard.filter((each) => each.status === "rejected").map((each) => String(each.reason));
    if (failed.length > 0) throw new Error(`Members weren't told of a project: ${failed.join("; ")}`);
  };

/** Keeps the name the lists and lookups use in step with the company's profile, where people change it. */
export const nameCompany = (db: Db, baseId: string, name: string) =>
  db.query(`update "companies" set "name" = $2 where "baseId" = $1 and "name" <> $2`, [baseId, name]);
