// "Help improve search" samples against real Postgres (PGlite) with every migration deploys apply.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Sample } from "@brainiac/base";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, expect, it } from "vite-plus/test";

import { samplesIn, sweepSamples } from "./samples.ts";

const MIGRATIONS = join(import.meta.dirname, "../../../infra/migrations");
const BASE = "0".repeat(64);
const OTHER = "1".repeat(64);

const sample: Sample = {
  kind: "missed",
  after: 0,
  conn: "c0nn",
  tool: "get",
  notes: [{ note: "normal", type: "Role", title: "Research assistant" }],
};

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

it("keeps a record's samples from the start, at revision 0, as the record starts", async () => {
  const samples = samplesIn(db);
  await samples.add(BASE, 0, [sample, sample]);
  expect(await samples.count(BASE)).toBe(2);
  expect(await samples.count(OTHER)).toBe(0);
});

it("turning it off deletes every sample at once, and refuses one made before it", async () => {
  const samples = samplesIn(db);
  await samples.add(BASE, 0, [sample]);
  await samples.add(OTHER, 0, [sample]);
  await samples.set(BASE, null);
  expect(await samples.count(BASE)).toBe(0);
  expect(await samples.count(OTHER)).toBe(1);
  // In flight when the person turned it off: made at the old revision, so never kept.
  await samples.add(BASE, 0, [sample]);
  expect(await samples.count(BASE)).toBe(0);
  // On again, at the revision the record moved to: only samples made at it are kept.
  await samples.set(BASE, 2);
  await samples.add(BASE, 0, [sample]);
  await samples.add(BASE, 2, [sample]);
  expect(await samples.count(BASE)).toBe(1);
});

it("the sweep deletes what is past 30 days and every sample of a deleted record", async () => {
  const samples = samplesIn(db);
  await samples.add(BASE, 0, [sample, sample]);
  await samples.add(OTHER, 0, [sample]);
  await db.query(
    `update "search_samples" set "createdAt" = now() - interval '31 days' where "id" = (select min("id") from "search_samples")`,
  );
  await db.query(`update "bases" set "deletedAt" = now() where "id" = $1`, [OTHER]);
  expect(await sweepSamples(db)).toBe(2);
  expect(await samples.count(BASE)).toBe(1);
  // A deleted record keeps none from then on.
  await samples.add(OTHER, 0, [sample]);
  expect(await samples.count(OTHER)).toBe(0);
});
