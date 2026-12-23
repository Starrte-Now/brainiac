import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import { parseNote, patch } from "@kipi/core";

import { listNotes, mutate, writeDiary } from "../src/index.ts";
import type { Context, Sql } from "../src/index.ts";
import type { Case } from "./cases.ts";
import { as, connection, record } from "./tool-cases.ts";

let clock = Date.UTC(2026, 11, 23, 9);
/** The person, a minute later each time, so notes made one after another sort that way. */
const person = (): Context => ({ actor: "human", now: (clock += 60_000) });
const DAY = "2026-12-23";
const write = (sql: Sql, text: string, date = DAY) => {
  const written = writeDiary(sql, { date, text }, person());
  ok("noteId" in written, JSON.stringify(written));
  return written.noteId;
};
const days = (sql: Sql) =>
  listNotes(sql, { type: "Diary" })
    .filter((note) => note.deletedAt === null)
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));

export const dayCases: Record<string, Case> = {
  "a day's lines are kept word for word in one sensitive note": (sql, fixtures) => {
    record(sql, fixtures);
    const id = write(sql, "  Booked the GRE.\r\n\r\n\r\nNeed the passport.  ");
    equal(write(sql, "# Not a heading, a thought: --- and more"), id);
    const [note, ...rest] = days(sql);
    same(rest, []);
    ok(note);
    same([note.path, note.class, note.title], ["diary/2026-12-23.md", "sensitive", "23 December 2026"]);
    equal(
      parseNote(note.raw).body,
      "Booked the GRE.\nNeed the passport.\n\n# Not a heading, a thought: --- and more\n",
    );
    write(sql, "Another day.", "2026-12-22");
    equal(days(sql).length, 2);
  },
  "what's written after an agent went through a day starts a note of its own": (sql, fixtures) => {
    record(sql, fixtures);
    const first = write(sql, "Booked the GRE.");
    const [note] = days(sql);
    ok(note);
    const raw = patch(note.raw, [{ op: "set", path: ["took"], value: [] }]);
    equal(mutate(sql, { op: "put", noteId: first, baseRev: note.rev, raw }, person()).status, "applied");
    const second = write(sql, "And paid for it.");
    ok(second !== first);
    equal(write(sql, "Then slept."), second);
    same(
      days(sql).map((day) => parseNote(day.raw).body),
      ["Booked the GRE.\n", "And paid for it.\n\nThen slept.\n"],
    );
  },
  "nothing is added to a day that was opened to more agents": (sql, fixtures) => {
    record(sql, fixtures);
    const first = write(sql, "Told a friend.");
    sql.all("UPDATE notes SET class = 'normal' WHERE id = ?", first);
    const second = write(sql, "The private part.");
    ok(second !== first);
    equal(days(sql).find(({ id }) => id === second)?.class, "sensitive");
  },
  "only the person writes in the diary, about a real day, and something": (sql, fixtures) => {
    record(sql, fixtures);
    const agent = as(connection(sql, { level: "write", sensitive: true }));
    ok("status" in writeDiary(sql, { date: DAY, text: "Hello" }, agent));
    for (const [date, text] of [
      [DAY, " \n "],
      ["2026-02-30", "Hello"],
      ["2026-12", "Hello"],
      [DAY, "x".repeat(10_001)],
    ] as const)
      ok("error" in writeDiary(sql, { date, text }, person()), `${date} ${text.length}`);
    same(days(sql), []);
  },
};
