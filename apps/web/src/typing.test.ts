import { expect, it } from "vite-plus/test";

import { must } from "@kipi/core";

import { choicesOf, kindsToType, typedNote } from "./typing.ts";

const ID = "01M6TYPED0000000000000000A";
const kind = (type: string) =>
  must(
    kindsToType(null).find((one) => one.type === type),
    type,
  );
const typed = (type: string, given: Readonly<Record<string, string>>) =>
  typedNote(null, kind(type), given, ID);

it("names a score by its test and month, and takes a comma for a point", () => {
  expect(typed("TestScore", { test: "ielts-academic", overall: " 8,5 ", date: "2026-11-02" })).toEqual({
    type: "TestScore",
    fields: {
      test: "ielts-academic",
      overall: 8.5,
      date: "2026-11-02",
      title: "IELTS Academic, November 2026",
    },
    text: "",
  });
});

it("leaves out what wasn't answered, and says a job with no end goes on", () => {
  const job = { title: "Research assistant", org: "Northvale University", start: "2025-09" };
  expect(typed("Role", { ...job, end: "" })).toEqual({
    type: "Role",
    fields: { ...job, current: true },
    text: "",
  });
  expect(typed("Role", { ...job, end: "2026-06" })).not.toHaveProperty("fields.current");
});

it("says which answer is missing or wrong, by the name on the page", () => {
  const score = { test: "gre", overall: "328", date: "2026-12-12" };
  expect(typed("TestScore", { ...score, overall: "" })).toEqual({
    field: "overall",
    problem: "Fill in “Score” first.",
  });
  expect(typed("TestScore", { ...score, overall: "high" })).toMatchObject({ field: "overall" });
  expect(typed("TestScore", { ...score, date: "2026-02-30" })).toMatchObject({ field: "date" });
  expect(typed("Application", { title: "TUM", kind: "university", deadline: "2027-05" })).toMatchObject({
    field: "deadline",
  });
});

it("keeps words that aren't a field under the note", () => {
  expect(typed("Fact", { title: "Swimming certificate", text: "400 metres" })).toEqual({
    type: "Fact",
    fields: { title: "Swimming certificate" },
    text: "400 metres",
  });
});

it("offers an award only to a record that has learned what one is", () => {
  const award = { version: 1, fields: { issuer: { kind: "text" as const } } };
  const offered = (types: Readonly<Record<string, typeof award>>) =>
    kindsToType({ schema_version: 1, types }).some(({ type }) => type === "Award");
  expect(offered({})).toBe(false);
  expect(offered({ Award: award })).toBe(true);
});

it("has choices for every question that offers them", () => {
  const without = kindsToType(null).flatMap(({ type, asks }) =>
    asks.filter(({ name, as }) => as === "choice" && choicesOf(null, type, name).length === 0),
  );
  expect(without).toEqual([]);
});
