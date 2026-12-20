import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { isTestFile } from "./test-file.ts";

const WAITS = new Set(["setTimeout", "setInterval", "sleep", "waitForTimeout"]);

function calleeName(callee: ESTree.Node): string | undefined {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && callee.property.type === "Identifier")
    return callee.property.name;
  return undefined;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow sleeps, frame waits and wall-clock timing in tests." },
  },
  create(context) {
    if (!isTestFile(context.filename)) return {};
    return {
      Identifier(node) {
        if (node.name === "requestAnimationFrame")
          context.report({ node, message: "Waiting for a frame: assert on the state the frame shows." });
      },
      CallExpression(node) {
        const name = calleeName(node.callee);
        const timed =
          node.callee.type === "MemberExpression" &&
          node.callee.object.type === "Identifier" &&
          node.callee.object.name === "performance" &&
          name === "now";
        if (timed)
          context.report({ node, message: "Assert on events and counts, not on how long something took." });
        else if (name && WAITS.has(name))
          context.report({
            node,
            message: `${name}() makes the test wait: await the event itself, or advance fake timers.`,
          });
        else if (
          name === "addEventListener" &&
          node.arguments[0]?.type === "Literal" &&
          (node.arguments[0].value === "transitionend" || node.arguments[0].value === "animationend")
        )
          context.report({ node, message: "Waiting for an animation to end: assert on the state it shows." });
      },
    };
  },
});
