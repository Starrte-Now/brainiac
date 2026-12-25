import type { Item } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { aboutOf, focusOf, glance, isYear, shortDetail } from "./glance.ts";

it("writes a band with its decimal and a whole score without one", () => {
  expect(glance("ielts-academic · 8.0 · 2026-11-02").value).toBe("8.0");
  expect(glance("toefl-ibt · 104.0 · 2026-01-18").value).toBe("104");
});

describe("glance", () => {
  it("lifts the score out of a headline", () => {
    expect(glance("ielts-academic · 8.0 · 2026-11-02 · expires 2028-11")).toEqual({
      name: "ielts-academic",
      value: "8.0",
      detail: "2026-11-02 · expires 2028-11",
    });
    expect(glance("BSc CSE · Northvale · CGPA 3.71")).toEqual({
      name: "BSc CSE",
      value: "3.71",
      detail: "Northvale",
    });
  });
  it("never takes a date or an author's place for the value", () => {
    expect(glance("Bachelor transcript · transcript · issued 2025-07-10").value).toBeUndefined();
    expect(glance("Swahili NER · author 1").value).toBeUndefined();
    expect(glance("LinkedIn")).toEqual({ name: "LinkedIn", detail: "" });
  });
});

it("says a detail in the words a list has room for", () => {
  expect(shortDetail("author 2")).toBe("2nd author");
  expect(shortDetail("author 11")).toBe("11th author");
  expect(shortDetail("2023 International Conference on Machine Learning (NCIM) · author 1")).toBe(
    "NCIM · 1st author",
  );
  expect(shortDetail("Northvale (NVU) · 2026-11-02")).toBe("Northvale (NVU) · 2026-11-02");
});

it("knows a year from a score", () => {
  expect(["2023", "1998"].every(isYear)).toBe(true);
  expect(["104", "3.71", "2400", "20235"].some(isYear)).toBe(false);
});

describe("focusOf", () => {
  const item: Item = {
    noteId: "01M6AFACT0PIAN0GRADE8NNNNN",
    path: "facts/tests/ielts.md",
    type: "TestScore",
    headline: "ielts",
    mark: "unproven",
    checks: [],
    verified: [],
    bodyVerified: false,
    usedBy: [],
    superseded: false,
    aside: "",
  };
  const data = { type: "TestScore", date: "2026-11-02", overall: 8.5, writing: 7 };
  const fields = ["date", "overall", "writing"];
  it("is the score when no check names a field", () => {
    expect(focusOf(item, data, fields)?.field).toBe("overall");
  });
  it("is the field a check is about", () => {
    const wrong: Item["checks"][number] = {
      noteId: item.noteId,
      detector: "document",
      field: "writing",
      evidence: "the report says 7.5",
      related: [],
    };
    expect(focusOf({ ...item, checks: [wrong] }, data, fields)?.field).toBe("writing");
  });
  it("writes the number the way the type's headline does", () => {
    const band = { ...item, headline: "ielts-academic · 8.0 · 2026-11-02" };
    expect(focusOf(band, { type: "TestScore", overall: 8 }, ["overall"])?.value).toBe("8.0");
    expect(focusOf(band, { type: "TestScore", overall: 7 }, ["overall"])?.value).toBe("7");
  });
  it("is nothing for a note with no short value", () => {
    expect(focusOf(item, { type: "Role", org: "Acme Robotics" }, ["org"])).toBeUndefined();
    expect(focusOf(item, { type: "Paper", position: 1 }, ["position"])).toBeUndefined();
  });
});

it("says what a note is about once, without its title again", () => {
  expect(aboutOf({ title: "BusKoi", description: "BusKoi: offline timetables", role: "Lead" })).toBe(
    "Offline timetables",
  );
  expect(aboutOf({ title: "BusKoi", description: " ", role: "Lead" })).toBe("Lead");
  expect(aboutOf({ title: "BusKoi" })).toBeUndefined();
});
