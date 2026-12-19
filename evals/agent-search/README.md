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
a 3rd sample on disagreement. The route-free exact fact fails on any miss. For cases with `evidence`, each
required field must also be cited as `id#field@rev` at the revision read in a successful tool reply that included
that field. The record's checker counts each mention of a number or date in the final answer against
matched claims from successful verification calls. A repeated number can exhaust its claims. The grader
scores required citations and answer patterns independently. It does not assess unrelated prose.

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
`claude` (or `codex` for a `gpt-*` model) signed in. The default run is 17 cases, 2 to 3 samples each, about a minute a
sample.

## Comparing guidance

Use the same checkout, clients, model versions and grants on both sides. Select the four route-free
cases explicitly with `--case`. Repeat for Sonnet and GPT Sol. The prompts omit routing instructions.
They reuse fixture facts (including the GRE score) and were used in earlier trials, so this is an
exploratory comparison. The compact candidate stays out of the plugin because it lost support on two tasks.

Run from the repository root in a clean disposable checkout with dependencies installed. The script
pins the skill and shared record implementation to `e5fb376` for the original comparison. It keeps
the comparison harness and restores the checkout on exit. A failed gate still writes results to compare.

```bash
(
set -e
paths=(apps/cli/plugin/skills/brainiac/SKILL.md packages/base/src)
git diff --quiet -- "${paths[@]}"
git diff --cached --quiet -- "${paths[@]}"
trap 'git restore --source=HEAD -- "${paths[@]}"' EXIT
git restore --source=e5fb376 -- "${paths[@]}"
model=claude-opus-5-5
mkdir -p evals/runs
dir=$(mktemp -d "evals/runs/$model.XXXXXX")
run_pair() {
  local version=$1
  local baseline=()
  if [[ $version == candidate ]]; then
    baseline=(--baseline "$dir/base-search/results.ndjson")
  fi
  doppler run --project braniac --config dev -- vp run eval:agent-search --model "$model" \
    --case project-register --case compiler-bn --case gre-quant --case transit-work \
    --out "$dir/$version-search" "${baseline[@]}" || test -s "$dir/$version-search/results.ndjson"
  if [[ $version == candidate ]]; then
    baseline=(--baseline "$dir/base-tools/results.ndjson")
  fi
  vp run eval:mcp-tool-use --model "$model" --case describe-first --case query-before-search \
    --case verify-before-numbers --case cgpa-canary --case ielts-writing-canary \
    --out "$dir/$version-tools" "${baseline[@]}" || test -s "$dir/$version-tools/results.ndjson"
}
run_pair base
git apply --unidiff-zero evals/agent-search/compact.patch
run_pair candidate
node evals/shared/compare.ts "$dir/base-search" "$dir/candidate-search"
node evals/shared/compare.ts "$dir/base-tools" "$dir/candidate-tools"
)
```

Compare before applying the change. Target 25% less tool reply text across route-free samples without losing a
supported answer or failing any gate. The table totals Brainiac MCP calls and serialized replies, including
follow-ups and verification. Wall time covers the whole task in milliseconds. Count final answers and
attempts the client rejected before reaching Brainiac separately from the raw fixture traces. Savings
weight each task equally even when disagreement adds a sample. For tool-use, completion means passing
the task checks.
Inspect `why`, `unseen`, `dropped` and `cites.missing` in the fixture results for misses. Dry runs have no traces.
