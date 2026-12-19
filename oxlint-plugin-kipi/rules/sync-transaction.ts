import { defineRule } from "@oxlint/plugins";

// A record's transaction commits when its callback returns, so every write after an async callback's first
// `await` lands outside it, and a mutation that waits on I/O holds the Durable Object's input gate. I/O happens
// before or after the transaction, or through the jobs outbox (jobs.ts).
const TRANSACTIONS = new Set(["transaction", "transactionSync"]);

export default defineRule({
  meta: {
    type: "problem",
    docs: { description: "Disallow async callbacks in a record transaction." },
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression" || callee.property.type !== "Identifier") return;
        if (!TRANSACTIONS.has(callee.property.name)) return;
        const [fn] = node.arguments;
        if (fn?.type !== "ArrowFunctionExpression" && fn?.type !== "FunctionExpression") return;
        if (!fn.async) return;
        context.report({
          node: fn,
          message:
            "A transaction's callback must be synchronous: it commits when the callback returns. Await before or after it, or queue the work as a job.",
        });
      },
    };
  },
});
