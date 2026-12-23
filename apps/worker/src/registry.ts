export interface Db {
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- pg's own query<R> has this shape, so its pool fits.
  query<Row>(text: string, values: Array<unknown>): Promise<{ rows: Array<Row> }>;
}

export async function baseOf(db: Db, ownerId: string, newId: () => string): Promise<string | undefined> {
  const find = () => findBase(db, ownerId);
  let row = await find();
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

export async function findBase(db: Db, ownerId: string) {
  const { rows } = await db.query<{ id: string; deletedAt: Date | null }>(
    `select "id", "deletedAt" from "bases" where "ownerId" = $1`,
    [ownerId],
  );
  return rows[0];
}

/** Whose own record `baseId` is. Nobody's, for a company's. */
export async function ownerOf(db: Db, baseId: string): Promise<string | undefined> {
  const { rows } = await db.query<{ ownerId: string }>(
    `select "ownerId" from "bases" where "id" = $1 and "deletedAt" is null and "ownerId" not like 'company:%'`,
    [baseId],
  );
  return rows[0]?.ownerId;
}
