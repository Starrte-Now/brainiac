import agentProposal from "./agent-proposal.ts";
import passkeyApproval from "./passkey-approval.ts";
import type { Scenario } from "./scenario.ts";
import seededRecord from "./seeded-record.ts";

/** Every scenario by the name `vp run e2e --scenario` and `vp run scenarios:prove` take. Add a new one here. */
export const SCENARIOS = {
  "agent-proposal": agentProposal,
  "passkey-approval": passkeyApproval,
  "seeded-record": seededRecord,
} satisfies Record<string, Scenario>;
