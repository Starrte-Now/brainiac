import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

import { isTestFile } from "./test-file.ts";

function awaits(node: ESTree.Node | null | undefined): boolean {
  if (!node || typeof node !== "object") return false;
  if (node.type === "AwaitExpression") return true;
  if (
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionDeclaration"
  )
    return false;
  return Object.entries(node).some(
    ([key, value]) =>
      key !== "parent" &&
      (Array.isArray(value)
        ? value.some((item) => isNode(item) && awaits(item))
        : isNode(value) && awaits(value)),
  );
}

const isNode = (value: unknown): value is ESTree.Node =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow `while`, `do ... while` and `for (;;)` loops that await, in tests." },
  },
  create(context) {
    if (!isTestFile(context.filename)) return {};
    const report = (node: ESTree.Node) =>
      context.report({
        node,
        message: "A loop that awaits until something is true is a poll: await the thing.",
      });
    return {
      WhileStatement(node) {
        if (awaits(node.body) || awaits(node.test)) report(node);
      },
      DoWhileStatement(node) {
        if (awaits(node.body) || awaits(node.test)) report(node);
      },
      ForStatement(node) {
        if (!node.update && (awaits(node.body) || awaits(node.test))) report(node);
      },
    };
  },
});
