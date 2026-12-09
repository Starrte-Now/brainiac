// The base registry (Neon `bases`, infra/migrations/0003_bases.sql): which record is whose. A record is a Base
// Durable Object named by its id (`newUniqueId`), the same string a CLI token carries and the jobs queue routes by.

/** What the registry needs of pg's pool (and of PGlite, in tests). */
export interface Db {
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- pg's own query<R> has this shape, so its pool fits.
  query<Row>(text: string, values: Array<unknown>): Promise<{ rows: Array<Row> }>;
}

/**
 * The record of the person `ownerId`, made on first use with the id `newId` gives; `undefined` once it was
 * deleted. One round trip once it exists. Two first requests racing both insert: one wins, and the other reads
 * the winner's row in a statement of its own, so both get the same record.
 *
 * `verifiedEmail` is asked only on a person's first use. A record their account had before sign-in moved to Clerk
 * (`claim`) becomes theirs, so nobody starts over with an empty record. Every caller gives it, whichever way in the
 * person's first request takes: one that made a record without asking would leave the old record unclaimable for
 * good, since an owner who has a record takes none.
 */
export async function baseOf(
  db: Db,
  ownerId: string,
  newId: () => string,
  verifiedEmail: () => Promise<string | undefined>,
): Promise<string | undefined> {
  const find = () => findBase(db, ownerId);
  let row = await find();
  if (!row) {
    const email = await verifiedEmail();
    if (email) row = await claim(db, ownerId, email);
  }
  if (!row) {
    const { rows } = await db.query<{ id: string }>(
      `insert into "bases" ("id", "ownerId") values ($1, $2) on conflict ("ownerId") do nothing returning "id"`,
      [newId(), ownerId],
    );
    row = rows[0] ? { id: rows[0].id, deletedAt: null } : await find();
  }
  if (!row) throw new Error(`The registry has no record for ${ownerId}, even after making one.`);
  return row.deletedAt === null ? row.id : undefined;
}

/**
 * Hands `ownerId` the record that the Better Auth account with the same verified address owned (the "user" table,
 * infra/migrations/0001_auth.sql). Both sides proved the address, and signing in by a code to it was already the
 * way into that account. One statement, so two first requests can't both take it, and an owner who already has a
 * record takes none.
 *
 * It takes one record, never two. The old table held addresses as typed, so two accounts could differ only by
 * case; taking both would break the one-record-an-owner rule and fail every request the person makes from then
 * on. The account spelled as Clerk has the address comes first, then the older record. The other stays with its
 * old owner: nothing is deleted.
 * shortcut: reads the old "user" table; delete this with that table, once everyone who had an account signed in.
 */
async function claim(db: Db, ownerId: string, email: string) {
  const { rows } = await db.query<{ id: string; deletedAt: Date | null }>(
    `update "bases" set "ownerId" = $1
     where "id" = (
         select b."id" from "bases" b join "user" u on u."id" = b."ownerId"
         where lower(u."email") = lower($2) and u."emailVerified"
         order by (u."email" = $2) desc, b."createdAt", b."id" limit 1)
       and not exists (select 1 from "bases" where "ownerId" = $1)
     returning "id", "deletedAt"`,
    [ownerId, email],
  );
  return rows[0];
}

/** The registry's row for `ownerId`, without making one: for callers that must not create a record, like webhooks. */
export async function findBase(db: Db, ownerId: string) {
  const { rows } = await db.query<{ id: string; deletedAt: Date | null }>(
    `select "id", "deletedAt" from "bases" where "ownerId" = $1`,
    [ownerId],
  );
  return rows[0];
}
