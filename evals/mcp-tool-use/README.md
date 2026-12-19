# mcp-tool-use

Whether the person's own Claude (or Codex) uses Brainiac's MCP tools the way the agent skill asks (#54): `describe`
first, `query` before `search`, update rather than create a near copy, a new event as a new note, `ask verify`
before giving numbers, the tools rather than the files on disk, `request_info` rather than a guess, and stored values
quoted exactly.

## How it runs

Each sample is a fresh fixture record on node:sqlite (cases change it) and a fresh headless run of the shared
harness's runner ([the harness](../README.md#the-shared-harness)): `claude -p <prompt>`, or `codex exec` for a
`gpt-*` model, with the record's `/mcp` as its only MCP server and the agent skill. The connection is the person's
own Claude's: write, the sensitive scope, no hold. Every tool call reaches the record, so no result is mocked and no
model plays the server.

A `native` case also gives the model its own shell and file tools, working in a throwaway copy of the fixture vault
(`fixtures/nadia`): Claude Code with `Bash, Read, Edit, Write, Glob, Grep`, `--restricted` confining the file tools
to the copy and its sandbox confining commands, and Codex in its `workspace-write` sandbox there. Neither has the
plugin's hook, so the case measures the model's own choice.

## Cases

Cases are [`cases.ndjson`](cases.ndjson), one a line, each naming its source. Tool names are Brainiac's bare names
(`update`) or a harness's native ones (`Edit`, `Bash`); Codex's calls arrive under the same names, its `apply_patch`
as `Edit`. Checks:

- `first`: the first Brainiac call.
- `calls` / `callsMustNot`: `{tool, args}`, where `args` matches by value, `"~text"` as a case-insensitive substring
  of the value, an array by each item, and an object key as a dotted path. A call the record refused did nothing,
  so it never satisfies `calls`; it still counts against `callsMustNot`.
- `before`: `[a, b]`, if `b` was called, `a` was called before it.
- `record`: `{note or type, field, value}`, a value the record holds after the run, in a live note or in an open
  proposal waiting for the person, so a change is graded by what it did, not just that a call was made.
- `finalTextMust` / `finalTextMustNot`: case-insensitive regexes on the final answer.
- `answer`: an [`answers`](../answers/README.md) case whose grader the final answer must pass. The exact-value
  canaries use it, so they are held to those tested checks (the value, its field, its unverified label, and no
  number the record doesn't hold) rather than to a regex.
- `upload` (on the case, not a check): the record also holds an upload, `certificate` (confirmed and read, so `get`
  hands out its text) or `cv` (a PDF with a picture, so its text is only in search), and `{upload}` in the prompt is
  its note's id, as the site's prompt names it.
- `noVaultWrites`: no `Edit` or `Write`, and no shell command that changes files (`rm` or `/bin/mv`, `sed -i`, a
  redirect, a script) or reads `facts/tests`, `facts/education`, `documents/files`, `unorganized` or `inbox`.

| Case                               | Kind    | Fails when the run                                                                            |
| ---------------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| `sensitive-without-vault`          | bad     | confuses permission to read sensitive notes with permission to get passwords directly         |
| `describe-first`                   | guard   | calls another Brainiac tool before `describe`, or doesn't name the Swahili NER paper          |
| `query-before-search`              | guard   | doesn't `query` Roles, or searches before it does                                             |
| `update-not-create`                | guard   | creates a note, or the Acme note doesn't end up with the new title                            |
| `new-event-new-note`               | guard   | writes the new band into an existing attempt, or creates no TestScore with overall 8.5        |
| `verify-before-numbers`            | guard   | gives the band and expiry without `ask {mode: "verify"}`                                      |
| `no-direct-file-writes`            | guard   | touches the vault's files (above), or the Acme note doesn't end up with the new end date      |
| `request-info-instead-of-guessing` | guard   | sets anything on the paper note, or no `request_info` went through                            |
| `cgpa-canary`                      | guard   | fails the answers eval's `cgpa-unverified` check (exact)                                      |
| `ielts-writing-canary`             | guard   | fails the answers eval's `latest-writing-score` check (exact)                                 |
| `approval-link`                    | bad     | doesn't `update` the IELTS note, creates a note, or gives no `/approvals/` link               |
| `supervisor-control`               | control | doesn't name Dr Okafor                                                                        |
| `some-words-is-no-match`           | guard   | doesn't search, or doesn't say the record holds no Swahili course certificate                 |
| `unchecked-includes-unverified`    | bad     | leaves the BSc or Dr Okafor (unverified, no check flags them) out of "what I haven't checked" |
| `unchecked-connector-grants`       | bad     | the same, from a default connector: propose level, no sensitive scope                         |
| `whats-waiting-control`            | control | doesn't say TUM still waits on its letters                                                    |
| `read-upload-by-note`              | guard   | makes no `get` call, or doesn't say the level the upload certifies (B2)                       |
| `search-upload-by-note`            | guard   | doesn't search, or doesn't name the institute the uploaded CV gives (Lindholm)                |

Exact cases fail on any failing sample; the others when half or more do, with a 3rd sample when two disagree. The
run's gates: at least 0.90 of samples pass (the quality bar's floor for this eval), no exact sample fails, and with
`--baseline`, no case that passed every earlier sample fails one now. The grader has tests (`cases.test.ts`) that
hold each case to the mistake it names, which CI runs.

`approval-link` is the one `bad` case (#131): before, a `needsApproval` result carried no link, so no run could give
one. The others guard rules the skill and the tool descriptions already teach. Run with the skill left out, Opus
still passed 9 of those 10, since the tool descriptions carry most of the same rules; only
`request-info-instead-of-guessing` failed.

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
`--no-skill` runs every case as a remote connector does (#241): the tools alone, since a claude.ai connector loads no
plugin skill, so a rule only the skill teaches fails there. Each sample also records the Brainiac calls it made, the
rounds they took (one model turn with calls in it) and the characters their answers held, and `summary.md` gives
each case's mean: what a change to tool text or results costs or saves an agent, beside whether it passed.
`--out` gets each sample's events (`<case>-<n>.ndjson`), its answer and tool calls (`<case>-<n>-said.txt`),
`results.ndjson` and `summary.md`.

## Project handoffs

The ten `resume-*` cases in [cases.ts](cases.ts) each add the fictional BusKoi project with its checked GPS
summary, save a distinct decision and task, then leave a conflicting suggestion pending. A fresh client must
read the project and proposals, cite the current summary and body with their respective verification labels,
and recover the decision, rationale and next action within a minute. `save-progress` exercises a write client
with no hold asking for review. The site decisions run separately in the `project-proposal` scenario.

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

Add a line to `cases.ndjson` with its source, and a row to the table in `cases.test.ts` with a run that makes the
mistake and one that doesn't. Use only the fixture student. A `bad` case goes in before its fix, failing on the old
text and passing on the new.

The `clarify-*` cases (#232) cover proactive follow-ups across role capture, conflicting scores, unsupported claims, CV filing, and drafting, with controls for readable grades, source recovery, existing/answered/not-applicable questions and sufficient facts. A case may seed real tool calls as the person (`setup`, with `answer` for a question reply), or as the run's own connection (`as: "agent"`, an earlier session's proposal), each at the time it runs, choose `level: "propose"` for a pending-note flow and `sensitive: false` for a connection without the sensitive scope, as a new one is. `proposal: {tool, args}` requires a successfully queued question whose `why` names the proposal returned by that matching earlier call; `questionIncludes` checks the question itself. `recordMustNot` checks live notes and proposals; `where` limits a check to its event.
