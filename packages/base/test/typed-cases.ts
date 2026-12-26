import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import { parseNote } from "@kipi/core";

import { getNote, keepTyped, listNotes, migrate } from "../src/index.ts";
import type { Context, Sql, TypedNote } from "../src/index.ts";
import type { Case } from "./cases.ts";
import { as, connection, record } from "./tool-cases.ts";

const person = (): Context => ({ actor: "human", now: Date.UTC(2026, 11, 26, 9) });
const ID = "01M6TYPED0000000000000000A";
const SCORE: TypedNote = {
  id: ID,
  type: "TestScore",
  fields: { title: "GRE, December 2026", test: "gre", overall: 328, date: "2026-12-12" },
  text: "",
};
const count = (sql: Sql) => listNotes(sql).length;

export const typedCases: Record<string, Case> = {
  "a typed score is kept in its folder, sensitive and unchecked, and once however often it's sent": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const before = count(sql);
    same(keepTyped(sql, SCORE, person()), { noteId: ID });
    same(keepTyped(sql, SCORE, person()), { noteId: ID });
    equal(count(sql), before + 1);
    const note = getNote(sql, ID);
    ok(note);
    same([note.path, note.class], ["facts/tests/gre-december-2026.md", "sensitive"]);
    same(parseNote(note.raw).data, { id: ID, type: "TestScore", ...SCORE.fields });
  },
  "a second note with the same name gets a place of its own, and what was typed under it is kept": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const fact = { type: "Fact", fields: { title: "Swimming certificate" }, text: "  400 metres.\n" };
    for (const id of [ID, "01M6TYPED0000000000000000B"])
      same(keepTyped(sql, { ...fact, id }, person()), { noteId: id });
    const [first, second] = [getNote(sql, ID), getNote(sql, "01M6TYPED0000000000000000B")];
    ok(first && second && first.path !== second.path);
    equal(parseNote(second.raw).body, "400 metres.\n");
  },
  "a passport's note is private in a record that hasn't learned the type, and in one that has": (
    sql,
    fixtures,
  ) => {
    const passport = {
      id: ID,
      type: "IdDocument",
      fields: { title: "Passport, UTO", kind: "passport", issuer: "UTO", number: "secret:passport.uto" },
      text: "",
    };
    migrate(sql);
    same(keepTyped(sql, passport, person()), { noteId: ID });
    const alone = getNote(sql, ID);
    same([alone?.path, alone?.class], ["identity/passport-uto.md", "sensitive"]);
    record(sql, fixtures);
    const other = { ...passport, id: "01M6TYPED0000000000000000C" };
    same(keepTyped(sql, other, person()), { noteId: other.id });
    equal(getNote(sql, other.id)?.class, "sensitive");
  },
  "only the person types here, and never what the record sets itself": (sql, fixtures) => {
    record(sql, fixtures);
    const before = count(sql);
    ok("status" in keepTyped(sql, SCORE, as(connection(sql, { level: "write", sensitive: true }))));
    const { title: _title, ...unnamed } = SCORE.fields;
    for (const wrong of [
      { ...SCORE, id: "not-an-id" },
      { ...SCORE, type: "Nothing" },
      { ...SCORE, fields: unnamed },
      { ...SCORE, fields: { ...SCORE.fields, overall: "high" } },
      { ...SCORE, fields: { ...SCORE.fields, verified: { by: "human", fields: ["overall"] } } },
    ])
      ok("error" in keepTyped(sql, wrong, person()), JSON.stringify(wrong));
    equal(count(sql), before);
  },
};
