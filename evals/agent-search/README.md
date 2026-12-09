# agent-search

Whether a person's own Claude answers questions about their record right and complete, end to end, with search
ranking as the cloud ranks it. People reported their Claude got garbage or incomplete answers from search (December
2026); [`retrieval`](../retrieval/README.md) scores what each route returns, and this scores what the person reads.

## How it runs

The record is the retrieval eval's: the fixture student after a year of use, some 54 notes and two uploads, with
near misses beside each answer. Every note and file page is embedded with the record's model on Workers AI, and the
record's `/mcp` (the Worker's own tool server, `packages/base/src/mcp.ts`) embeds each `search` and `ask` question
the same way before the call, as the Durable Object does. The connection is the person's own Claude's: read, with
the sensitive scope. Each sample is a fresh headless run of the shared runner with that `/mcp` as its only MCP
server. `--no-skill` runs it as a claude.ai or Desktop connector does, with the tools alone.

## Cases

[`cases.ts`](cases.ts): each names what a right and complete answer says, as patterns that must all match, and what
it must not say.

| Kind         | The question                                  | Fails when the answer                          |
| ------------ | --------------------------------------------- | ---------------------------------------------- |
| `list`       | has several notes for an answer (every job)   | leaves one out                                 |
| `fact`       | is one stored value (GRE, CGPA)               | doesn't give it                                |
| `paraphrase` | shares no word with its note ("English exam") | doesn't find it, or gives the superseded value |
| `absent`     | isn't in the record (TOEFL)                   | doesn't say so, or gives a score               |

Graders are plain patterns with tests in `cases.test.ts`. A case fails when half or more of its samples fail, with
a 3rd sample on disagreement.

## Gates

| Gate                        | Floor   |
| --------------------------- | ------- |
| Answered right and complete | >= 0.90 |
| Lists complete              | >= 0.90 |

The summary also gives Brainiac calls and characters of tool answers per sample: what the agent had to read. Each failed item is
labelled in `results.ndjson`: `unseen` when no tool answer held it (search never reached it) or `dropped` when one did
and the agent left it out. Each sample's `<case>-<n>-searches.ndjson` lists every call with what each search did and
showed, as the record's telemetry counts it ([telemetry](../../docs/operations/telemetry.md)).

## Running it

```sh
doppler run --project braniac --config dev -- vp run eval:agent-search --out evals/runs/agent-search
doppler run --project braniac --config dev -- vp run eval:agent-search --out evals/runs/as-haiku --model haiku --no-skill
vp run eval:agent-search --out evals/runs/agent-search --dry-run     # no model: prints each case's command
```

It needs `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (Doppler dev) for the embeddings, well under a cent, and
`claude` (or `codex` for a `gpt-*` model) signed in. A full run is 17 cases, 2 to 3 samples each, about a minute a
sample.
