import { describe } from "vite-plus/test";

import { ruleHarness } from "../test/harness.ts";

const rule = ruleHarness("session-only-record-methods");

describe("brainiac/session-only-record-methods", () => {
  rule.valid("the site's session route", `await record.approve(plan, signed);`, "apps/worker/src/site.ts");
  rule.valid("the record itself", `return this.approve(items, signed);`, "apps/worker/src/base.ts");
  rule.valid(
    "a test setting up a case",
    `await record.approve(plan, signed);`,
    "apps/worker/test/approvals.test.ts",
  );
  rule.valid("a shared case file", `await base.approveWaiting(id, signed);`, "apps/cli/test/cases.ts");
  rule.valid("another method", `await record.pending();`, "apps/worker/src/index.ts");
  rule.invalid("an MCP route approving", `await record.approve(plan, signed);`, "apps/worker/src/index.ts");
  rule.invalid(
    "a dev route opening a review",
    `await stub.openReview(nonce, signed, who);`,
    "apps/worker/src/dev.ts",
  );
  rule.invalid("the CLI declining", `await client.declineApproval(id);`, "apps/cli/src/commands.ts");
});
