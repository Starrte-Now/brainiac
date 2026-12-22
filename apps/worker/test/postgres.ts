import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach } from "vite-plus/test";

const MIGRATIONS = join(import.meta.dirname, "../../../infra/migrations");

/**
 * Real Postgres with every migration deploys apply, empty at the start of each test. One serves the whole file:
 * starting and migrating one takes over a second on a busy runner, so one per test slowed every suite beside it.
 */
export function testPostgres(): PGlite {
  const db = new PGlite();
  let empty = "";
  beforeAll(async () => {
    for (const file of readdirSync(MIGRATIONS).toSorted())
      await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
    const { rows } = await db.query<{ tables: string }>(
      `select string_agg(format('%I', tablename), ', ') as tables from pg_tables where schemaname = 'public'`,
    );
    empty = `truncate ${rows[0]?.tables} restart identity cascade`;
  });
  beforeEach(() => db.exec(empty));
  afterAll(() => db.close());
  return db;
}
