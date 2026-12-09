// Where "Help improve search" samples are kept (infra/migrations/0013_search_samples.sql): Neon, for 30 days, so the
// team can read them with SQL across records and a person turning it off deletes theirs at once. The record decides
// what a sample holds (packages/base sharing.ts); this only keeps it, deletes it, and counts it.
import { createHash } from "node:crypto";

import type { Sample } from "@brainiac/base";

import type { Db } from "./registry.ts";

/**
 * A connection as samples name it: a short hash of the record and connection ids, so one agent's searches can be
 * read in order without naming the connection, and the same connection in two records never reads as one.
 */
export const connectionTag = (baseId: string, connectionId: string): string =>
  createHash("sha256").update(`${baseId}:${connectionId}`).digest("base64url").slice(0, 10);

/** How long a sample is kept. */
const SAMPLE_DAYS = 30;

export interface Samples {
  /** Keeps a record's samples made at sharing revision `rev`, only while Neon holds that revision for it. */
  add(baseId: string, rev: number, samples: ReadonlyArray<Sample>): Promise<void>;
  /** Turns it on at `rev`, or off (`null`), deleting every sample of the record. */
  set(baseId: string, rev: number | null): Promise<void>;
  /** How many of the record's samples are kept now. */
  count(baseId: string): Promise<number>;
}

export function samplesIn(db: Db): Samples {
  return {
    async add(baseId, rev, samples) {
      // One statement, so a turn-off that lands between the check and the insert can't leave a sample behind.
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
      const { rows } = await db.query<{ n: string }>(
        `select count(*) as n from "search_samples" where "baseId" = $1 and "createdAt" > now() - make_interval(days => $2)`,
        [baseId, SAMPLE_DAYS],
      );
      return Number(rows[0]?.n ?? 0);
    },
  };
}

/** The daily sweep: samples past `SAMPLE_DAYS`, and every sample of a deleted record. How many went. */
export async function sweepSamples(db: Db): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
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
