import { describe, expect, it } from "vite-plus/test";

import { FACTS, find } from "./facts.ts";

const names = (query: string) => find(query, FACTS.length).map((fact) => fact.id);

describe("find", () => {
  it("shows nothing until something is typed", () => {
    expect(names("  ")).toEqual([]);
  });
  it("finds a fact by the words a form would use", () => {
    expect(names("grade")).toEqual(["cgpa"]);
    expect(names("Deadline")).toEqual(["deadline"]);
  });
  it("needs every word to match", () => {
    expect(names("ielts writing")).toEqual(["writing"]);
    expect(names("ielts passport")).toEqual([]);
  });
});
