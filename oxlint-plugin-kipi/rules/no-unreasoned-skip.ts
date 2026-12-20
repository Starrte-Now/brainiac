import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const SKIPPING = new Set(["skip", "todo", "fails", "skipIf", "runIf"]);
const RUNNERS = new Set(["it", "test", "describe"]);
const QUARANTINE = /^\s*quarantine: #\d+ \S/;

function chain(callee: ESTree.Node): [string, Array<string>] | undefined {
  const props: Array<string> = [];
  let node = callee;
  while (node.type === "MemberExpression") {
    if (node.property.type !== "Identifier") return undefined;
    props.unshift(node.property.name);
    node = node.object;
  }
  return node.type === "Identifier" && props.length ? [node.name, props] : undefined;
}

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Require a `// quarantine: #<issue> <why>` comment above skipped tests." },
  },
  create(context) {
    return {
      CallExpression(node) {
        const found = chain(node.callee);
        if (!found) return;
        const [runner, props] = found;
        const skip = props.find((p) => SKIPPING.has(p));
        if (!RUNNERS.has(runner) || !skip) return;
        const comments = context.sourceCode.getCommentsBefore(node);
        if (comments.some((c) => QUARANTINE.test(c.value))) return;
        context.report({
          node,
          message: `${runner}.${props.join(".")} needs "// quarantine: #<issue> <why>" on the line above.`,
        });
      },
    };
  },
});
