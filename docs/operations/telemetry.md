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
  many no note holds, the (word, chunk) pairs scored, the keyword pool, the notes judged by meaning, the chunk
  vectors compared with the question (`compared`) and where they came from (`vectors`: `held` in memory, `loaded`
  from SQLite first because the record just woke or an edit was re-indexed, `streamed` from SQLite because the record
  is too large to hold them), how many were near, how many the near floor hid, and how many notes' text it read to
  say what they hold (`reads`, the slow path);
- what it showed: hits by `matched` label, neighbors, and the answer's length with its estimated tokens (four
  characters each);
- beside it, a `cost` point: where the answer's characters went by part (`Parts` in tools.ts: search's hits, of them
  the ones holding none of the question's words, the notes of kinds the question names, `me.md`, linked notes, and
  the fixed text), and how near the least near meaning-only hit stood (`zMeaningMin`). Its own kind because
  Analytics Engine takes at most 20 doubles a point and throws past that; search-stats.test.ts holds every layout
  to it;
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

## Why a result was there, and why another wasn't

Every search keeps, for each note and page the fusion held, a `Why` ([search.ts](../../packages/base/src/search.ts)):
its place after fusion, where the keyword ranking put it with the share of the question it holds and which of its
words (`holds`, by place in `questionSlots`), where the meaning's ranking put it with its z-score (deviations above
the mean; `NEAR_Z` is the floor), and its fate: `shown`, `far` (the near floor hid it), `limit`, or `gone` (deleted
or out of sight by the time its snippet was cut). Each answer also says what each result's entry cost
(`Spent` in tools.ts). So a wrong hit says which ranking lifted it: `words` with a small share is one common word,
`meaning` just over `NEAR_Z` is padding.

A note the agent opened after a search, which that search hadn't shown, gets what kept it out (`whyMissed`):

| Fate       | What happened                                                           | Where to look                                    |
| ---------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| `far`      | fused, then hidden by the near floor: far in meaning, some words only   | `NEAR_Z`                                         |
| `limit`    | ranked in, past the limit                                               | the limit, RRF weights, `share * share`          |
| `gone`     | deleted or out of sight between ranking and snippet                     | `snippetOf`, `project`                           |
| `budget`   | search or the question brought it, `ask` had no room                    | `CONTEXT_CHARS`                                  |
| `kinds`    | the question named its kind, which had more notes than `ask` lists      | `KIND_NOTES`                                     |
| `unranked` | neither ranking reached it; `meaning` says where it stood, if kept      | `slotsOf`, `FILLER`, the glossary, `EMBED_MODEL` |
| `novector` | no word found it and it had no vector, or was out of the search's scope | the jobs outbox, embedding failures              |

The search's ranking (ids, ranks and z-scores, not its snippets or its question) is kept in the record per
connection until its next search, in `last_searches` ([held-search.ts](../../packages/base/src/held-search.ts)), so
a reason survives the Durable Object sleeping or restarting between the search and the call after it. The meaning's
ranking keeps its first 1,000 places: past them a note is `unranked` without its standing, since one it saw can't be
told from one it never did. Telemetry counts misses by fate and search-stats prints how many had a reason, over the
points written since misses were counted (`layout` "2"; `vectors` marks the search points with the newer columns); samples
carry each one.

## Samples ("Help improve search")

Counts say a search went wrong, not what it was asked. For that, each record sends samples, on unless the person
turned it off on their account page ([sharing.ts](../../packages/base/src/sharing.ts), contract §5): per `search` or
`ask` context, the question redacted inside the record ([redact.ts](../../packages/core/src/redact.ts)), each hit's
type and `matched` with a normal note's redacted title, its `Why` and what it cost, the answer's size, the `Trace`,
and the client; and per follow-up that opened notes search hadn't shown, those notes the same way, each with its
fate (`kind: "missed"`, `after` and `conn` naming the search's `at` and connection). A hit `ask` ranked in but left
out of its answer says so (`cut`: `budget` or `kinds`). They go to
Neon's `search_samples` ([samples.ts](../../apps/worker/src/samples.ts)) after the answer, never awaited on a tool
call, kept 30 days and deleted the moment the person turns sharing off. A sample made before they turned it off is
refused: `bases."searchSharing"` holds the record's sharing revision only while it's on.

Read them with `vp run search-samples --stage <stage>` (`--missed`, `--costly`, `--again`, `--json`): one block per
search, a line per hit with its fused rank, standings (`w4:0.33[1]` is keyword rank 4 holding 0.33 of the question
by its second word, `m2:z1.10` meaning rank 2 at z 1.10) and cost, what the answer spent by part, the search's work,
and each note opened after it that it left out, with its fate. Each sample names its connection by a short hash, and
says how long after that connection's last search it came and whether straight after it or after reading something,
so `--again` strings an agent's searches asked within ten minutes of one another into chains, with what each cost:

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

It prints one row per tool, script and client (searches, the share that showed nothing, keyword-only, failed
embeddings, questions whose words the keyword budget cut, median hits, tokens p50 and p95, pairs p95, embedding p95,
the share the near floor hid, chunk vectors compared p95, and the shares that loaded or streamed every vector), what
agents call right after a search, and findings: each a number past its bar, with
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
| Answer characters on meaning-only hits      | > 40%    | `NEAR_Z`; `search-samples --costly`                                |
| Answer characters on linked notes           | > 25%    | `neighbors()`, `related`, `linked`                                 |
| Answer characters on a kind's notes         | > 50%    | `KIND_NOTES`, `TYPE_WORDS`                                         |
| Answer characters on field names, message   | > 30%    | what `context()` and `search` repeat per answer                    |
| Misses with a reason                        | < 50%    | held-search.ts: searches whose ranking wasn't kept                 |
| Notes' text read per search, p95            | > 20     | `heldNow`: re-index lag (jobs.ts), `MAX_HITS`                      |
| Searches that loaded every vector first     | > 30%    | `heldVectors`: each re-index drops the whole held set              |
| Searches that streamed every vector         | > 0%     | `HELD_BYTES`, `nearestStreamed`                                    |
| Chunk vectors compared, p95                 | > 20,000 | `nearestHeld`, chunk size; past the bench's largest record         |
| Explained misses of one fate                | see code | the fate table above                                               |

A group needs 20 searches before it says anything.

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
