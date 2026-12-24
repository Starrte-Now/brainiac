import { describe, expect, it } from "vite-plus/test";

import { refusal } from "./stage.ts";

describe("which stage may run where", () => {
  it("lets prod run only in CI, with prod's secrets", () => {
    expect(refusal({ stage: "prod", doppler: "prd", ci: true })).toBeUndefined();
    expect(refusal({ stage: "prod", doppler: "prd", ci: false })).toMatch(/only from CI/);
    expect(refusal({ stage: "prod", doppler: "dev", ci: true })).toMatch(/can't run/);
  });

  it("never gives another stage prod's secrets", () => {
    expect(refusal({ stage: "pr-12", doppler: "prd", ci: true })).toMatch(/can't run/);
    expect(refusal({ stage: "dev_sam", doppler: "dev", ci: false })).toBeUndefined();
  });
});
