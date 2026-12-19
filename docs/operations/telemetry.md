# Search telemetry

How agents search records, what the answers cost them to read, and where search misses. Measured on every stage
with no record content leaving the record.

## What is recorded, and what never is

One point goes to the stage's `search` Analytics Engine dataset ([telemetry.ts](../../apps/worker/src/telemetry.ts))
for every `search` and `ask` context an agent runs. Another goes for every `get`, `query`, `related` or search
within ten minutes of the same connection's last search (`followUp`, from the audit rows in
[audit.ts](../../packages/base/src/audit.ts) that mark searching calls). It counts the notes it opened that the
search had shown, and those it hadn't. Opening a note the search never showed is a miss. A search straight after a
search is the agent asking again. `ask` in `verify` mode searches nothing and counts as neither.

A point holds counts and labels only:

- **What `search()` did** ([`Trace`](../../packages/base/src/search.ts)): the question's words, how many were
  scored, how many no note holds, (word, chunk) pairs scored, the keyword pool, notes judged by meaning, chunk
  vectors compared (`compared`), how many were near, how many the near floor hid, and notes whose text it read to
  say what they hold (`reads`, the slow path). `vectors` says where vectors came from: `held` in memory, `loaded`
  from SQLite first (the record just woke or an edit was re-indexed), or `streamed` from SQLite (too large to hold).
- **What it showed**: hits by `matched` label, neighbors, and the answer's length and estimated tokens (four
  characters each).
- **A `cost` point beside it**: the answer's characters by part (`Parts` in tools.ts: hits, hits holding none of
  the question's words, notes of kinds the question names, `me.md`, linked notes, fixed text), and the z of the
  least near meaning-only hit (`zMeaningMin`). It is a separate point because Analytics Engine takes at most 20
  doubles a point and throws past that. search-stats.test.ts holds every layout to it.
- **The question's embedding**: `ok`, `skipped` or `failed`, and its milliseconds.
- **Who asked**: the question's writing system (`latin`, `bengali`, `mixed`...) and the client app (the host of an
  MCP client's metadata URL, `local`, or `cli`).

Never the question, a note, a title, a path or an id from the record ([the contract](../internals/contract.md)).
What of them leaves is the samples below. The record's id is the point's index, as in the usage dataset, so
Analytics Engine samples per record and one busy record can't drown the rest.

Counts, not times, describe the search: workerd's clock stands still during CPU work, so a time measured inside the
Durable Object reads near zero. The bench times calls from outside.

**Surfaces.** `/mcp` is counted, including `kipi mcp serve` online, which forwards there (as `cli`). A local
copy answering offline writes nothing, having nowhere to send it; `vp run bench:offline` covers its speed. The
site's palette filters synced notes without calling search, and the extension only fills forms.

## Why a result was there, and why another wasn't

Each search keeps a `Why` for every note and page the fusion held ([search.ts](../../packages/base/src/search.ts)):
its place after fusion; its keyword rank, the share of the question it holds and which words (`holds`, by place in
`questionSlots`); its meaning rank and z-score (deviations above the mean, with `NEAR_Z` the floor); and its fate,
`shown`, `far` (hidden by the near floor), `limit`, or `gone` (deleted or out of sight before its snippet was cut).
Each answer also gives each entry's cost (`Spent` in tools.ts). So a wrong hit names the ranking that lifted it:
`words` with a small share is one common word, `meaning` just over `NEAR_Z` is padding.

A note opened after a search that hadn't shown it gets what kept it out (`whyMissed`):

| Fate       | What happened                                                           | Where to look                                    |
| ---------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| `far`      | fused, then hidden by the near floor: far in meaning, some words only   | `NEAR_Z`                                         |
| `limit`    | ranked in, past the limit                                               | the limit, RRF weights, `share * share`          |
| `gone`     | deleted or out of sight between ranking and snippet                     | `snippetOf`, `project`                           |
| `budget`   | search or the question brought it, `ask` had no room                    | `CONTEXT_CHARS`                                  |
| `kinds`    | the question named its kind, which had more notes than `ask` lists      | `KIND_NOTES`                                     |
| `unranked` | neither ranking reached it; `meaning` says where it stood, if kept      | `slotsOf`, `FILLER`, the glossary, `EMBED_MODEL` |
| `novector` | no word found it and it had no vector, or was out of the search's scope | the jobs outbox, embedding failures              |

