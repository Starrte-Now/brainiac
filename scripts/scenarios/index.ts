import accountPhone from "./account-phone.ts";
import reviewConflict from "./review-conflict.ts";
import agentApproval from "./agent-approval.ts";
import agentLevel from "./agent-level.ts";
import agentProposal, { firstProject, projectProposal } from "./agent-proposal.ts";
import company from "./company.ts";
import connectAgent from "./connect-agent.ts";
import diary from "./diary.ts";
import disconnectApp from "./disconnect-app.ts";
import editNote from "./edit-note.ts";
import filesHome from "./files-home.ts";
import keyboard from "./keyboard.ts";
import loosenNote from "./loosen-note.ts";
import manyFiles from "./many-files.ts";
import needsYou from "./needs-you.ts";
import passkeyApproval from "./passkey-approval.ts";
import questionsHidden from "./questions-hidden.ts";
import reviewBody from "./review-body.ts";
import reviewChecked from "./review-checked.ts";
import reviewUnchecked from "./review-unchecked.ts";
import type { Scenario } from "./scenario.ts";
import sampleFiles from "./sample-files.ts";
import seededRecord from "./seeded-record.ts";
import signInAddress from "./sign-in-address.ts";
import typeIn from "./type-in.ts";
import uploadHandoff from "./upload-handoff.ts";

export const SCENARIOS = {
  "account-phone": accountPhone,
  "agent-approval": agentApproval,
  "agent-level": agentLevel,
  "agent-proposal": agentProposal,
  "first-project": firstProject,
  "project-proposal": projectProposal,
  company,
  "connect-agent": connectAgent,
  diary,
  "disconnect-app": disconnectApp,
  "edit-note": editNote,
  "files-home": filesHome,
  keyboard,
  "loosen-note": loosenNote,
  "many-files": manyFiles,
  "needs-you": needsYou,
  "passkey-approval": passkeyApproval,
  "questions-hidden": questionsHidden,
  "review-body": reviewBody,
  "review-conflict": reviewConflict,
  "review-checked": reviewChecked,
  "review-unchecked": reviewUnchecked,
  "sample-files": sampleFiles,
  "seeded-record": seededRecord,
  "sign-in-address": signInAddress,
  "type-in": typeIn,
  "upload-handoff": uploadHandoff,
} satisfies Record<string, Scenario>;
