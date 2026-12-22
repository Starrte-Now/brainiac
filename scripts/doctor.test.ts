import { expect, it } from "vite-plus/test";

import { waitForWorker } from "./doctor.ts";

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
