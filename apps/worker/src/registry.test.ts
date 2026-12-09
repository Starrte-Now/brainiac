// The registry against real Postgres (PGlite), with every migration deploys apply.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import fc from "fast-check";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { baseOf } from "./registry.ts";
import type { Db } from "./registry.ts";

const MIGRATIONS = join(import.meta.dirname, "../../../infra/migrations");

// Fictional people: the fixture student and a tagged second account, as `vp run dev:sign-in --as` makes.
const ADA = "user-ada";
const OTHER = "user-ada-other";

let db: PGlite;
let ids = 0;
const newId = () => `${++ids}`.padStart(64, "0");

beforeEach(async () => {
  db = new PGlite();
  for (const file of readdirSync(MIGRATIONS).toSorted()) {
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  await db.query(
    `insert into "user" ("id", "name", "email", "emailVerified") values ($1, 'Nadia Karim', 'nadia.karim@example.edu', true), ($2, 'Nadia Karim', 'nadia.karim+other@example.edu', true)`,
    [ADA, OTHER],
  );
});

/** The address Clerk verified for whoever is signing in. */
const clerk = (email: string | undefined) => async () => email;
const neverAsked = () => Promise.reject(new Error("asked for an address on a later request"));
/** Someone with no address Clerk verified: nothing to claim. */
const noAddress = clerk(undefined);

describe("the base registry", () => {
  it("gives two racing first lookups the same record", async () => {
    const inserts: Array<string> = [];
    const watched: Db = {
      query: (text, values) => {
        if (text.startsWith("insert")) inserts.push(String(values[0]));
        return db.query(text, values);
      },
    };
    const [first, second] = await Promise.all([
      baseOf(watched, ADA, newId, noAddress),
      baseOf(watched, ADA, newId, noAddress),
    ]);
    // Both found nothing and both inserted, so the race really ran: one insert won, and both read its row.
    expect(inserts).toHaveLength(2);
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(await baseOf(db, ADA, newId, noAddress)).toBe(first);
    expect((await db.query(`select "id" from "bases"`)).rows).toHaveLength(1);
  });

  it("gives each person their own record, and never another's", async () => {
    const ada = await baseOf(db, ADA, newId, noAddress);
    const other = await baseOf(db, OTHER, newId, noAddress);
    expect(other).not.toBe(ada);
    expect(await baseOf(db, ADA, newId, noAddress)).toBe(ada);
    expect(await baseOf(db, OTHER, newId, noAddress)).toBe(other);
  });

  it("reaches no record once it is deleted, and makes no new one in its place", async () => {
    const ada = await baseOf(db, ADA, newId, noAddress);
    await db.query(`update "bases" set "deletedAt" = now() where "id" = $1`, [ada]);
    expect(await baseOf(db, ADA, newId, noAddress)).toBeUndefined();
    expect((await db.query(`select "id" from "bases"`)).rows).toHaveLength(1);
  });

  it("is one round trip once the record exists", async () => {
    await baseOf(db, ADA, newId, noAddress);
    let queries = 0;
    const counted: Db = { query: (text, values) => (queries++, db.query(text, values)) };
    await baseOf(counted, ADA, newId, noAddress);
    expect(queries).toBe(1);
  });

  it("hands a person the record their account had before sign-in moved to Clerk, once", async () => {
    const before = await baseOf(db, ADA, newId, noAddress);
    // The same verified address, however it is cased: her old record, not a new one.
    expect(await baseOf(db, "user_clerk_nadia", newId, clerk("Nadia.Karim@example.edu"))).toBe(before);
    expect((await db.query(`select "id" from "bases"`)).rows).toHaveLength(1);
    // It is hers alone now: nobody else proving that address later takes it from her.
    const later = await baseOf(db, "user_clerk_later", newId, clerk("nadia.karim@example.edu"));
    expect(later).not.toBe(before);
    expect(await baseOf(db, "user_clerk_nadia", newId, noAddress)).toBe(before);
    // Once she has a record, her address is never asked for again.
    expect(await baseOf(db, "user_clerk_nadia", newId, neverAsked)).toBe(before);
  });

  it("hands over the old record whichever way in comes first, and a record made without asking would lose it for good", async () => {
    const before = await baseOf(db, ADA, newId, noAddress);
    // What /mcp did before it asked: the person's first request made a record without proving the address, and
    // the old one could never be claimed after, since an owner who has a record takes none.
    const lost = await baseOf(db, "user_clerk_mcp_first", newId, noAddress);
    expect(lost).not.toBe(before);
    expect(await baseOf(db, "user_clerk_mcp_first", newId, clerk("nadia.karim@example.edu"))).toBe(lost);
    // Asked on the first request, as every caller now must, the old record is theirs.
    expect(await baseOf(db, "user_clerk_asked_first", newId, clerk("nadia.karim@example.edu"))).toBe(before);
  });

  it("takes one record, never two, when two old accounts spelled one address in different case", async () => {
    await db.query(
      `insert into "user" ("id", "name", "email", "emailVerified") values ('user-caps', 'Nadia Karim', 'Nadia.Karim@example.edu', true)`,
      [],
    );
    const lower = await baseOf(db, ADA, newId, noAddress);
    const caps = await baseOf(db, "user-caps", newId, noAddress);
    // Taking both would give one owner two records, which the registry refuses: every request of hers would fail.
    // She gets the account spelled as Clerk has her address; the other stays where it was.
    expect(await baseOf(db, "user_clerk_nadia", newId, clerk("Nadia.Karim@example.edu"))).toBe(caps);
    expect(await baseOf(db, "user_clerk_nadia", newId, neverAsked)).toBe(caps);
    expect(await baseOf(db, ADA, newId, neverAsked)).toBe(lower);
    // Spelled a third way, the older record.
    await db.query(`update "bases" set "ownerId" = 'user-caps' where "id" = $1`, [caps]);
    expect(await baseOf(db, "user_clerk_other", newId, clerk("NADIA.KARIM@example.edu"))).toBe(lower);
    expect((await db.query(`select "id" from "bases"`)).rows).toHaveLength(2);
  });

  it("claims nothing for an address the old account never proved, or with no address at all", async () => {
    await db.query(
      `insert into "user" ("id", "name", "email", "emailVerified") values ('user-unproved', 'Nadia Karim', 'nadia.karim+unproved@example.edu', false)`,
    );
    const unproved = await baseOf(db, "user-unproved", newId, noAddress);
    const hers = await baseOf(db, ADA, newId, noAddress);
    const fresh = await baseOf(db, "user_clerk_1", newId, async () => "nadia.karim+unproved@example.edu");
    expect(fresh).not.toBe(unproved);
    expect(await baseOf(db, "user_clerk_2", newId, async () => undefined)).not.toBe(hers);
    expect(await baseOf(db, "user_clerk_3", newId, async () => "nobody@example.edu")).not.toBe(hers);
    // A deleted record stays deleted for whoever claims it: no new one in its place.
    await db.query(`update "bases" set "deletedAt" = now() where "id" = $1`, [hers]);
    expect(await baseOf(db, "user_clerk_4", newId, async () => "nadia.karim@example.edu")).toBeUndefined();
  });

  // The claim's rules over whatever the old accounts table holds: addresses in any case, proved or not, with a
  // record, a deleted one or none; and people signing in through Clerk in any order, by any way in.
  it("hands each old record to at most one person who proved its address, never fails, and never gives anyone two (property)", async () => {
    let round = 0;
    const spelling = fc.constantFrom("nadia.karim", "Nadia.Karim", "NADIA.KARIM", "amira.hadi");
    const old = fc.record({
      spelt: spelling,
      proved: fc.boolean(),
      record: fc.constantFrom("none", "live", "deleted"),
    });
    const arrival = fc.record({
      who: fc.constantFrom("c1", "c2", "c3"),
      spelt: fc.option(spelling, { nil: undefined }),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(old, { maxLength: 4, selector: (account) => account.spelt }),
        fc.array(arrival, { maxLength: 6 }),
        async (accounts, arrivals) => {
          const r = `r${++round}`;
          const address = (spelt: string) => `${spelt}+${r}@example.edu`;
          /** Each old record, by its id: whose it was, and whether that account had proved its address. */
          const records = new Map<string, { email: string; proved: boolean }>();
          for (const [i, account] of accounts.entries()) {
            const id = `old-${r}-${i}`;
            await db.query(
              `insert into "user" ("id", "name", "email", "emailVerified") values ($1, 'Nadia Karim', $2, $3)`,
              [id, address(account.spelt), account.proved],
            );
            if (account.record === "none") continue;
            const base = `base-${r}-${i}`;
            await db.query(`insert into "bases" ("id", "ownerId", "deletedAt") values ($1, $2, $3)`, [
              base,
              id,
              account.record === "deleted" ? new Date() : null,
            ]);
            records.set(base, { email: address(account.spelt), proved: account.proved });
          }
          const owned = async () =>
            (
              await db.query<{ id: string; ownerId: string }>(
                `select "id", "ownerId" from "bases" where "id" like $1 or "ownerId" like $2`,
                [`base-${r}-%`, `clerk-${r}-%`],
              )
            ).rows;
          const taken = new Map<string, string>();
          for (const { who, spelt } of arrivals) {
            const user = `clerk-${r}-${who}`;
            const before = await owned();
            // Never a failure, whatever the table holds: a failure here would meet every request the person makes.
            await baseOf(
              db,
              user,
              () => `new-${r}-${who}`,
              async () => (spelt === undefined ? undefined : address(spelt)),
            );
            const after = await owned();
            // One record an owner, always.
            expect(new Set(after.map((row) => row.ownerId)).size).toBe(after.length);
            const mine = after.filter((row) => row.ownerId === user);
            expect(mine).toHaveLength(1);
            const [got] = mine;
            if (!got || before.some((row) => row.ownerId === user)) {
              // Someone who has a record keeps exactly it: nothing else moves.
              expect(after).toEqual(before);
              continue;
            }
            const claimed = records.get(got.id);
            if (claimed) {
              // An old record goes only to someone who proved the address its account had proved, once.
              expect(claimed.proved).toBe(true);
              expect(spelt === undefined ? "" : address(spelt).toLowerCase()).toBe(
                claimed.email.toLowerCase(),
              );
              expect(taken.has(got.id)).toBe(false);
              taken.set(got.id, user);
              expect(after).toHaveLength(before.length);
            } else {
              // A new record is made only when no proved old account with that address had one left to give.
              const free = [...records].filter(
                ([id, record]) =>
                  record.proved &&
                  !taken.has(id) &&
                  spelt !== undefined &&
                  record.email.toLowerCase() === address(spelt).toLowerCase(),
              );
              expect(free).toEqual([]);
              expect(after).toHaveLength(before.length + 1);
            }
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
