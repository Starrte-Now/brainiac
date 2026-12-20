import type { Db } from "./registry.ts";

export const VAULT_SWEEP_CRON = "*/10 * * * *";

type Records = (baseId: string) => { rewrapDataKey(): Promise<string> };

export async function rewrapRecords(db: Db, current: string, records: Records) {
  const { rows } = await db.query<{ id: string }>(
    `select "id" from "bases" where "vaultKeyId" is distinct from $1`,
    [current],
  );
  let rewrapped = 0;
  let failed = 0;
  for (const { id } of rows) {
    try {
      const keyId = await records(id).rewrapDataKey();
      await db.query(`update "bases" set "vaultKeyId" = $1 where "id" = $2`, [keyId, id]);
      rewrapped++;
    } catch (error) {
      failed++;
      console.error("vault key rewrap failed", { base: id, error: String(error) });
    }
  }
  return { rewrapped, failed };
}

export async function waitingToRewrap(db: Db, current: string): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    `select count(*)::int as "count" from "bases" where "vaultKeyId" is distinct from $1`,
    [current],
  );
  return rows[0]?.count ?? 0;
}
