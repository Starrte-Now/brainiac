# Evals

An eval runs a real model against Kipi's real model-facing text and scores what it does. Use one where
a unit test can't help: model output changes from run to run, and a small wording change can move it.

Write or run an eval when a change affects what a model sees: MCP tool descriptions and schemas, tool
results, the agent skill, or prompts. The planned evals and their release gates are in
[docs/internals/10_quality-bar.md](../docs/internals/10_quality-bar.md).

The evals so far are [`forms`](forms/README.md), [`filing`](filing/README.md), [`answers`](answers/README.md),
[`photos`](photos/README.md), [`mcp-tool-use`](mcp-tool-use/README.md), [`drafts`](drafts/README.md),
[`structure`](structure/README.md), [`review-detectors`](review-detectors/README.md), [`retrieval`](retrieval/README.md), [`everyday`](everyday/README.md) and [`agent-search`](agent-search/README.md);
every eval follows this shape (retrieval and review-detectors run no model that answers, so they take only `--out` and `--case`, and retrieval `--hybrid` or `--local` for the embedding model):

- `evals/<eval>/run.ts` is the entry point, with a script of the same name in `package.json`.
- `evals/<eval>/README.md` says what it measures, how to run it, how to add a case, and what a run costs.
- Cases are data (`cases/*.ndjson` or `cases.ts`). Each has an `id`, its source (an issue, a PR, a real
  mistake), a `kind` (`bad`, `guard`, `control`) and its checks.
- The eval imports tool descriptions, prompts and schemas from source. Never copy them into an eval.
- Graders are plain functions with a `cases.test.ts` beside them. CI runs those tests, each paid eval's
  `--dry-run`, and retrieval's keyword run whole (it calls no model); paid runs stay on the team's own
  subscriptions. `review-detectors` calls no model, so its whole run is a test and CI holds its gates.

## The shared harness

Every eval builds on [`shared/`](shared/) (`world.ts`, `runners.ts`, `sampling.ts`, `cli.ts`, `gates.ts`), so a new
one writes only its cases and graders. The flags are `flags` in `cli.ts`. `runners.ts` gives each run Kipi's
`/mcp` as its only MCP server and none of the machine's settings, so a run measures Kipi rather than a person's
setup, and throws when a model other than the one asked for answered, rather than grading a cheaper model's answer.

## Comparing two versions

[`bench`](bench/README.md) runs an eval on this tree and another version side by side, and says whether what moved
could be chance.

## Release gates

A run checks the [release gates](../docs/internals/10_quality-bar.md#release-gates) its eval measures, through
[`shared/gates.ts`](shared/gates.ts), and fails when one misses its floor, as a failing case does. Filing and photos hold their guards as strict cases instead: any failing
guard sample fails the run, and their summaries list cases only.

`answers`' answerability gate exists because over-refusal invents no number: an answer that says "not in your record" to
every question would pass a check that only looks for wrong values. It counts a sample as answered only when its
case passed, so a refusal in any wording counts against it.

## Rules for cases

- A case reproduces a real bad experience or guards a good one, and names its source.
- Add a `bad` case before the fix. It must fail on the old text and pass on the new. `guard` and `control` cases pass on both.
- Add controls: ordinary work where the right action is simple. They catch over-correction.
- Model output varies: a case fails when half or more of its samples fail, except strict cases, which fail on
  any failing sample. Each eval's `run.ts` marks which are strict, for example exact-value cases, every drafts
  case, and every filing and photos case but the controls.
- Only the fictional fixture student. No real personal data, ever.
- Run the cases your change touches; a full run per supported model before each release.
