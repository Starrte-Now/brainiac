# bench

Whether a change makes agents better or worse at a person's record, against another version of Kipi: right answers
first, then calls and tokens. A real model picks its own calls. Run it before merging a change to a tool, its text, a
reply or the skill.

```sh
doppler run --project keepkipi --config dev -- vp run eval:bench                    # questions, against origin/main
vp run eval:bench --eval mcp-tool-use --samples 3                                   # changing and filing
vp run eval:bench --eval mcp-tool-use --case clarify-cv-pending --samples 6         # one case, more closely
vp run eval:bench --against <commit> --model opus
```

It checks the other version out beside this tree, copies this tree's `evals/` into it so both get the same questions
and graders, and runs both at once. It uses the evals' own runners ([README](../README.md)), so it runs on the signed-in
`claude` or `codex` and costs what they cost: about a dollar a version for the questions at two samples.

## Reading it

- **It says when a difference could be chance.** Models vary from run to run. A few samples can show a change is safe
  enough to keep testing, rarely that it is better.
- **A case that moved is a place to look, not a verdict.** Read its `*-said.txt` in the output folder. More than once
  the answer was right and the grader wrong ([rules](../README.md#rules-for-cases)).
- **Compare tokens, not the bill.** Whichever version finds the prompt cache warm costs half as much.

## What it has settled

2026-12-22, whether a question starts with `ask` or with the map of the record (ICM's "read the index first"): 34 of 34
right both ways, 1.65 calls with `ask` and 2.82 with the map, 7,800 characters against 14,000. `ask` stays first, and
the map is for finding the note to change, where it saves about one call in seven.
