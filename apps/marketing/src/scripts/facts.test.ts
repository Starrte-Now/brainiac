import { describe, expect, it } from "vite-plus/test";

import { FACTS, find } from "./facts.ts";

const names = (query: string) => find(query, FACTS.length).map((fact) => fact.id);

describe("find", () => {
  it("shows nothing until something is typed", () => {
    expect(names("  ")).toEqual([]);
  });
  it("finds the project first by its name", () => {
    expect(find("Harbour", 1)[0]?.name).toBe("Harbour, what's next");
  });
  it("finds something for every word the page offers", () => {
    for (const word of ["fridge", "sqlite", "passport", "emails", "harbour"])
      expect(names(word)).not.toEqual([]);
  });
  it("needs every word to match", () => {
    expect(names("fridge")).not.toEqual([]);
    expect(names("fridge passport")).toEqual([]);
  });
});
