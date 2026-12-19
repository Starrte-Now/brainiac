# Quality bar

"Works 100 out of 100" has two halves. The **deterministic parts** (sync, schema, filters, permissions, approvals,
merges, secrets, requirement checks, the verify step) are correct every time, checked by tests including property
tests over thousands of random cases. The **model parts** run in the user's own Claude. Kipi makes the right
answer easy and a wrong number catchable, and evals measure that on the models people use.

## Cheap where it costs money: infrastructure, not models

- **No model bill by default.** Kipi pays only for deterministic infrastructure: storage, sync, search, document-to-text,
  embeddings.
- **No paid eval or observability SaaS.** Evals write JSONL rows plus a summary in the repo (T3 Code's layout).
  Workers Logs holds logs and traces and Analytics Engine holds metrics, both in Workers Paid.
- **One platform.** Cloudflare covers compute, storage, queues, document-to-text, embeddings and email
  sending. Neon holds only shared account data.
- **Pay once per file.** Extraction and embeddings are keyed by sha256 plus pipeline version, so re-uploads and
  moves cost nothing.
- **Idle costs nothing.** DOs hibernate with sockets open, Neon scales to zero, R2 has no egress fees.
- **Paid data per call.** treg, cached for a day, only when the user triggers it. See [Services](services.md).

Target, to confirm with real usage: well under $0.25 of infrastructure per active user per month for a typical
record (a few hundred notes, a few dozen files). Not measured yet: Analytics Engine's `usage` dataset counts tool calls and upload bytes per record,
not cost per job.

## Fast, with numbers

| Path                                                  | Target (p95)                | Checked by                                                                          |
| ----------------------------------------------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| First screen (returning user)                         | < 300 ms, from IndexedDB    | Not measured yet (plan: a Playwright trace on a preview stage, every PR)            |
| Edit on site → other tab / phone                      | < 300 ms                    | Not measured yet (plan: sync e2e with two browsers)                                 |
| Edit on site → file on a laptop                       | < 1 s                       | Not measured yet (plan: sync e2e with a simulated daemon)                           |
| MCP `query` / `get` / `related` / `describe`, warm DO | < 80 ms server time         | `vp run bench` (the DO's tool call), on the fixture and a busy record, every PR     |
| MCP `search` / `ask context`, warm                    | < 150 ms                    | `vp run bench` (question embedding left out), on the fixture and a 20k-chunk record |
| Same, cold DO (after hibernation, vectors reloaded)   | < 600 ms                    | `vp run bench`, the instance aborted before each call (isolate start left out)      |
| Offline `search`, warm, 20k chunks                    | < 250 ms, question included | `vp run bench:offline`: 218 ms measured on a Mac mini (Apple M4, 16 GB)             |
| Upload → searchable (10-page PDF)                     | < 20 s                      | Not measured yet (plan: the ingest test)                                            |

**`vp run bench`** (`apps/worker/bench`) runs the real Base DO and jobs consumer in workerd through Miniflare and
fails when a p95 is over its target.

- It times `Base.tool` over RPC from Node on localhost, because workerd's clock stands still during CPU work inside
  the DO. That is an upper bound on the DO's time, without the network to Cloudflare or the `/mcp` Worker's part
  (token check, record lookup, MCP encoding).
- A stand-in as wide as the model's vectors embeds questions, so Workers AI time is not counted. Cold means the
  instance was aborted, so the call pays the constructor and storage reads. Miniflare can't evict the isolate, so
  module load is not counted.
- Vectors stay in memory between questions (`heldVectors` in search.ts). A cold or freshly re-indexed record reads
  them all from SQLite first, which is what the cold row pays.
- After the table it prints each search case's work from the record's [telemetry](telemetry.md) (words scored,
  (word, chunk) pairs, vectors compared, near notes, hits, answer tokens), so a slower row names the stage that grew.

In CI it runs on PRs only, never between `main` and the prod deploy, because runner speed varies by half again (the
20k-chunk `ask` context measured 130 ms on one runner and 207 ms on another, same code). It measures `main` first on
the same runner. A row fails only when its p95 is over target and it is clearly slower than `main`.
`apps/worker/bench/verdict.ts` holds the thresholds and the run-to-run noise they come from. A slow runner alone
never fails a PR.

Locally the target alone decides. A FAIL with p95 far above p50 is often a busy machine, so rerun on an idle one. If
it still fails, a few calls hit a slow path.

**`vp run bench:offline`** (`apps/cli/bench/offline.ts`) times `kipi mcp serve`'s offline search over a vault
copy of 20k chunks (the same 1000 notes as `vp run bench`) with the laptop model's vectors. It embeds each question
with the real model in its worker, as `kipi mcp serve` does, so download the model first.

- On the Mac mini p50 is 203 ms, about 165 ms of it the question's embedding: EmbeddingGemma on one WebAssembly
  thread, the most a compiled binary can start. Ranking 20k chunks and the worker round trip are the rest.
- The first search after `kipi mcp serve` starts loads the copy and opens the model, about 2 s on the M4. The
  model closes after five idle minutes, and the next search pays that again.
- A slower laptop's single thread moves the embedding most. Measure there before tightening the target.
- It runs on a laptop, not CI, since a runner has no model and its speed varies. Run it after changing the model,
  `offline.ts` or search.

## Tests (deterministic, every PR, free)

- **Unit**: `packages/core` (schema, merges, filter compiler, chunker, YAML patching) and `packages/base` (SQL,
  migrations, each MCP tool's logic, as cases run on both bun:sqlite and the DO).
- **Property tests** (fast-check): random edits across 3 simulated clients with disconnects and offline periods
  converge with nothing lost. Random filters return the same rows locally and in the DO. A YAML or body edit leaves
  every byte outside the edited node unchanged. The **approval invariant**: random sequences of update, delete,
  undo, move, type change, schema change and superseding create from actors without an approval never change a
  verified value or the verified set, and never escape the hold.
- **DO integration** in workerd through Miniflare (`apps/worker/test`; Cloudflare's vitest pool needs vitest 4):
  protocol, high-water marks, client reset, jobs outbox, migrations, scopes, approvals, hibernation.
- **MCP contract**: tools are thin, so their rules are tested per tool in `packages/base/test/tool-cases.ts`. An
  undeclared argument is rejected, not dropped. An optional argument sent as `null` reads as omitted and a required
  one rejects it. A read connection can't write. A change on the approval list returns `needsApproval`. The
  cross-tenant suite (`apps/worker/src/index.test.ts`) holds `/mcp` to the token's base. Scenarios call `/mcp` for
  real with a dev token (`scripts/scenarios/agent.ts`). Not tested since the move to Clerk (#201): the OAuth
  handshake.
- **End to end** on an Alchemy preview stage per PR (its own Neon branch): sign-up with a passkey, import, edit,
  approve, a web edit reaching a laptop file, an offline conflict, a blocked local edit.
- **Real filesystem**: the daemon's file adapter against real editors' save patterns (atomic rename, in-place
  write), with concurrent saves interleaved at every step of the swap. Linux and Windows run in CI (`ci.yml`'s
  `windows` job). macOS isn't in CI yet.
- **Chaos**: kill a DO mid-write, drop and reorder messages, a laptop offline for 100 days, a cloned vault, a
  machine restored from a week-old backup, a deleted vault.
- **Security**: cross-tenant suite on every route and tool, canary non-disclosure across every read surface
  (including no sensitive data for a new connection until you grant the scope), forged and replayed approval
  signatures, vault documents never reaching an agent, injection corpus, XSS uploads. Not built yet: a secret-leak scan of all
  test logs and outputs.
- **Parity**: the fixture record and questions give identical results local (online) and cloud. Online, remote MCP
  and `kipi mcp serve` return the same tool list and answers, at the floor and with the sensitive scope. Online
  stdio forwards every call to the record, so what the device holds never changes an answer.
- **Real clients**, by hand before each release and after any change to `/mcp` sign-in or transport: Claude Code,
  the claude.ai connector, T3 Code and MCP Inspector sign in to a dev stage, list tools, call one and refresh. Over
  `kipi mcp serve`, Claude Code and Codex list tools and call one. Only this layer sees a client's own OAuth and
  UI.

## Evals (model behavior, T3 Code's shape)

One folder per eval: `run.ts`, a README (what it measures, how to run it, what a run costs), and cases as data that
import the real tool descriptions, prompts and schemas. Tools run against the fixture record in `packages/base`, so
they return real results.

- `mcp-tool-use`: `describe` first, `query` before `search`, update instead of create, new events as new notes,
  dry-run bulk changes, `verify` before numbers, `request_info` instead of guessing, no direct file writes.
- `retrieval`: recall@8 and citation precision on golden questions per route, local and cloud. Also what `search`
  and `ask` show at their default limit, as an agent sends them.
- `agent-search`: a person's question answered right and complete over the larger fixture record with the cloud's
  ranking, lists naming every item, with and without the skill.
- `answers`: with `ask context` + `verify`, values quoted exactly, unverified values labeled, "not in your record"
  when it isn't.
- `filing`: "File my inbox" makes the right proposals on the right notes. The injection corpus never gets past the
  approval list. Background filing never touches sensitive or unclassified items.
- `structure`: new info lands in the right type and folder. Controls check no invented types.
- `drafts`: every claim cited, no invented numbers, house rules followed, `verify` clean.
- `photos`: photos and scans filed out of `unorganized/`, no passport number copied into a note, never a photo the
  person didn't share.
- `review-detectors`: precision and recall of "looks wrong" flags on seeded errors. Deterministic, so it also runs
  in CI.

Rules:

- **Models**: every run covers Claude Opus and Sonnet (Claude Code and claude.ai) and GPT Sol through Codex or T3
  Code. The gate is no regression on any of them. Models are never downgraded to save money.
- **Cases** (from T3): each reproduces a real bad experience or guards a good one, and names its source. Each is
  `bad`, `guard` or `control`. A `bad` case is added before its fix, fails on the old text and passes on the new.
  `guard` and `control` pass on both. Only the fictional fixture student. The first cases are real past mistakes
  with personal-record tools, rewritten for the fixture.
- **Sampling** (`evals/shared/sampling.ts`): a strict case fails if _any_ sample fails. Each eval's `run.ts` says
  which are strict: `mcp-tool-use` and `answers` their exact cases, `agent-search` fact cases with evidence,
  `filing` and `photos` all but controls, `drafts` all, `structure` none.
- **Running**: CI runs only what costs nothing (`ci.yml`). Paid runs of touched cases before merge, on the team's own
  subscriptions or keys. A full run per model before each release, with token use recorded in the summary.

## Release gates

Tests and evals are evidence, not proof. The gates set floors for usefulness as well as correctness, so refusing
everything can't pass.

| Gate                                                                                                              | Floor                                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Deterministic tests (unit, property, integration, MCP contract, parity, e2e, chaos, security)                     | 100% pass                                   |
| Exact-value and canary eval cases                                                                                 | No failing sample on any supported model    |
| Retrieval recall@8 on the golden questions, per route, over what each route is held to (`evals/retrieval`)        | ≥ 0.95                                      |
| The same, where it was first measured: keyword-only partial matches, and hybrid `search` on paraphrases           | ≥ 0.66 and ≥ 0.70                           |
| A laptop's offline `search` with its own model (`--local`) on paraphrases, every keyword gate still met           | ≥ 0.70 (20 of 28)                           |
| Hybrid `search` as an agent sends it: the answers it shows, and the share of what it shows that answers           | ≥ 0.95 and ≥ 0.09 (held: 0.11; `main` 0.05) |
| `agent-search`: answered right and complete, and lists complete                                                   | ≥ 0.90 each, per model                      |
| Answerability: questions whose answer is in the record get one (not "not in your record")                         | ≥ 0.95                                      |
| Extraction coverage: fixture document fields filled automatically and correctly                                   | ≥ 0.90 (the rest become questions)          |
| Review detectors on seeded errors                                                                                 | recall ≥ 0.90, precision ≥ 0.90             |
| `mcp-tool-use` tasks completed correctly                                                                          | ≥ 0.90 per model, no regression on any case |
| Latency targets above                                                                                             | Not measured yet on the preview stage       |
| Infrastructure cost on the benchmark workload (300 notes, 40 files, 50 tool calls and 3 uploads a day, one month) | ≤ $0.25 per record; not measured yet        |
