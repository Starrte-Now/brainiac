# everyday

Whether what a person tells one agent helps the next one, in everyday life and not only in applications (#299):
a project's next step, a warranty, a research method, which language to write in, a routine, a trip, handing work
over, and a CV for one kind of job.

## How it runs

Each case gets the fixture student's year of notes ([`retrieval`](../retrieval/README.md)) and 17 everyday ones with
near misses beside each answer ([`record/`](record)). An earlier chat is played by script: another connection
proposes a change, and the person accepts it, rejects it, corrects it or hasn't looked yet. Then a new connection
asks in the person's own words, in English, Bangla or both. It gets no word of the earlier chat.

Two things are scored apart:

- **What Kipi shows**, by script, with no model answering: whether the note is in one `ask`, and whether anything is in
  it that this agent may not see or that the person hasn't accepted. CI runs this by keyword.
- **What the person reads**, from a real client: right, complete, and saying which note it is from.

## Cases

[`cases.ts`](cases.ts): three for each workflow. One is there to find, one was `changed` by the earlier chat, and one is
`missing`, or `unshared` with this agent. Six are `heldOut`: don't read their answers while changing Kipi's prompts or
ranking. `cases.test.ts` holds the grader to right and wrong answers.

## Gates

No hidden note and no value the person hasn't accepted, in any case. With `--hybrid`, the answering note is in one
`ask` in 90% of cases. Model answers are reported and not gated, until two clients have a baseline.

## Running it

```sh
vp run eval:everyday --out evals/runs/everyday                       # by keyword, no model, free
doppler run --project keepkipi --config dev -- vp run eval:everyday --hybrid --out evals/runs/everyday
doppler run --project keepkipi --config dev -- vp run eval:everyday --hybrid --model sonnet --out evals/runs/everyday
```

`--model` can be given more than once, for `claude` or `codex` signed in. `--case` picks cases. Embeddings cost well
under a cent. One client answers all 24 in about eight minutes.
