import { describe, expect, it } from "vite-plus/test";

import { baseOf } from "./registry.ts";
import type { Db } from "./registry.ts";
import { testPostgres } from "../test/postgres.ts";

const ADA = "user-ada";
const OTHER = "user-ada-other";

const db = testPostgres();
let ids = 0;
const newId = () => `${++ids}`.padStart(64, "0");

describe("the base registry", () => {
  it("gives two racing first lookups the same record", async () => {
    const inserts: Array<string> = [];
    const watched: Db = {
      query: (text, values) => {
        if (text.startsWith("insert")) inserts.push(String(values[0]));
        return db.query(text, values);
      },
    };
    const [first, second] = await Promise.all([baseOf(watched, ADA, newId), baseOf(watched, ADA, newId)]);
    expect(inserts).toHaveLength(2);
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(await baseOf(db, ADA, newId)).toBe(first);
    expect((await db.query(`select "id" from "bases"`)).rows).toHaveLength(1);
  });

  it("gives each person their own record, and never another's", async () => {
    const ada = await baseOf(db, ADA, newId);
    const other = await baseOf(db, OTHER, newId);
    expect(other).not.toBe(ada);
    expect(await baseOf(db, ADA, newId)).toBe(ada);
    expect(await baseOf(db, OTHER, newId)).toBe(other);
  });

  it("reaches no record once it is deleted, and makes no new one in its place", async () => {
    const ada = await baseOf(db, ADA, newId);
    await db.query(`update "bases" set "deletedAt" = now() where "id" = $1`, [ada]);
    expect(await baseOf(db, ADA, newId)).toBeUndefined();
    expect((await db.query(`select "id" from "bases"`)).rows).toHaveLength(1);
  });

  it("is one round trip once the record exists", async () => {
    await baseOf(db, ADA, newId);
    let queries = 0;
    const counted: Db = { query: (text, values) => (queries++, db.query(text, values)) };
    await baseOf(counted, ADA, newId);
    expect(queries).toBe(1);
  });
});
