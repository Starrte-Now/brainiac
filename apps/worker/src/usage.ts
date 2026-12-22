// Where "Help improve Kipi" events are kept (infra/migrations/0014_usage_events.sql): Neon, for 90 days, so
// `vp run struggles` can read them across people. The site sends what happened in a tab (site.ts `/api/usage`), and
// the record what an agent's call came to (packages/base usage.ts). The registry row's `usageSharing` is the only
// switch: every write but the person's own message checks it in the statement that writes.
import type { UsageEvent } from "@kipi/base";
import { type } from "arktype";

import type { Db } from "./registry.ts";

/** How long an event is kept. */
const USAGE_DAYS = 90;

export interface Usage {
  /** Keeps a record's events while its person shares usage; their own messages (`person`) are kept either way. */
  add(baseId: string, events: ReadonlyArray<UsageEvent>): Promise<void>;
  /** Turns it on, or off, deleting every event of the record. */
  set(baseId: string, on: boolean): Promise<void>;
  /** Whether it's on, and how many events are kept now. */
  state(baseId: string): Promise<{ readonly on: boolean; readonly events: number }>;
}

export function usageIn(db: Db): Usage {
  return {
    async add(baseId, events) {
      if (events.length === 0) return;
      // The share lock orders this against `set`: a turn-off waits for it and then deletes what it wrote, or goes
      // first and leaves it nothing to match.
      await db.query(
        `with sharing as (
           select 1 from "bases" where "id" = $1 and "usageSharing" and "deletedAt" is null for share)
         insert into "usage_events" ("baseId", "createdAt", "source", "name", "session", "data")
         select $1, now() - make_interval(secs => coalesce(e."ago", 0) / 1000), e."source", e."name", e."session", e."data"
         from jsonb_to_recordset($2::jsonb)
           as e("source" text, "name" text, "session" text, "ago" double precision, "data" jsonb)
         where e."source" = 'person' or exists (select 1 from sharing)`,
        [baseId, JSON.stringify(events)],
      );
    },
    async set(baseId, on) {
      await db.query(`update "bases" set "usageSharing" = $2 where "id" = $1`, [baseId, on]);
      if (!on) await db.query(`delete from "usage_events" where "baseId" = $1`, [baseId]);
    },
    async state(baseId) {
      const { rows } = await db.query<{ on: boolean; events: string }>(
        `select "usageSharing" as "on", (select count(*) from "usage_events" where "baseId" = $1) as "events"
         from "bases" where "id" = $1`,
        [baseId],
      );
      return { on: rows[0]?.on ?? false, events: Number(rows[0]?.events ?? 0) };
    },
  };
}

/** The daily sweep: events past `USAGE_DAYS`, and every event of a deleted record. How many went. */
export async function sweepUsage(db: Db): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    `with gone as (
       delete from "usage_events" e
       where e."createdAt" <= now() - make_interval(days => $1)
          or exists (select 1 from "bases" b where b."id" = e."baseId" and b."deletedAt" is not null)
       returning 1)
     select count(*) as n from gone`,
    [USAGE_DAYS],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * What a tab may send: known event names, and labels, counts and yes/no beside them. The site names controls by their
 * markup, never their words (apps/web usage.ts); the limits here keep a text that slipped through short.
 */
export const SiteEvents = type({
  "+": "reject",
  session: "/^[0-9a-f-]{36}$/",
  events: type({
    "+": "reject",
    name: "'open' | 'live' | 'view' | 'click' | 'rage' | 'dead' | 'alert' | 'field' | 'abandon' | 'request' | 'crash' | 'passkey' | 'sync' | 'find' | 'steps' | 'prompt'",
    /** Milliseconds before the send that it happened: the browser's clock is never trusted. */
    ago: "0 <= number <= 3600000",
    data: type({ "[string]": "string <= 200 | number | boolean" }).narrow(
      (data, ctx) => Object.keys(data).length <= 12 || ctx.mustBe("at most 12 values"),
    ),
  })
    .array()
    .atMostLength(100),
});

const Count = type("0 <= number.integer <= 1000000");

/**
 * How sync is going on a laptop (apps/cli health.ts): counts, and labels for why a thing isn't synced. A label is a
 * short lowercase word, so nothing a laptop sends can carry a file's name or a note's words.
 */
export const LaptopHealth = type({
  "+": "reject",
  platform: "/^[a-z0-9]{1,16}$/",
  keepsSensitive: "boolean",
  filesOn: "boolean",
  paused: "'no' | 'notes' | 'files'",
  notes: Count,
  copies: Count,
  pending: Count,
  "late?": Count,
  held: type({ "[/^[a-z-]{1,24}$/]": Count, "+": "reject" }).narrow(
    (held, ctx) => Object.keys(held).length <= 24 || ctx.mustBe("at most 24 labels"),
  ),
});
export type LaptopHealth = typeof LaptopHealth.infer;

/** One flat event: `held.name-taken: 2` reads as a column in a query. */
export const laptopEvent = ({ held, ...counts }: LaptopHealth, session: string): UsageEvent => ({
  source: "agent",
  name: "laptop",
  session,
  data: {
    ...counts,
    ...Object.fromEntries(Object.entries(held).map(([label, times]) => [`held.${label}`, times])),
  },
});

/** A message the person wrote to the team, from the page (as `/n/:id`) and tab they wrote it in. */
export const Feedback = type({
  "+": "reject",
  text: "1 <= string <= 4000",
  page: "string <= 200",
  session: "/^[0-9a-f-]{36}$/",
});
