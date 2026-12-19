import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

// `.repos/` holds library source checked out for reading (`vp run repos:sync`). It isn't installed, versioned or
// shipped, so code that imports from it works on one machine and nowhere else.
const REFERENCE = /(^|[\\/])\.repos([\\/]|$)/;

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow importing from the read-only reference repos in .repos/." },
  },
  create(context) {
    const check = (node: ESTree.Node, source: ESTree.Node | null | undefined) => {
      if (source?.type !== "Literal" || typeof source.value !== "string") return;
      if (!REFERENCE.test(source.value)) return;
      context.report({
        node,
        message: ".repos/ is reference source, never a dependency. Import the installed package instead.",
      });
    };
    return {
      ImportDeclaration: (node) => check(node, node.source),
      ExportAllDeclaration: (node) => check(node, node.source),
      ExportNamedDeclaration: (node) => check(node, node.source),
      ImportExpression: (node) => check(node, node.source),
    };
  },
});
