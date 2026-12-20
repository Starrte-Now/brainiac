import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { isTestFile } from "./test-file.ts";

// The record methods that decide an approval or open a review session. The person decides these, so only the
// site's session route (site.ts) calls them, after checking the session and the passkey (docs/internals/07_security.md, "Approvals").
const SESSION_ONLY = new Set([
  "approve",
  "approveWaiting",
  "declineApproval",
  "pendingApprovals",
  "startReview",
  "openReview",
]);

// site.ts is the route; base.ts is the Durable Object that defines them and calls one from another.
const ALLOWED = /(^|[\\/])apps[\\/]worker[\\/]src[\\/](site|base)\.ts$/;

const calledName = (callee: ESTree.Node) =>
  callee.type === "MemberExpression" && callee.property.type === "Identifier"
    ? callee.property.name
    : undefined;

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Only the site's session route may decide approvals or open a review session." },
  },
  create(context) {
    // Tests set up approvals directly, in test files and in the case files under a test/ folder.
    if (
      ALLOWED.test(context.filename) ||
      isTestFile(context.filename) ||
      /[\\/]test[\\/]/.test(context.filename)
    )
      return {};
    return {
      CallExpression(node) {
        const name = calledName(node.callee);
        if (!name || !SESSION_ONLY.has(name)) return;
        context.report({
          node,
          message: `${name}() decides for the person. Call it only from the site's session route (apps/worker/src/site.ts), after its session and passkey checks.`,
        });
      },
    };
  },
});
