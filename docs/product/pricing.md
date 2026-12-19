# Pricing

| Plan | Price      | Includes                                                                                    |
| ---- | ---------- | ------------------------------------------------------------------------------------------- |
| Free | $0         | Site, sync, a local copy, local and remote MCP, 300 notes, 200 MB of files                  |
| Pro  | $6 a month | Unlimited notes and devices, 10 GB, applications, CVs and packets, connectors, drift checks |

Polar takes the payment as merchant of record. Once a stage takes payment, the record enforces Free's note and
file limits (`packages/base/src/plan.ts`, which says what counts). The rest of Pro's list isn't held back from Free yet.
A deleted file stops counting once the purge removes it, 30 days after the last note that could restore it.

Thinking runs on the user's own subscription, so every plan's cost is infrastructure only.

Nearby products: Supermemory and Mem0 keep untyped memory for agents. GBrain and Basic Memory keep personal
markdown with MCP, with no hosted product for others. None keep typed, sourced facts with approvals, requirement
checks and drift tracking.
