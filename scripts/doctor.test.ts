import { describe, expect, it } from "vite-plus/test";

import { portalResult, waitForWorker } from "./doctor.ts";

const fast = { burst: 2, clean: 3, everyMs: 0 };

it("waits for a stage until no request misses, not for its first answer", async () => {
  // A miss in the second and fourth bursts, as while a first deploy reaches Cloudflare's servers.
  const answers = [true, true, true, false, true, true, false, true];
  let asked = 0;
  expect(
    await waitForWorker("https://stage.example", { ...fast, ask: async () => answers[asked++] ?? true }),
  ).toBe(true);
  expect(asked).toBe(answers.length + fast.burst * fast.clean);
});

it("gives up on a stage that keeps missing", async () => {
  let asked = 0;
  const ask = async () => asked++ % 4 !== 0;
  expect(await waitForWorker("https://stage.example", { ...fast, tries: 10, ask })).toBe(false);
});

const HOST = "accounts.kipi.example";

describe("the passkey sign-in check", () => {
  it("passes once the portal is gone, or is hidden and the stage says it is off", () => {
    expect(portalResult(HOST, "off", undefined)).toBe(true);
    expect(portalResult(HOST, "challenged", true)).toBe(true);
  });

  it("tells a hidden portal from one that is on, and never takes the stage's word over a live page", () => {
    expect(portalResult(HOST, "challenged", false)).toMatchObject({
      fix: expect.stringMatching(/^Can't tell/),
    });
    expect(portalResult(HOST, "on", true)).toMatchObject({ fix: expect.stringContaining("is on at") });
  });
});
