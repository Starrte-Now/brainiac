// Repro for #290: agents may save only on request, and no eval case covers an offer to save.
// The first and last tests assert the wanted behaviour, so they fail on main. The middle one passes and records
// where the "Only on request" rule lives today: describe's guide, not the update tool's description.
import { describe, expect, it } from "vite-plus/test";

import { callTool, TOOLS } from "../../packages/base/src/index.ts";
import { connection, fixtureRecord, PERSON, SKILL } from "../shared/world.ts";
import { CASES } from "./cases.ts";

const guideOf = () => {
  const { sql } = fixtureRecord();
  const answer = callTool(
    sql,
    "describe",
    {},
    { ...PERSON, connection: connection(sql, "propose", false).connection },
  );
  if (!answer.ok) throw new Error(answer.error);
  const { guide } = answer.value as { guide: ReadonlyArray<string> };
  return guide;
};

describe("#290 offer to save", () => {
  it("the skill allows an offer to save, not only a save on request", () => {
    expect(SKILL).not.toMatch(/Only save on request/);
  });

  it("the rule sits in describe's guide every client gets, not in the update tool's description", () => {
    expect(guideOf().some((line) => line.startsWith("Only on request, save progress"))).toBe(true);
    expect(TOOLS.update.description).not.toMatch(/on request/i);
  });

  it("the mcp-tool-use eval has a case where the agent offers to save without being asked", () => {
    const offers = CASES.filter((c) => /offer|suggest|remember/i.test(`${c.id} ${c.source}`));
    expect(offers.map((c) => c.id)).not.toEqual([]);
  });
});
