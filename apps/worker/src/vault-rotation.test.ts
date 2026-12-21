import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vite-plus/test";

import { rewrapRecords, waitingToRewrap } from "./vault-rotation.ts";

const MIGRATIONS = join(import.meta.dirname, "../../../infra/migrations");

it("wakes each record not yet on the current key, counts it until it rewraps, and never again after", async () => {
  const db = new PGlite();
  for (const file of readdirSync(MIGRATIONS).toSorted())
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  for (const [tag, deleted] of [
    ["ada", null],
    ["ada+gone", "2026-11-01"],
    ["ada+broken", null],
  ] as const) {
    await db.query(
      `insert into "user" ("id", "name", "email", "emailVerified") values ($1, 'Ada', $2, true)`,
      [tag, `${tag}@example.edu`],
    );
    await db.query(`insert into "bases" ("id", "ownerId", "deletedAt") values ($1, $1, $2)`, [tag, deleted]);
  }
  expect(await waitingToRewrap(db, "key-two")).toBe(3);

  const woken: Array<string> = [];
  const records = (id: string) => ({
    rewrapDataKey: async () => {
      woken.push(id);
      if (id === "ada+broken") throw new Error("wrapped by vault key key-zero");
      return "key-two";
    },
  });
  expect(await rewrapRecords(db, "key-two", records)).toEqual({ rewrapped: 2, failed: 1 });
  expect(await waitingToRewrap(db, "key-two")).toBe(1);

  woken.length = 0;
  expect(await rewrapRecords(db, "key-two", records)).toEqual({ rewrapped: 0, failed: 1 });
  expect(woken).toEqual(["ada+broken"]);
  expect(await waitingToRewrap(db, "key-three")).toBe(3);
});
