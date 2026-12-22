# retrieval

Whether search finds what the record holds (#151): each golden question names the notes that answer it, and the
eval asks it through every route an agent uses and scores the first 8 notes each answer shows. No model answers, so
a run is exact and the same every time.

## The record

The fixture student's ten notes (`fixtures/nadia`) plus `record/`, more of her notes as a person has them after a
year of use: some 50 in all, with several near each answer (two IELTS sittings and a GRE, five roles, four
applications, a note in Bangla, a glossary). On the ten notes alone any ranking shows eight of them, so recall@8
measured nothing; here the first 8 are a real cut. Notes under `facts/tests/`, `identity/` and `finance/` are
sensitive.

Two uploads go in through the record's own upload and install path (`FILES` in `cases.ts`); a file page counts as
`file:<name>`.

## What it measures

Each case is asked through `search` and `ask` context, and `query` when it supplies one, at a limit of 8 (`ROUTES` and `retrieve` in
[`cases.ts`](cases.ts)).

- **Recall@8**: of all the answering notes a route was asked for, the share in its first 8.
- **Citation precision**: of the notes in those first 8, which an answer may cite, the share that answer. It is
  reported, not gated: a route shows 8 notes whenever 8 match, and most questions have one answer.

A case's `kind` says how the words an agent searches for relate to the notes that answer:

| Kind      | The searched words                                   | Found by                   |
| --------- | ---------------------------------------------------- | -------------------------- |
| `control` | are all in one answering note                        | words alone                |
| `partial` | are partly in the answering notes ("thesis grade")   | words alone, ranked lower  |
| `variant` | are there in another form ("mentoring" for "mentor") | words, where stemming does |
| `guard`   | aren't in them at all ("English exam" for an IELTS)  | meaning only               |

**As an agent sends it.** Recall@8 cuts every route at 8, but an agent calls `search` with no limit (20 hits, then
the notes related to them) and `ask` at its own (8). So each `search` and `ask` is also run that way and scored on
everything it shows: the answers anywhere in it, and the share of what it shows that answers. This is what an agent
reads. Before search's floor on meaning (`NEAR_Z` in `packages/base/src/search.ts`), hybrid `search` showed 25 notes a
call and 5% of them answered: the meaning's ranking orders every note, so each call filled its limit with the nearest
of the rest, which agents took for answers. The summary's "As an agent sends it" table and `as-sent.ndjson` hold it.

## Paired replay

Each summary also compares `search` with the supplied route (a case's `query` where it has one) on the same
questions, with the upload-only questions apart (`replay` in `cases.ts`). This measures one call with a known route.
See [agent-search](../agent-search/README.md) for what agents actually choose and what all their calls cost.

## Fewest calls

[`calls.ts`](calls.ts) asks what a value costs to reach: for a dozen plain questions, the fewest calls and characters
from `describe` to an answer that shows the value beside its note. Run it before and after changing `describe`'s map
or its cap (`MAP_CHARS` in `packages/base/src/tools.ts`). It is reported, not gated.

## Gates

Recall@8 at the quality bar's floor (0.95) for each route over what it can find. Which cases each run holds each
route to, and why, is the doc comment on `gates` in [`cases.ts`](cases.ts).

And two held where they were first measured, less two answers each (`HELD` in `cases.ts`), so a change can't lose
them unseen:

| Run          | Route                                          | Over       | Floor | First measured                |
| ------------ | ---------------------------------------------- | ---------- | ----- | ----------------------------- |
| keyword (CI) | `search` and `ask`                             | `partial`  | 0.66  | 10 of 12                      |
| `--hybrid`   | `search`                                       | `guard`    | 0.70  | 19 of 24                      |
| `--hybrid`   | `search` as sent, the share shown that answers | every case | 0.09  | 0.11 (71 of 650; `main` 0.05) |

Keyword-only guards are measured and not gated: they are what a laptop finds offline before its notes are embedded,
or with its model off. The keyword `ask` rows are the cloud's `ask` before a record is embedded.

`--local` runs `search` and `ask` over the notes a laptop can hold. It uses the laptop's model and requires a vector for every searchable chunk, as offline search does. The local keyword gates cover notes, and the standalone keyword run still checks uploaded pages. The paraphrase gate keeps all 28 shared answers, including one available only in an uploaded page, and requires 20 hits (#205). The local run found 23 of 28.

It also scores uploads offline, apart from those: a confirmed letter the laptop may keep has to be found by its text, and
the CV and scan, which nobody has cleared, must not be. `laptopFiles()` decides, as it does for a real laptop.

## Running it

```sh
vp run eval:retrieval --out evals/runs/retrieval                 # keyword-only, as a laptop's copy offline
doppler run --project keepkipi --config dev -- vp run eval:retrieval --out evals/runs/retrieval --hybrid
vp run eval:retrieval --out evals/runs/retrieval --local          # the laptop's model, as it searches offline
vp run eval:retrieval --out evals/runs/retrieval --case english-exam
```

Keyword-only calls nothing. `--hybrid` is the
cloud's ranking: it embeds every chunk and question with the record's model (`EMBED_MODEL`) on Workers AI (`CLOUDFLARE_ACCOUNT_ID`,
`CLOUDFLARE_API_TOKEN`) exactly as the record's jobs and `ask` do, then runs the same `packages/base` search the
Durable Object runs. It costs well under a cent of Workers AI neurons. `--local` needs no account: it downloads the
laptop's model into the CLI's data folder (218 MB, once, as the daemon does) and runs it on this computer, some 30 s
on a Mac mini.

## Adding a case

A case goes in `CASES` with its source, kind, the question, the notes that answer it (their paths), the words to
search and a `query` when fields can ask it. Name every note that holds the answer as its own fact (each of three
referees, each application), not the documents that prove or repeat it: `query` asks one type. Add a guard for
every kind of thing a person might ask in other words, and a note to `record/` when a case needs one: a near miss
beside an answer is worth more than another answer. Only the fixture student.
