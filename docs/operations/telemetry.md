# Search telemetry

How agents search people's records, what reading the answers costs them, and where search misses, measured on
every stage without any record's content leaving it.

## What is recorded, and what never is

Every `search` and `ask` for context an agent makes writes one point to the stage's `search` Analytics Engine dataset
([telemetry.ts](../../apps/worker/src/telemetry.ts)). So does every `get`, `query`, `related` or search that comes
within ten minutes of the same connection's last search (`followUp`, from the audit rows in
[audit.ts](../../packages/base/src/audit.ts), which mark the calls that searched): how many notes it showed that the
search had shown, and how many it hadn't. An agent that opens a note search never showed reached it another way,
which makes it a miss; a search straight after a search is the agent asking again. `ask` in `verify` mode searches
nothing and counts as neither.

A point holds counts and labels only:

- what `search()` did ([`Trace`](../../packages/base/src/search.ts)): the question's words, how many were scored, how
  many no note holds, the (word, chunk) pairs scored, the keyword pool, the notes judged by meaning, how many were
  near, and how many the near floor hid;
- what it showed: hits by `matched` label, neighbors, and the answer's length with its estimated tokens (four
  characters each);
- how the question's embedding went (`ok`, `skipped`, `failed`) and its milliseconds;
- the writing system of the question (`latin`, `bengali`, `mixed`...) and the client app (the host of an MCP client's
  metadata URL, `local`, or the connection's kind, `cli`).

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

## Samples ("Help improve search")

Counts say a search went wrong, not what it was asked. For that, each record sends samples, on unless the person
turned it off on their account page ([sharing.ts](../../packages/base/src/sharing.ts), contract §5): per `search` or
`ask` context, the question redacted inside the record ([redact.ts](../../packages/core/src/redact.ts)), each hit's
type and `matched` with a normal note's redacted title, the `Trace`, and the client; and per follow-up that opened
notes search hadn't shown, those notes the same way (`kind: "missed"`, `after` naming the search's `at`). They go to
Neon's `search_samples` ([samples.ts](../../apps/worker/src/samples.ts)) after the answer, never awaited on a tool
call, kept 30 days and deleted the moment the person turns sharing off. A sample made before they turned it off is
refused: `bases."searchSharing"` holds the record's sharing revision only while it's on.

Read them with SQL on the stage's Neon branch, never prod's from a laptop:

```sql
select "createdAt", sample->>'question', sample->'hits'
from search_samples where sample->>'kind' = 'search' order by "createdAt" desc limit 50;
```

Agents can't read or change the setting: only the person's session on the site does, and turning it on again takes
their passkey.

## Reading it

```sh
vp run search-stats --stage prod             # last 7 days; prod reads with Doppler prd's CLOUDFLARE_LOGS_TOKEN
vp run search-stats --stage pr-74 --since 2d --json
```

It prints one row per tool, script and client (searches, the share that showed nothing, keyword-only, failed
embeddings, questions whose words the keyword budget cut, median hits, tokens p50 and p95, pairs p95, embedding p95,
the share the near floor hid), what agents call right after a search, and findings: each a number past its bar, with
the code that decides it. The output holds no record content, so it can go in an issue.

| Finding                                     | Bar      | Where it points                                                    |
| ------------------------------------------- | -------- | ------------------------------------------------------------------ |
| Searches that showed nothing                | > 15%    | `slotsOf`, the glossary, `NEAR_Z`; by script, `fold` and `stem.ts` |
| Hits holding none of the question's words   | > 50%    | `NEAR_Z`                                                           |
| Questions with words left unscored          | > 5%     | `MAX_SLOTS`, `MAX_HITS`                                            |
| Failed question embeddings                  | > 1%     | `#embed` in base.ts, then `vp run logs`                            |
| Embedding p95                               | > 300 ms | Workers AI, outside the bench                                      |
| `search` answer tokens p95                  | > 4,000  | snippet length, the default limit, `related`                       |
| `ask` answer tokens p95                     | > 15,000 | `CONTEXT_CHARS`, `KIND_NOTES`                                      |
| Notes opened after a search it hadn't shown | > 30%    | the `agent-search` eval                                            |
| Searches followed straight by another       | > 30%    | the tool description, `every`, the skill                           |

A group needs 20 searches before it says anything.

## When someone reports that search gave garbage

1. `vp run search-stats --stage <stage> --json`: is it everyone, one script, one client, or one tool?
2. `vp run eval:agent-search` ([README](../../evals/agent-search/README.md)): each failed item is `unseen` (no tool
   answer held it: search's fault) or `dropped` (the agent read it and left it out: the description's or the skill's).
   Each sample's `-searches.ndjson` has every call with its trace and the notes it showed.
3. Turn the miss into a retrieval eval case that fails ([evals/retrieval](../../evals/retrieval/README.md)), fix it,
   and run `vp run bench`: it prints each search case's work beside its p95, so a fix that buys answers with time
   shows which stage grew.
