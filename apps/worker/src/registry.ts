export interface Db {
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- pg's own query<R> has this shape, so its pool fits.
  query<Row>(text: string, values: Array<unknown>): Promise<{ rows: Array<Row> }>;
}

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

export async function findBase(db: Db, ownerId: string) {
  const { rows } = await db.query<{ id: string; deletedAt: Date | null }>(
    `select "id", "deletedAt" from "bases" where "ownerId" = $1`,
    [ownerId],
  );
  return rows[0];
}
