// "Help improve Kipi" events against real Postgres (PGlite) with every migration deploys apply.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { UsageEvent } from "@kipi/base";
import { PGlite } from "@electric-sql/pglite";
import { type } from "arktype";
import { beforeEach, expect, it } from "vite-plus/test";

import { SiteEvents, sweepUsage, usageIn } from "./usage.ts";

const MIGRATIONS = join(import.meta.dirname, "../../../infra/migrations");
const BASE = "0".repeat(64);
const OTHER = "1".repeat(64);
const SESSION = "3f0c2a52-6d0e-4a7e-9f0a-0d3c0b8a7e11";

const click: UsageEvent = { source: "site", name: "click", session: SESSION, data: { page: "/review" } };
const said: UsageEvent = { source: "person", name: "feedback", session: SESSION, data: { text: "Lost" } };

let db: PGlite;

beforeEach(async () => {
  db = new PGlite();
  for (const file of readdirSync(MIGRATIONS).toSorted())
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  await db.query(
    `insert into "user" ("id", "name", "email", "emailVerified") values ('a', 'Nadia Karim', 'nadia@example.edu', true), ('b', 'Other', 'other@example.edu', true)`,
  );
  await db.query(`insert into "bases" ("id", "ownerId") values ($1, 'a'), ($2, 'b')`, [BASE, OTHER]);
});

it("keeps events from the start, at the time they happened", async () => {
  const usage = usageIn(db);
  await usage.add(BASE, [{ ...click, ago: 60_000 }, click]);
  expect(await usage.state(BASE)).toEqual({ on: true, events: 2 });
  expect(await usage.state(OTHER)).toEqual({ on: true, events: 0 });
  const { rows } = await db.query<{ secs: number; data: unknown }>(
    `select round(extract(epoch from max("createdAt") - min("createdAt")))::int as secs from "usage_events"`,
  );
  expect(rows[0]?.secs).toBe(60);
});

it("off deletes every event and keeps none after, except a message the person writes", async () => {
  const usage = usageIn(db);
  await usage.add(BASE, [click, said]);
  await usage.add(OTHER, [click]);
  await usage.set(BASE, false);
  expect(await usage.state(BASE)).toEqual({ on: false, events: 0 });
  expect(await usage.state(OTHER)).toEqual({ on: true, events: 1 });
  await usage.add(BASE, [click, said]);
  expect(await usage.state(BASE)).toEqual({ on: false, events: 1 });
  await usage.set(BASE, true);
  await usage.add(BASE, [click]);
  expect(await usage.state(BASE)).toEqual({ on: true, events: 2 });
});

it("the sweep deletes what is past 90 days and every event of a deleted record", async () => {
  const usage = usageIn(db);
  await usage.add(BASE, [click, click]);
  await usage.add(OTHER, [click]);
  await db.query(
    `update "usage_events" set "createdAt" = now() - interval '91 days' where "id" = (select min("id") from "usage_events")`,
  );
  await db.query(`update "bases" set "deletedAt" = now() where "id" = $1`, [OTHER]);
  expect(await sweepUsage(db)).toBe(2);
  expect((await usage.state(BASE)).events).toBe(1);
});

it("takes only events the site sends, with short labels and counts", () => {
  const ok = { session: SESSION, events: [{ name: "click", ago: 5, data: { page: "/review", n: 1 } }] };
  const refused = (change: object) =>
    SiteEvents({ ...ok, events: [{ ...ok.events[0], ...change }] }) instanceof type.errors;
  expect(refused({})).toBe(false);
  expect(refused({ name: "note" })).toBe(true);
  expect(refused({ data: { page: "x".repeat(201) } })).toBe(true);
  expect(refused({ data: { page: { raw: "---" } } })).toBe(true);
});
