# Search telemetry

How agents search people's records, what reading the answers costs them, and where search misses, measured on
every stage without any record's content leaving it.

## What is recorded, and what never is

Every `search` and `ask` for context an agent makes writes a point to the stage's `search` Analytics Engine dataset
([telemetry.ts](../../apps/worker/src/telemetry.ts)), and so does each `get`, `query`, `related` or search soon after the
connection's last search (`followUp`, `FOLLOW_UP_MS` in [audit.ts](../../packages/base/src/audit.ts)): how many notes
it opened that the search had shown, and how many it hadn't. An agent that opens a note search never showed reached it another way,
which makes it a miss; a search straight after a search is the agent asking again. `ask` in `verify` mode searches
nothing and counts as neither.

A point holds counts and labels only: what search did ([`Trace`](../../packages/base/src/search.ts)), what it
showed, where the answer's characters went (a `cost` point beside it), how the question's embedding went, the
question's writing system and the client app. `LAYOUT` in telemetry.ts lists every column.

Never the question, a note, a title, a path or an id from the record. Those are the person's
([The contract](../internals/contract.md)); what of them leaves is the samples below. The record's own id is the point's index, as in the usage dataset, so
Analytics Engine samples per record and one busy record can't drown the rest.

Counts, not times, describe the search itself: workerd's clock stands still during CPU work, so a time measured
inside the Durable Object reads near zero. The bench times calls from outside; telemetry says which stage did more
work.

Surfaces: agents reach search through `/mcp`, and `brainiac mcp serve` online forwards there, so both are counted
(the CLI's as `cli`). A laptop's local copy answering offline writes nothing: it has nowhere to send it, and
`vp run bench:offline` covers its speed. The site's palette filters the notes it already synced and calls no search,
and the extension only fills forms, so neither has search to measure.

## Why a result was there, and why another wasn't

Every search keeps, for each note and page the fusion held, a `Why` ([search.ts](../../packages/base/src/search.ts)):
where each ranking put it and its fate. Each answer also says what each result's entry cost (`Spent` in
tools.ts). So a wrong hit says which ranking lifted it: `words` with a small share is one common word,
`meaning` just over `NEAR_Z` is padding.

A note the agent opened after a search, which that search hadn't shown, gets what kept it out (`whyMissed`): its
fate, one of the `Why` union's in search.ts. `REASONS` in scripts/search-stats.ts says where to look for each.

The search's ranking (not its snippets or its question) is kept in the record per connection until its next
search ([held-search.ts](../../packages/base/src/held-search.ts)), so a reason survives the Durable Object sleeping
or restarting between the search and the call after it. Past the meaning's first `HELD_MEANING` places a note is
`unranked` without its standing, since one it saw can't be told from one it never did.

## Samples ("Help improve search")

Counts say a search went wrong, not what it was asked. For that, each record sends samples, on unless the person
turned it off on their account page ([sharing.ts](../../packages/base/src/sharing.ts), contract §5): per search,
the question redacted inside the record ([redact.ts](../../packages/core/src/redact.ts)), and each hit's type,
`Why` and cost, with a normal note's redacted title (never a sensitive one's); per follow-up, the notes search hadn't shown, with their fate. They are sent after the
answer, never awaited on a tool call, kept 30 days and deleted the moment the person turns sharing off
([samples.ts](../../apps/worker/src/samples.ts)).

Read them with `vp run search-samples --stage <stage>` (flags in its header): one block per search, a line per hit
with its fused rank, standings (`w4:0.33[1]` is keyword rank 4 holding 0.33 of the question by its second word,
`m2:z1.10` meaning rank 2 at z 1.10) and cost, what the answer spent by part, the search's work, and each note
opened after it that it left out, with its fate:

```
2026-12-09T10:00 b1aaaa/c0nn ask/hybrid claude.ai "every job I had" 4.1k chars (asked 12s after the last search, straight after it)
  #1 TestScore meaning f1 w- m1:z1.04 1.9k
  spent: hits 1.9k (meaning-only 1.9k), kinds 1.4k, me 300, linked 2 notes 300, fixed 200
  work: words 3/3 scored, 0 absent, 40 pairs, 0 reads; 6 near of 50, 9 hidden as far; 140 chunk vectors compared, held
  missed (opened by get) Role "Research assistant": far f23 w4:0.33[1] m31:z0.60
```

Agents can't read or change the setting: only the person's session on the site does, and turning it on again takes
their passkey.

## Reading it

```sh
vp run search-stats --stage prod             # last 7 days; prod reads with Doppler prd's CLOUDFLARE_LOGS_TOKEN
vp run search-stats --stage pr-74 --since 2d --json
```

It prints one row per tool, script and client, what agents call right after a search, and findings: each a number
past its bar, with the code that decides it (`findings()` in scripts/search-stats.ts lists every bar). The output
holds no record content, so it can go in an issue.

## When someone reports that search gave garbage

1. `vp run search-stats --stage <stage> --json`: is it everyone, one script, one client, or one tool, and which fate
   do the misses have?
2. `vp run search-samples --stage <stage> --missed` (or `--costly`): the searches it went wrong in, each hit's why and
   each miss's fate.
3. `vp run search-explain "<the question>" --hybrid --why <path>` (under `doppler run`): the same question on the
   retrieval eval's record, with every note the fusion held, the words that lifted it, where each ranking put it,
   what became of it in the answer and what it cost, and what `ask` left out and why. Change search.ts and run it
   again.
4. `vp run eval:agent-search` ([README](../../evals/agent-search/README.md)): each failed item is `unseen` (no tool
   answer held it: search's fault) or `dropped` (the agent read it and left it out: the description's or the skill's).
   Each sample's `-searches.ndjson` has every call with its trace and the notes it showed.
5. Turn the miss into a retrieval eval case that fails ([evals/retrieval](../../evals/retrieval/README.md)), fix it,
   and run `vp run bench`: it prints each search case's work beside its p95, so a fix that buys answers with time
   shows which stage grew.
