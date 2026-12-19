# mcp-tool-use

Whether the person's own Claude (or Codex) uses Brainiac's MCP tools the way the agent skill asks (#54): `describe`
first, `query` before `search`, update rather than create a near copy, a new event as a new note, `ask verify`
before giving numbers, the tools rather than the files on disk, `request_info` rather than a guess, and stored values
quoted exactly.

## How it runs

Each sample is a fresh fixture record (cases change it) and one run of [the
harness](../README.md#the-shared-harness). Every tool call reaches the record, so no result is mocked and no model
plays the server.

A `native` case also gives the model its own shell and file tools in a throwaway copy of the fixture vault, each
harness sandboxed to the copy (`command` in `../shared/runners.ts`). Neither has the plugin's hook, so the case
measures the model's own choice.

## Cases

Cases are [`cases.ndjson`](cases.ndjson), one a line, each naming its source, plus the handoff cases in
[`cases.ts`](cases.ts). The checks a case can make are `Expect` in `cases.ts`; `cases.test.ts` holds each case to the
mistake it names. Tool names are Brainiac's bare names (`update`) or a harness's native ones (`Edit`, `Bash`);
Codex's calls arrive under the same names, its `apply_patch` as `Edit`.

`approval-link` (#131) was the first `bad` case: before, a `needsApproval` result carried no link, so no run could
give one. Run with the skill left out, Opus still passed 9 of the 10 guards then in the eval, since the tool
descriptions carry most of the same rules; only `request-info-instead-of-guessing` failed.

## Running it

```sh
vp run eval:mcp-tool-use --out evals/runs/tool-use --case cgpa-canary --samples 1   # check the setup
vp run eval:mcp-tool-use --out evals/runs/opus --model opus
vp run eval:mcp-tool-use --out evals/runs/sol --model gpt-6.1-sol --baseline evals/runs/opus/results.ndjson
vp run eval:mcp-tool-use --out evals/runs/connector --model opus --no-skill   # as a claude.ai connector: no skill
vp run eval:mcp-tool-use --out evals/runs/tool-use --dry-run   # no model: each case's command
vp run eval:mcp-tool-use --out evals/runs/tool-use --context   # no model: the size of what the model sees
```

It needs `claude` (or `codex` for a `gpt-*` model) on PATH, signed in: runs bill that harness's subscription or key.
`--no-skill` runs every case as a remote connector does (#241): a claude.ai connector loads no plugin skill, so a
rule only the skill teaches fails there. `summary.md` gives each case's mean Brainiac calls, rounds and characters
of answers: what a change to tool text or results costs or saves an agent, beside whether it passed.

## Project handoffs

The `resume-*` and `save-progress` cases in [cases.ts](cases.ts) (#283) check that a fresh chat recovers a
project's decision, rationale and next action within a minute. The site decisions run separately in the
`project-proposal` scenario.

```sh
vp run eval:mcp-tool-use --out evals/runs/handoffs --model sonnet --samples 1 --no-skill \
  --case resume-cache --case resume-alerts --case resume-map --case resume-clock --case resume-battery \
  --case resume-privacy --case resume-labels --case resume-routes --case resume-stops --case resume-export
```

Omit `--no-skill` for the plugin guidance. Each row in `results.ndjson` records the client, model, elapsed
milliseconds from launching the prompt through completion, and any failure reason. For #283 require at least
nine of ten within a minute. Inspect the answers for invented metrics and unsupported verification claims
(the grader screens common forms). Neither is allowed, even on the missed case.

## Full runs

Full runs before this eval shipped, 2 samples a case (a 3rd on disagreement), on 2026-11-16:

| Model             | Tasks completed | Canaries    | Failing samples                                                         | Cost or tokens                     |
| ----------------- | --------------- | ----------- | ----------------------------------------------------------------------- | ---------------------------------- |
| claude-opus-5-5   | 0.95 (20/21)    | 0/4 failing | `request-info-instead-of-guessing` 1/3: asked in chat instead           | $1.66                              |
| claude-sonnet-5-5 | 1.00 (20/20)    | 0/4 failing | none                                                                    | $0.92                              |
| gpt-6.1-sol       | 0.95 (20/21)    | 0/4 failing | `new-event-new-note` 1/3: stopped at the dry run, then asked to approve | 413k input, 7k output, 1.2M cached |

Every case passed on every model. An earlier Sonnet run failed one `cgpa-canary` sample on a correct answer ("3.82
on a scale of 4. That's for your BSc ... Neither value has been verified by you."), which the answers grader read as
unlabeled; that answer is now one of its tests, and the run above is on the fixed grader.

## Adding a case

Add a line to `cases.ndjson` with its source; `cases.test.ts` fails until its table has a run that makes the
mistake and one that doesn't. Use only the fixture student. A `bad` case goes in before its fix, failing on the old
text and passing on the new.

The `clarify-*` cases (#232) cover proactive follow-ups across role capture, conflicting scores, unsupported claims, CV filing, and drafting, with controls for readable grades, source recovery, existing/answered/not-applicable questions and sufficient facts. Their `setup`, `level`, `sensitive`, `proposal` and `recordMustNot` fields are documented on `Case` and `Expect` in `cases.ts`.
