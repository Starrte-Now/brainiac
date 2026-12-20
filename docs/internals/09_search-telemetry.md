# Search telemetry

Search telemetry says how agents search records, what the answers cost them to read, and where search misses. Points
carry counts and labels only, and no record content leaves the record with them. Samples of the questions
themselves leave only redacted, only while the person allows it. Reading the numbers is in the
[observability runbook](../operations/02_observability.md).

## What a point holds

[`telemetry.ts`](../../apps/worker/src/telemetry.ts) writes one point to the stage's `search` dataset for every
`search` and `ask` context an agent runs. Today the dataset is Cloudflare Analytics Engine.

- **A search point** says what `search()` did ([`Trace`](../../packages/base/src/search.ts)): words scored and absent,
  pairs scored, notes judged by meaning, vectors compared, how many were near and how many the near floor hid, notes
  whose text it read (the slow path), and where its vectors came from. It also says what the answer showed, by
  `matched` label, and its estimated tokens.
- **A cost point** beside it splits the answer's characters by part (`Spent` in
  [`tools.ts`](../../packages/base/src/tools.ts): hits, meaning-only hits, notes of named kinds, `me.md`, linked notes,
  fixed text).
- **A follow-up point** goes for every `get`, `query`, `related` or search within ten minutes of the same connection's
  last search. It counts the notes it opened that the search had shown, and those it hadn't. Opening a note the
  search never showed is a miss. A search straight after a search is the agent asking again. `ask` in `verify` mode
  searches nothing and counts as neither. The audit rows in [`audit.ts`](../../packages/base/src/audit.ts) mark which
  calls searched, so a follow-up can be matched to its search.
- **Who asked** is a label: the question's writing system and the client app (the host of an MCP client's metadata
  URL, `local`, or `cli`).

Rules for the columns:

- **Columns are only added at the end.** [`search-stats.ts`](../../scripts/search-stats.ts) reads them by name from
  `LAYOUT`, so a column is never moved or removed. Analytics Engine throws past 20 doubles a point, so a kind that
  needs more gets a kind of its own (that is why `cost` is separate), and `search-stats.test.ts` holds every layout to
  the limit.
- **Counts, not times.** The runtime's clock stands still during CPU work inside the record, so a time measured there
  reads near zero ([Architecture](./02_architecture.md)). The bench times calls from outside. The question's embedding
  is the one time recorded, because it waits on the network, and the clock moves across I/O.
- **The record id is the index.** The dataset samples per index, so one busy record can't drown the rest.

## What is never recorded

A point never holds the question, a note, a title, a path or an id from the record ([contract](./01_contract.md) §5).
What of them leaves is the samples below.

- **Telemetry never fails the call it watches.** `callTool` catches and logs anything that goes wrong observing a
  search, and the call returns as if nothing was watched.
- **Only `/mcp` is counted**, including `kipi mcp serve` online, which forwards there (as `cli`). A local copy
  answering offline writes nothing, having nowhere to send it, and `vp run bench:offline` covers its speed. The site's
  palette filters synced notes without calling search, and the extension only fills forms.

## Why a result was there, and why another wasn't

Each search keeps a `Why` for every note and page the fusion held ([`search.ts`](../../packages/base/src/search.ts)):
its place after fusion, its keyword rank and the share of the question it holds, its meaning rank and z-score
(deviations above the mean, with `NEAR_Z` the floor), and its fate. Each answer also gives each entry's cost. So a
wrong hit names the ranking that lifted it: `words` with a small share is one common word, and `meaning` just over
`NEAR_Z` is padding.

A note opened after a search that hadn't shown it gets the fate that kept it out (`whyMissed`):

| Fate       | What happened                                                              |
| ---------- | -------------------------------------------------------------------------- |
| `far`      | Fused, then hidden by the near floor: far in meaning, holding some words   |
| `limit`    | Ranked in, past the limit                                                  |
| `gone`     | Deleted or out of sight between ranking and snippet                        |
| `budget`   | Search or the question brought it, and `ask` had no room                   |
| `kinds`    | The question named its kind, which had more notes than `ask` lists         |
| `unranked` | Neither ranking reached it                                                 |
| `novector` | No word found it and it had no vector, or it was out of the search's scope |

- **The last ranking survives a sleep.** The record keeps each connection's last ranking (ids, ranks and z-scores, with no
  snippets or question) in `last_searches` until its next search
  ([`held-search.ts`](../../packages/base/src/held-search.ts)), so a reason survives the record sleeping or
  restarting in between.
- **Only the head of the meaning ranking is kept.** Past it a note is `unranked` without its standing, since one the
  search saw can't be told from one it never did.
- **Old points have no fates.** Follow-up points written before misses were counted read as unexplained (`layout` is
  `"2"` on the newer ones), so search-stats counts the explained share only over newer points.

## Samples ("Help improve search")

Counts say a search went wrong, not what it was asked. For that, each record sends samples unless the person turned
them off on their account page. What may leave, and the consent rules, are the [contract](./01_contract.md)'s, §5.

- **The record redacts before anything leaves.** [`sharing.ts`](../../packages/base/src/sharing.ts) builds each
  sample and [`redact.ts`](../../packages/core/src/redact.ts) redacts the question inside the record. A sample per
  `search` or `ask` context holds the redacted question, each hit's type, `matched`, a normal note's redacted title,
  its `Why` and cost, the answer's size, the `Trace` and the client. A hit `ask` ranked but cut from its answer says
  why (`budget` or `kinds`).
- **Misses are sampled too.** A follow-up that opened notes the search hadn't shown sends those notes the same way,
  each with its fate, tied to the search by its time and a short hash of the connection.
- **Samples never slow a call.** They go to `search_samples` in the shared database
  ([`samples.ts`](../../apps/worker/src/samples.ts)) after the answer, never awaited on a tool call.
- **Turning sharing off wins every race.** Samples are kept 30 days and deleted the moment the person turns sharing
  off. The record's row in the shared database holds its sharing revision only while sharing is on, and a sample
  made under another revision is refused, so a sample in flight when sharing turned off is never kept.
- **Only the person changes the setting.** Agents can't read or change it. Only the person's site session can, and
  turning it on again takes their passkey.

The bar each finding is judged against is set in `findings` in
[`search-stats.ts`](../../scripts/search-stats.ts), beside the code each finding points to. See
[Retrieval](./05_retrieval.md) for the ranking these numbers describe, and the [quality bar](./10_quality-bar.md) for
the bench and evals that check a fix.
