import { isPlanItem } from "@kipi/core";
import { type } from "arktype";

export const Items = type("unknown").narrow(isPlanItem).array();
export const Plan = type({ needsApproval: "true", planHash: "string", items: Items });
export const Approved = type({ approvalId: "string" });
export const Challenge = type({ challenge: "string" });
export const Uploaded = type({ file: { sha256: "string" }, "sidecar?": "string" });
export const Token = type({ url: "string" });
