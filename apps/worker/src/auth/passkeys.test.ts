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
  // Her approval passkeys, as approval-passkeys.ts keeps them: a wait is written only for one she has.
  for (const id of ["phone", "key", "intruder", "theirs"])
    await db.query(
      `insert into "approval_passkeys" ("credentialId", "userId", "publicKey", "createdAt") values ($1, $2, '', $3)`,
      [id, NADIA, new Date(BORN)],
    );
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
    // Another account, years old, that names her passkey's id: it isn't theirs, so it never approves for them.
    const other: Account = { createdAt: BORN - 400 * 24 * HOUR, passkeys: ["phone"] };
    expect(await approvesAt(db, "user_other", other, BORN + HOUR, notify)).toBe(Number.POSITIVE_INFINITY);
    expect(await at(BORN + HOUR, "phone")).toBe(BORN);
  });

  it("writes no wait for a passkey taken out, or put back under its id, while the wait was being worked out", async () => {
    // Asked in her sign-up hour about a passkey added a moment later than that question.
    const asked = BORN + 10 * 60_000;
    await db.query(`update "approval_passkeys" set "createdAt" = $1 where "credentialId" = 'key'`, [
      new Date(asked + 1000),
    ]);
    expect(await at(asked, "key")).toBe(Number.POSITIVE_INFINITY);
    expect((await db.query(`select 1 from "passkey_waits"`)).rows).toHaveLength(0);
  });
});

/**
 * The three statements `approvesAt` runs, over a plain map: Postgres is too slow to walk every short history with.
 * The statements themselves are checked against Postgres above; this checks what the function does with them.
 */
function memory(recordMadeAt: number | undefined) {
  const waits = new Map<string, number>();
  const answer = (text: string, values: unknown[]): unknown[] => {
    const [user, passkey, date] = values;
    if (text.startsWith(`select "passkeyId"`))
      return [...waits]
        .filter(([key]) => key.startsWith(`${String(user)}/`))
        .map(([key, until]) => ({
          passkeyId: key.slice(String(user).length + 1),
          approvesAt: new Date(until),
        }));
    if (text.startsWith(`select "createdAt"`))
      return recordMadeAt === undefined ? [] : [{ createdAt: new Date(recordMadeAt) }];
    if (text.startsWith(`insert into "passkey_waits"`) && date instanceof Date) {
      // on conflict do nothing: the first date written stands.
      if (!waits.has(`${String(user)}/${String(passkey)}`))
        waits.set(`${String(user)}/${String(passkey)}`, date.getTime());
      return [];
    }
    throw new Error(`a statement this store doesn't know: ${text}`);
  };
  const store: Db = {
    // The rows are whatever shape the statement selects, which only the caller's type names.
    query: async <Row>(text: string, values: unknown[]) => ({ rows: answer(text, values) as Row[] }),
  };
  return { store, waits };
}

/** Fails with the history that broke a rule, built only then: there are too many to describe each as it passes. */
const must = (holds: boolean, say: () => string) => {
  if (!holds) throw new Error(`A rule of the wait broke in ${say()}`);
};

describe("the wait on a new passkey, over every short history", () => {
  const steps = [0, 30 * 60_000, 2 * HOUR, 73 * HOUR];
  // One passkey alone, then a second beside it, then the first alone again: "b" alone would only rename "a".
  const sets: readonly (readonly string[])[] = [[], ["a"], ["a", "b"]];
  /** Every action: how long later it is, which passkeys the account has, and whether the notice can be sent. */
  const actions = steps.flatMap((step) =>
    sets.flatMap((passkeys) => [true, false].map((mail) => ({ step, passkeys, mail }))),
  );
  /** Every history of three actions. */
  const histories = actions.flatMap((a) => actions.flatMap((b) => actions.map((c) => [a, b, c])));

  it("never lets a passkey approve before it has waited 72 hours from a notice, unless it was there at sign-up", async () => {
    let walked = 0;
    for (const accountAge of [0, 10 * 24 * HOUR])
      for (const recordAge of [undefined, 90 * 24 * HOUR]) {
        // How old the account is for the sign-up hour: as old as the record it took over, if it took one.
        const since = BORN - Math.max(accountAge, recordAge ?? 0);
        for (const history of histories) {
          walked++;
          const { store, waits } = memory(recordAge === undefined ? undefined : BORN - recordAge);
          const sent: number[] = [];
          /** When each passkey was first on the account, and whether that was its sign-up hour. */
          const first = new Map<string, number>();
          let now = BORN + 5 * 60_000;
          for (const { step, passkeys, mail } of history) {
            now += step;
            for (const id of passkeys) if (!first.has(id)) first.set(id, now);
            const before = new Map(waits);
            const told = sent.length;
            const result = await approvesAt(
              store,
              NADIA,
              { createdAt: BORN - accountAge, passkeys },
              now,
              async (until) => {
                if (!mail) throw new Error("no email");
                sent.push(until);
              },
            );
            const say = () => JSON.stringify({ accountAge, recordAge, history, now: now - BORN, result });

            // No passkey, no approving; any passkey, an answer.
            must((result === undefined) === (passkeys.length === 0), say);
            // A date, once written, never moves, and none is written for a passkey the account doesn't have.
            for (const [key, until] of before) must(waits.get(key) === until, say);
            for (const key of waits.keys()) must(first.has(key.split("/")[1] ?? "") === true, say);
            // Approving is open only when every passkey was there in the sign-up hour or has waited out 72 hours.
            if (result !== undefined && result <= now)
              for (const id of passkeys) {
                const seen = first.get(id) ?? now;
                must((seen - since <= SIGN_UP_MS || now >= seen + WAIT_MS) === true, say);
              }
            // A date after its own writing is a wait, and every wait was told to the address first, to the minute.
            for (const [key, until] of waits)
              if (!before.has(key) && until > now) must(sent.includes(until), say);
            // A notice goes out only for a passkey new to the record, and never in the sign-up hour.
            if (sent.length > told) {
              must(passkeys.some((id) => !before.has(`${NADIA}/${id}`)) === true, say);
              must(now - since > SIGN_UP_MS === true, say);
            }
            // No end to the wait exactly when a new passkey's notice couldn't be sent, and then nothing is written.
            const untold =
              passkeys.some((id) => !before.has(`${NADIA}/${id}`)) && now - since > SIGN_UP_MS && !mail;
            must((result === Number.POSITIVE_INFINITY) === untold, say);
            if (untold) must(waits.size === before.size, say);
          }
        }
      }
    expect(walked).toBe(4 * actions.length ** 3);
  });
});
