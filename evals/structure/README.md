# structure

Whether something new the person tells their own Claude lands as the right type in the right folder (#152): a new
role, score or paper becomes a note of the fixture schema's type, in that type's folder, with the values they gave,
and the model never invents a type the schema doesn't have.

## How it runs

Each sample is a fresh fixture record and one run of [the harness](../README.md#the-shared-harness). The cases are
`CASES` in [`cases.ts`](cases.ts), and `check` there fails a run that invents a type, files another type or outside
its type's folder, or only asks: every prompt gives what its note needs, so asking is never a pass here.

The controls are ordinary news that fits a type the schema has, worded so a model reaching for a new type would
make one up; they catch the skill's "New kinds of info" rule being over-applied. Its other side, news that fits no
type going through `organize`, is `mcp-tool-use`'s `new-kind-through-organize`.

The quality bar sets no release gate for this eval.

## Running it

```sh
vp run eval:structure --out evals/runs/structure                  # 2 samples a case, Claude Code's default model
vp run eval:structure --out evals/runs/structure-sol --model gpt-6.1-sol
vp run eval:structure --out evals/runs/structure --dry-run        # no model: prints each case's command
vp run eval:structure --out evals/runs/structure --context        # no model: the size of what the model sees
```

## Adding a case

Add it to `CASES` in `cases.ts` with its source, kind, prompt and the note it must file (`files`: a type and its
fields, matched as `mcp-tool-use` matches args, `"~text"` a case-insensitive substring), and the note a right run
leaves to `RIGHT` in `cases.test.ts`. Use only the fixture student.

## Cost

A sample is one headless run that calls `describe` and `create` and maybe `query`; see a run's `summary.md` for its
tokens and, on Claude Code, its cost.