The record keeps each connection's last ranking (ids, ranks, z-scores; no snippets or question) until its next
search, in `last_searches` ([held-search.ts](../../packages/base/src/held-search.ts)), so a reason survives the
Durable Object sleeping or restarting in between. The meaning ranking keeps its first 1,000 places. Past them a note
is `unranked` without its standing, since one it saw can't be told from one it never did. Telemetry counts misses by
fate, and samples carry each one. search-stats prints how many misses had a reason, over points written since
misses were counted (`layout` "2"; `vectors` marks search points with the newer columns).

## Samples ("Help improve search")

Counts say a search went wrong, not what it was asked. For that, each record sends samples unless the person turned
them off on their account page ([sharing.ts](../../packages/base/src/sharing.ts), contract §5):

- **Per `search` or `ask` context**: the question redacted inside the record
  ([redact.ts](../../packages/core/src/redact.ts)); each hit's type, `matched`, a normal note's redacted title, its
  `Why` and cost; the answer's size; the `Trace`; the client. A hit `ask` ranked but cut from its answer says why
  (`cut`: `budget` or `kinds`).
- **Per follow-up that opened notes search hadn't shown**: those notes the same way, each with its fate
  (`kind: "missed"`, with `after` and `conn` naming the search's `at` and connection).

They go to Neon's `search_samples` ([samples.ts](../../apps/worker/src/samples.ts)) after the answer, never awaited
on a tool call. They are kept 30 days and deleted the moment the person turns sharing off. A sample made before that
is refused: `bases."searchSharing"` holds the record's sharing revision only while sharing is on. Agents can't read
or change the setting. Only the person's site session can, and turning it on again takes their passkey.

`vp run search-samples --stage <stage>` (`--missed`, `--costly`, `--again`, `--json`) prints one block per search:
a line per hit with fused rank, standings and cost; what the answer spent by part; the search's work; and each note
opened after it that it left out, with its fate. `w4:0.33[1]` is keyword rank 4 holding 0.33 of the question by its
second word. `m2:z1.10` is meaning rank 2 at z 1.10. Each sample names its connection by a short hash and says how
long after that connection's last search it came, straight after it or after a read. `--again` chains an agent's
searches asked within ten minutes of each other, with each one's cost:

```
2026-12-09T10:00 b1aaaa/c0nn ask/hybrid claude.ai "every job I had" 4.1k chars (asked 12s after the last search, straight after it)
  #1 TestScore meaning f1 w- m1:z1.04 1.9k
  spent: hits 1.9k (meaning-only 1.9k), kinds 1.4k, me 300, linked 2 notes 300, fixed 200
  work: words 3/3 scored, 0 absent, 40 pairs, 0 reads; 6 near of 50, 9 hidden as far; 140 chunk vectors compared, held
  missed (opened by get) Role "Research assistant": far f23 w4:0.33[1] m31:z0.60
```

## Reading it

```sh
vp run search-stats --stage prod             # last 7 days; prod reads with Doppler prd's CLOUDFLARE_LOGS_TOKEN
vp run search-stats --stage pr-74 --since 2d --json
```

It prints one row per tool, script and client (searches, share that showed nothing, keyword-only, failed
embeddings, questions the keyword budget cut, median hits, tokens p50 and p95, pairs p95, embedding p95, share the
near floor hid, chunk vectors compared p95, shares that loaded or streamed every vector), what agents call right
after a search, and findings. A finding is a number past its bar, with the code that decides it. A group needs 20
searches before it reports anything. The output holds no record content, so it can go in an issue.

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

## When someone reports that search gave garbage

1. `vp run search-stats --stage <stage> --json`: is it everyone, one script, one client or one tool, and which fate
   do the misses have?
2. `vp run search-samples --stage <stage> --missed` (or `--costly`): the searches that went wrong, each hit's why
   and each miss's fate.
3. Under `doppler run`, `vp run search-explain "<the question>" --hybrid --why <path>` replays the question on the
   retrieval eval's record: every note the fusion held, the words that lifted it, each ranking's place, its fate and
   cost, and what `ask` left out and why. Change search.ts and rerun.
4. `vp run eval:agent-search` ([README](../../evals/agent-search/README.md)): each failed item is `unseen` (no tool
   answer held it, so search's fault) or `dropped` (the agent read it and left it out, so the description's or the
   skill's). Each sample's `-searches.ndjson` has every call with its trace and the notes it showed.
5. Turn the miss into a failing retrieval eval case ([evals/retrieval](../../evals/retrieval/README.md)), fix it,
   and run `vp run bench`. It prints each search case's work beside its p95, so a fix that buys answers with time
   shows which stage grew.
