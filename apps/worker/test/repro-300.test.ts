// Repro for #300: nothing measures what a user waits for. Passes on main because it asserts today's behaviour.
// Search telemetry (telemetry.ts LAYOUT) is the only Analytics Engine layout with durations, and it has two: the
// Workers AI question embedding (`embedMs`, timed inside the DO) and the gap between a search and the agent's next
// call (`followUp.ms`, agent think time). No point kind covers a whole tool call, a fresh session's first context or
// an edit reaching a second client. Once #300 ships, this test fails and should be replaced by the real ones.
import { describe, expect, it } from "vite-plus/test";

import { LAYOUT } from "../src/telemetry.ts";

describe("#300 latency telemetry", () => {
  it("has only search, cost and follow-up points", () => {
    expect(Object.keys(LAYOUT).toSorted()).toEqual(["cost", "followUp", "search"]);
  });

  it("times only the question's embedding and the agent's pause, never a call end to end", () => {
    const durations = Object.entries(LAYOUT).flatMap(([kind, layout]) =>
      layout.doubles.filter((name) => /ms$/i.test(name)).map((name) => `${kind}.${name}`),
    );
    expect(durations).toEqual(["search.embedMs", "followUp.ms"]);
  });
});
