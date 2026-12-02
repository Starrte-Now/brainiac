// The wait on a new passkey, against real Postgres (PGlite) with every migration deploys apply.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { Db } from "../registry.ts";
import { approvesAt, SIGN_UP_MS, WAIT_MS, type Account } from "./passkeys.ts";

const MIGRATIONS = join(import.meta.dirname, "../../../../infra/migrations");
const NADIA = "user_nadia";
const HOUR = 60 * 60_000;
/** When Nadia's account was made. */
const BORN = Date.UTC(2026, 11, 1, 9);

let db: PGlite;
/** The end of each wait a notice was sent for, in order. */
let notices: number[];
const notify = async (at: number) => void notices.push(at);

beforeEach(async () => {
  db = new PGlite();
  for (const file of readdirSync(MIGRATIONS).toSorted()) {
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  notices = [];
});

const failing = () => Promise.reject(new Error("email isn't set up"));
const account = (...passkeys: string[]): Account => ({ createdAt: BORN, passkeys });
const at = (now: number, ...passkeys: string[]) => approvesAt(db, NADIA, account(...passkeys), now, notify);

describe("the wait on a new passkey", () => {
  it("lets the passkeys of the sign-up hour approve at once, with no notice", async () => {
    expect(await at(BORN + 5 * 60_000)).toBeUndefined();
    const first = BORN + 10 * 60_000;
    expect(await at(first, "phone")).toBe(first);
    const second = BORN + SIGN_UP_MS;
    expect(await at(second, "phone", "key")).toBe(second);
    expect(notices).toEqual([]);
    // Their dates are kept: asked again a month later, both have long since waited.
    expect(await at(BORN + 30 * 24 * HOUR, "phone", "key")).toBe(second);
  });

  it("makes a passkey added later wait 72 hours, tells the address once, and holds every approval meanwhile", async () => {
    await at(BORN, "phone");
    const added = BORN + 9 * 24 * HOUR;
    const waits = added + WAIT_MS;
    // The phone's passkey has waited, but the token never says which passkey was checked: the new one holds all.
    expect(await at(added, "phone", "intruder")).toBe(waits);
    expect(await at(added + HOUR, "phone", "intruder")).toBe(waits);
    expect(await at(waits - 1, "phone", "intruder")).toBe(waits);
    expect(notices).toEqual([waits]);
    // Its owner removes it in time: approvals are back at once.
    expect(await at(added + 2 * HOUR, "phone")).toBeLessThan(added);
    // Or nobody does: it has waited, and approves like the others.
    expect(await at(waits, "phone", "intruder")).toBe(waits);
    expect(notices).toEqual([waits]);
  });

  it("makes a new Clerk account's passkey wait when it took over an old record", async () => {
    // Her record is from before sign-in moved to Clerk. Whoever now controls her address signs up to Clerk with
    // it, which hands them that record (registry.ts `claim`), and adds a passkey minutes later.
    await db.query(`insert into "bases" ("id", "ownerId", "createdAt") values ('base-1', $1, $2)`, [
      NADIA,
      new Date(BORN - 90 * 24 * HOUR),
    ]);
    const minutesIn = BORN + 5 * 60_000;
    expect(await at(minutesIn, "theirs")).toBe(minutesIn + WAIT_MS);
    expect(notices).toEqual([minutesIn + WAIT_MS]);
  });

  it("starts the wait at one minute past the sign-up hour", async () => {
    const late = BORN + SIGN_UP_MS + 60_000;
    expect(await at(late, "phone")).toBe(late + WAIT_MS);
    expect(notices).toEqual([late + WAIT_MS]);
  });

  it("never lets a passkey approve that nobody could be told about, and tries the notice again", async () => {
    const late = BORN + 2 * HOUR;
    expect(await approvesAt(db, NADIA, account("phone"), late, failing)).toBe(Number.POSITIVE_INFINITY);
    expect(await approvesAt(db, NADIA, account("phone"), late + HOUR, failing)).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect((await db.query(`select 1 from "passkey_waits"`)).rows).toHaveLength(0);
    // Email works again: the wait starts from the notice that went out, not from the first try.
    expect(await at(late + 2 * HOUR, "phone")).toBe(late + 2 * HOUR + WAIT_MS);
    expect(notices).toEqual([late + 2 * HOUR + WAIT_MS]);
  });

  it("gives two first sights at once one date", async () => {
    const late = BORN + 2 * HOUR;
    // The second request arrives a second later, before the first has written anything.
    const slow: Db = {
      query: async <Row>(text: string, values: unknown[]) => {
        const result = await db.query<Row>(text, values);
        if (text.startsWith("select")) await Promise.resolve();
        return result;
      },
    };
    const [first, second] = await Promise.all([
      approvesAt(slow, NADIA, account("phone"), late, notify),
      approvesAt(slow, NADIA, account("phone"), late + 1000, notify),
    ]);
    // Both saw no date and both sent a notice, so the race really ran: the first write stands for both.
    expect(notices).toHaveLength(2);
    expect(first).toBe(late + WAIT_MS);
    expect(second).toBe(first);
    expect((await db.query(`select 1 from "passkey_waits"`)).rows).toHaveLength(1);
  });

  it("keeps each person's passkeys apart", async () => {
    await at(BORN, "phone");
    // Another account, years old, whose passkey happens to have the same id.
    const other: Account = { createdAt: BORN - 400 * 24 * HOUR, passkeys: ["phone"] };
    expect(await approvesAt(db, "user_other", other, BORN + HOUR, notify)).toBe(BORN + HOUR + WAIT_MS);
    expect(await at(BORN + HOUR, "phone")).toBe(BORN);
  });
});
