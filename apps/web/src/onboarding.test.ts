import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { save, savedFor, stepsOf, tick } from "./onboarding.ts";

const done = (input: Parameters<typeof stepsOf>[0]) =>
  stepsOf(input)
    .filter((step) => step.done)
    .map((step) => step.id);

describe("stepsOf", () => {
  it("is done only from the record's counts, the finished tour and the person's ticks", () => {
    expect(done({ items: 0, files: 0, checked: 0, saved: { ticked: [] } })).toEqual([]);
    expect(done({ items: 0, files: 1, checked: 0, saved: { ticked: [] } })).toEqual(["add"]);
    expect(done({ items: 3, files: 0, checked: 1, saved: { tour: "skipped", ticked: ["laptop"] } })).toEqual([
      "add",
      "check",
      "laptop",
    ]);
    expect(done({ items: 0, files: 0, checked: 0, saved: { tour: "done", ticked: ["connect"] } })).toEqual([
      "tour",
      "connect",
    ]);
  });

  it("lets the person tick only what the site can't see", () => {
    const steps = stepsOf({ items: 0, files: 0, checked: 0, saved: { ticked: [] } });
    expect(steps.filter((step) => step.tickable).map((step) => step.id)).toEqual(["connect", "laptop"]);
  });
});

const storage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};

const fail = () => {
  throw new Error("blocked");
};

describe("the per-device store", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps each signed-in person's onboarding apart, and unticks", () => {
    vi.stubGlobal("localStorage", storage());
    tick("connect", true, "ada");
    save((saved) => ({ ...saved, hidden: true }), "ada");
    expect(savedFor("ada")).toEqual({ hidden: true, dismissed: false, ticked: ["connect"] });
    expect(savedFor("grace")).toEqual({ ticked: [] });
    tick("connect", false, "ada");
    expect(savedFor("ada").ticked).toEqual([]);
  });

  it("still works for this visit when storage throws", () => {
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
    expect(savedFor("lin")).toEqual({ ticked: [] });
    tick("laptop", true, "lin");
    expect(savedFor("lin").ticked).toEqual(["laptop"]);
  });
});
