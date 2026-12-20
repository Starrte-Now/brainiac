import { createHash } from "node:crypto";

import type { Sample } from "@kipi/base";

interface SampleDb {
  query(text: string, values: Array<unknown>): Promise<{ rows: Array<{ n: string }> }>;
}

export const connectionTag = (baseId: string, connectionId: string): string =>
  createHash("sha256").update(`${baseId}:${connectionId}`).digest("base64url").slice(0, 10);

const SAMPLE_DAYS = 30;

export interface Samples {
  add(baseId: string, rev: number, samples: ReadonlyArray<Sample>): Promise<void>;
  set(baseId: string, rev: number | null): Promise<void>;
  count(baseId: string): Promise<number>;
}

export function samplesIn(db: SampleDb): Samples {
  return {
    async add(baseId, rev, samples) {
      await db.query(
        `insert into "search_samples" ("baseId", "sample")
         select $1, value from jsonb_array_elements($3::jsonb)
         where exists (select 1 from "bases" where "id" = $1 and "searchSharing" = $2 and "deletedAt" is null)`,
        [baseId, rev, JSON.stringify(samples)],
      );
    },
    async set(baseId, rev) {
      await db.query(`update "bases" set "searchSharing" = $2 where "id" = $1`, [baseId, rev]);
      if (rev === null) await db.query(`delete from "search_samples" where "baseId" = $1`, [baseId]);
    },
    async count(baseId) {
      const { rows } = await db.query(
        `select count(*) as n from "search_samples" where "baseId" = $1 and "createdAt" > now() - make_interval(days => $2)`,
        [baseId, SAMPLE_DAYS],
      );
      return Number(rows[0]?.n ?? 0);
    },
  };
}

export async function sweepSamples(db: SampleDb): Promise<number> {
  const { rows } = await db.query(
    `with gone as (
       delete from "search_samples" s
       where s."createdAt" <= now() - make_interval(days => $1)
          or exists (select 1 from "bases" b where b."id" = s."baseId" and b."deletedAt" is not null)
       returning 1)
     select count(*) as n from gone`,
    [SAMPLE_DAYS],
  );
  return Number(rows[0]?.n ?? 0);
}
