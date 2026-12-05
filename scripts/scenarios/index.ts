import agentApproval from "./agent-approval.ts";
import agentProposal from "./agent-proposal.ts";
import connectAgent from "./connect-agent.ts";
import disconnectApp from "./disconnect-app.ts";
import passkeyApproval from "./passkey-approval.ts";
import reviewBody from "./review-body.ts";
import reviewUnchecked from "./review-unchecked.ts";
import type { Scenario } from "./scenario.ts";
import seededRecord from "./seeded-record.ts";
import signInAddress from "./sign-in-address.ts";
import uploadHandoff from "./upload-handoff.ts";

/** Every scenario by the name `vp run e2e --scenario` and `vp run scenarios:prove` take. Add a new one here. */
export const SCENARIOS = {
  "agent-approval": agentApproval,
  "agent-proposal": agentProposal,
  "connect-agent": connectAgent,
  "disconnect-app": disconnectApp,
  "passkey-approval": passkeyApproval,
  "review-body": reviewBody,
  "review-unchecked": reviewUnchecked,
  "seeded-record": seededRecord,
  "sign-in-address": signInAddress,
  "upload-handoff": uploadHandoff,
} satisfies Record<string, Scenario>;
