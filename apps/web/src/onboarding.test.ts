import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { save, savedFor, stepsOf } from "./onboarding.ts";

const done = (input: Parameters<typeof stepsOf>[0]) =>
  stepsOf(input)
    .filter((step) => step.done)
    .map((step) => step.id);

it("requires a checked project and the person's judgment on that revision", () => {
  const activity = { connected: true, project: { id: "project", rev: 2 }, observed: true };
  const saved = { confirmed: "project@2" };
  expect(done({ activity, checked: true, saved: {} })).toEqual(["connect", "add", "check"]);
  expect(done({ activity, checked: true, saved })).toContain("reuse");
  expect(done({ activity: { ...activity, observed: false }, checked: true, saved })).not.toContain("reuse");
  expect(done({ activity, checked: false, saved })).not.toContain("reuse");
  expect(done({ activity: { ...activity, connected: false }, checked: true, saved })).not.toContain("reuse");
  expect(
    done({ activity: { ...activity, project: { id: "project", rev: 3 } }, checked: true, saved }),
  ).not.toContain("reuse");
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

  it("ignores old connection ticks and separates accounts", () => {
    const store = storage();
    vi.stubGlobal("localStorage", store);
    store.setItem("brainiac:onboarding:ada", JSON.stringify({ ticked: ["connect"] }));
    const connect = stepsOf({ saved: savedFor("ada"), checked: false }).find((step) => step.id === "connect");
    expect(connect).toMatchObject({ done: false, tickable: false });
    save((s) => ({ ...s, hidden: true }), "ada");
    expect(savedFor("ada").hidden).toBe(true);
    expect(savedFor("grace")).toEqual({});
  });

  it("still works for this visit when storage throws", () => {
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
    save((s) => ({ ...s, confirmed: "project@2" }), "lin");
    expect(savedFor("lin").confirmed).toBe("project@2");
  });
});
