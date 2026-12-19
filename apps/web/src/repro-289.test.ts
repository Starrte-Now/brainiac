// Repro for #289: "Connect an agent" is done by the person's own tick, not by a successful client call.
// These assert the wanted behaviour, so they fail on main.
import { describe, expect, it } from "vite-plus/test";

import { stepsOf } from "./onboarding.ts";

const connectOf = (input: Parameters<typeof stepsOf>[0]) =>
  stepsOf(input).find((step) => step.id === "connect");

describe("#289 connect step", () => {
  it("is not done from a hand tick when no client has called the record", () => {
    // The only input is what this device saved. Nothing about connections or audited client calls reaches stepsOf.
    const connect = connectOf({ items: 0, files: 0, checked: 0, saved: { ticked: ["connect"] } });
    expect(connect?.done).toBe(false);
  });

  it("is not a step the person ticks by hand", () => {
    const connect = connectOf({ items: 0, files: 0, checked: 0, saved: { ticked: [] } });
    expect(connect?.tickable).toBe(false);
  });
});
