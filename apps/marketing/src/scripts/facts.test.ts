import { describe, expect, it } from "vite-plus/test";

import { FACTS, find } from "./facts.ts";

const names = (query: string) => find(query, FACTS.length).map((fact) => fact.id);

describe("find", () => {
  it("shows nothing until something is typed", () => {
    expect(names("  ")).toEqual([]);
  });
  it("finds a note by a word that isn't in its name", () => {
    expect(find("guarantee", 1)[0]?.name).toBe("Laptop warranty");
  });
  it("finds something for every word the page offers", () => {
    for (const word of ["warranty", "launch", "agency", "ielts", "passport"])
      expect(names(word)).not.toEqual([]);
  });
  it("needs every word to match", () => {
    expect(names("warranty")).not.toEqual([]);
    expect(names("warranty passport")).toEqual([]);
  });
});
