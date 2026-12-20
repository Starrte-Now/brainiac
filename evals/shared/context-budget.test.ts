import { expect, it } from "vite-plus/test";

import { toolTexts } from "./cli.ts";
import { SKILL } from "./world.ts";

it("matches the measured context", async () => {
  const parts: Record<string, number> = Object.fromEntries(
    Object.entries({ ...toolTexts(), "SKILL.md": SKILL })
      .map(([part, text]) => [part, text.length] as const)
      .toSorted(([a], [b]) => a.localeCompare(b)),
  );
  const total = Object.values(parts).reduce((sum, chars) => sum + chars, 0);
  await expect(`${JSON.stringify({ total, parts }, null, 2)}\n`).toMatchFileSnapshot(
    "../context-budget.json",
  );
});
