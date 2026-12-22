# Quality bar

"Works 100 out of 100" has two halves. The deterministic parts (sync, schema, filters, permissions, approvals,
merges, secrets, requirement checks, the verify step) are correct every time, and tests prove it, including
property tests over thousands of random cases. The model parts run in the person's own Claude. Kipi makes the
right answer easy and a wrong number catchable, and evals measure that on the models people use.

## Fast, with numbers

| Path                                                      | Target (p95)                | Checked by                                                                             |
| --------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------- |
| First screen (returning user)                             | < 300 ms, from IndexedDB    | Not measured yet (plan: a Playwright trace on a preview stage, every PR)               |
| An edit on the site reaching another tab or phone         | < 300 ms                    | Not measured yet (plan: sync e2e with two browsers)                                    |
| An edit on the site reaching a file on a laptop           | < 1 s                       | Not measured yet (plan: sync e2e with a simulated daemon)                              |
| MCP `query`, `get`, `related` and `describe`, warm record | < 80 ms server time         | `vp run bench` (the record's tool call), on the fixture and a busy record, every PR    |
| Merging two edited 10,000-line bodies                     | < 80 ms                     | `vp run bench` (the merge alone, inside the record)                                    |
| MCP `search` and `ask` context, warm                      | < 150 ms                    | `vp run bench` (question embedding left out), on the fixture and a 20k-chunk record    |
| MCP `draft` for a form, warm                              | < 150 ms, < 400 ms at 20k   | `vp run bench`: up to four searches in one call, on a busy and a 20k-chunk record      |
| Same, cold record (after hibernation, vectors reloaded)   | < 600 ms                    | `vp run bench`, the instance aborted before each call (process start left out)         |
| Offline `search`, warm, 20k chunks                        | < 250 ms, question included | `vp run bench:offline`: 218 ms on an Intel i7-13700H laptop, 183 ms on a Mac mini (M4) |
| Upload to searchable (10-page PDF)                        | < 20 s                      | Not measured yet (plan: the ingest test)                                               |

[`bench.ts`](../../apps/worker/bench/bench.ts) holds the same targets in code. Change both together.

| Check                 | Run                    | Source                                                         |
| :-------------------- | :--------------------- | :------------------------------------------------------------- |
| The record's tools    | `vp run bench`         | [`apps/worker/bench`](../../apps/worker/bench)                 |
| Offline laptop search | `vp run bench:offline` | [`apps/cli/bench/offline.ts`](../../apps/cli/bench/offline.ts) |

Run `vp run bench` after changing a record's queries, search or tools, and `vp run bench:offline` after changing
the laptop's model, `offline.ts` or search.

### What `vp run bench` measures

It runs the real record and jobs consumer in the production runtime locally (workerd through Miniflare) and fails
when a p95 is over its target.

- **Both ways `ask` answers.** `ask context` is whole notes and `ask passages` is the default
  ([Retrieval](./05_retrieval.md#context-as-passages)), each with a short and a long question on the 20k-chunk record.
- **An upper bound on the record's time.** It times `Base.tool` over RPC from Node on localhost, because workerd's
  clock stands still during CPU work inside the record. The network and the `/mcp` handler's own part (token
  check, record lookup, MCP encoding) are left out.
- **No embedding model time.** A stand-in as wide as the model's vectors embeds questions. Cold means the instance
  was aborted, so the call pays the constructor and storage reads. Miniflare can't evict the isolate, so module
  load is not counted either.
- **Cold pays the vector load.** Vectors stay in memory between questions (`heldVectors` in
  [`search.ts`](../../packages/base/src/search.ts)). A cold or freshly re-indexed record reads them all from
  storage first, which is what the cold row pays.
- **A slower row names its stage.** After the table it prints each search case's work from the record's
  [telemetry](./09_search-telemetry.md), so a row that grew shows which step grew.

**CI compares against `main` on the same runner.** Runner speed varies by half again (the 20k-chunk `ask` context
measured 130 ms on one runner and 207 ms on another, same code). So the bench runs on PRs only, never between
`main` and the prod deploy, and measures `main` first. A row fails only when its p95 is over target and it is
clearly slower than `main`. [`verdict.ts`](../../apps/worker/bench/verdict.ts) holds the thresholds and the
run-to-run noise they come from. A slow runner alone never fails a PR. A row `main` doesn't have yet is judged by
the row its `against` names, such as `ask passages` by `ask context`.

**Locally the target alone decides.** A FAIL with p95 far above p50 is often a busy machine, so rerun on an idle
one. If it still fails, a few calls hit a slow path.

### What `vp run bench:offline` measures

It times `kipi mcp serve`'s offline search over a vault copy of 20k chunks (the same 1000 notes as `vp run bench`)
with random vectors of the laptop model's size. It embeds each question with the real model, as `kipi mcp serve` does, so
download the model first.

- **The target is for a question it hasn't seen.** Each part is timed inside the same search, and five questions asked
  over and over are a row of their own, so nothing kept from the last answer can flatter it.
- **The question's embedding is most of it.** About two thirds of a short question's embedding takes the same time
  however long it is (139 ms at 8 tokens, 170 at 16, 353 at 64 on the M4). That fits ONNX Runtime's WebAssembly build
  unpacking the model's 4-bit weights for every question, though that wasn't profiled. Threads share the work, so
  `kipi mcp serve` gives it up to three ([`runtime.ts`](../../apps/cli/src/runtime.ts)). The daemon's indexing stays
  on one.

  | p95 over 20k chunks                  | one thread           | three threads  |
  | ------------------------------------ | -------------------- | -------------- |
  | Intel i7-13700H laptop, Linux, on AC | 435 ms               | 218 and 202 ms |
  | Apple M4 Mac mini, 16 GB             | 224 ms, repeats only | 183 ms         |

  With all 20 of the laptop's hardware threads already busy, an embedding took 312 ms (p50) on three threads and 614 on one. A
  fourth thread was slower on the M4, and six were slower on the Intel. The numbers a question becomes are the same.

- **A laptop that can't start threads answers on one.** That costs its first question a little over 5 s more, and again
  after the offline model is turned off and on. Closing it when idle doesn't forget.
- **The first search pays the load.** Loading the copy and opening the model takes about 2 s on the M4 and 3.2 s on the
  Intel laptop, 1.4 s of it opening the model. The model closes after five idle minutes, and the next search pays that again.
  The bench's process uses about 1.1 GB at its most, with one thread or three.
- **Laptop only.** A CI runner has no model and its speed varies.

## Tests

### What to test

- **A bug fix starts with a test that fails on `main`.** A bug a person sees on the site can get a
  [scenario](#scenarios) instead. A purely visual bug gets before and after screenshots and no test.
- **Test behaviour that can break:** sync and merges, permissions and approvals, secrets, parsing, migrations,
  and the logic a bug fix changed.
- **Leave out** what types already guarantee, copy text, and mock-call mirrors.
- **Extend before you add.** When an existing test or table covers the behaviour, add a case there. Test at one
  layer, the lowest one that fails on `main`.
- **Record logic runs on both engines.** Cases in [`packages/base/test`](../../packages/base/test) run on
  bun:sqlite and on the record's store, which is how the local copy and the cloud stay one product.

### Waiting for work

A test that needs a timeout or a second try to pass is wrong. Wait for the thing itself: await the promise or
event, drain the queue or the jobs outbox, or advance fake timers (`vi.useFakeTimers`) past the code's own
timers. Lint enforces it in test files:

- **No sleeps, frame waits or wall-clock timing** (`kipi/no-real-time-in-tests`). `setTimeout`, `setInterval`,
  `sleep`, `waitForTimeout`, `requestAnimationFrame`, `transitionend` and `animationend` listeners, and
  `performance.now()` all fail. Assert on events and counts, not on elapsed time.
- **No polling loops** (`kipi/no-polling-loop-in-tests`). A `while`, `do ... while` or `for (;;)` that awaits is a
  poll. Reading a stream to its end is the one honest awaiting loop: disable the rule on that line with a reason.
- **No per-test timeout, retry or repeats** (`kipi/no-test-timeout-or-retry`). The project timeout is the ceiling
  and its retry is 0 ([`vite.config.ts`](../../vite.config.ts)). Flaky tests are fixed, not retried.
- **Start slow things once per file.** A database, a Worker or the linter started for each test slows every suite on
  the runner, and the 5 second ceiling then fails whichever test is longest. Postgres suites share
  [`testPostgres()`](../../apps/worker/test/postgres.ts), which empties it between tests. A property's runs start
  from the same record, so a later run doesn't carry what the earlier ones wrote.
- **A skipped test names its issue** (`kipi/no-unreasoned-skip`). `skip`, `todo`, `fails`, `skipIf` and `runIf`
  need `// quarantine: #<issue> <why>` on the line above. `.only` fails in CI.

### Sync, end to end

`vp run e2e:sync` starts the standalone server and runs the real daemon on a real folder. It changes notes and files on
both sides, takes the laptop offline, kills the daemon at different moments, then compares every note. It prints how
long each change took to reach the other side. CI runs it on Linux and Windows for each PR, and on macOS too on `main`. The times are for reading, not a
gate: a runner's speed varies.

### Browser tests

Behaviour that needs a real browser (focus, keys, pointer, a component wired to its hooks) gets a
`*.browser.test.tsx` beside the component. Logic stays in node tests.

- The extension's `fill.browser.test.ts` runs there too: only a real browser empties a date box it can't read.
- `vp run test:browser` runs them in headless Chromium. `vp test run` skips them.
- Render with `await using screen = await render(<X />)` from
  [`apps/web/test/render.tsx`](../../apps/web/test/render.tsx), so the component unmounts even when the test
  fails.
- Assert with `expect.element` or `vi.waitFor`. With fake timers on, `vi.waitFor` advances them.
- The worktree setup installs Chromium. Elsewhere, run `pnpm exec playwright install --only-shell chromium` once
  per machine.

### Scenarios

Scenarios in [`scripts/scenarios`](../../scripts/scenarios) drive a real browser against a stage. Each starts
from a fresh account on the fixture student's seeded record. [`agent.ts`](../../scripts/scenarios/agent.ts) is a
scripted MCP agent on that account, so the agent's side of a flow runs at no model cost. CI runs every scenario on
each PR's preview stage.

```sh
vp run e2e --stage <pr-n|local>                                            # run all
vp run scenarios:prove <scenario> --at "<step>" --stage <pr-n|local>   # prove a fix
```

- **A proof fails on the base at the named step and passes on the fix.** Failing at another step, or before the
  first one, proves nothing. Without `--base-stage`, `scenarios:prove` deploys the base commit to a throwaway dev
  stage and removes it afterwards.
- Add a new scenario to [`scripts/scenarios/index.ts`](../../scripts/scenarios/index.ts).
- `vp run e2e:extension --stage <stage>` loads the built extension in full Chromium and fills a portal's login
  after a passkey approval.

### Test layers

Every layer below runs on every PR for free, except the last.

- **Unit.** [`packages/core`](../../packages/core) (schema, merges, filter compiler, chunker, YAML patching) and
  [`packages/base`](../../packages/base) (SQL, migrations, each MCP tool's logic).
- **Property tests** (fast-check). Random edits across 3 simulated clients with disconnects and offline periods
  converge with nothing lost. Random filters return the same rows locally and on the record. A YAML or body edit
  leaves every byte outside the edited node unchanged. The approval invariant: random sequences of update,
  delete, undo, move, type change, schema change and superseding create from actors without an approval never
  change a verified value or the verified set, and never escape the hold.
- **Record integration** in workerd ([`apps/worker/test`](../../apps/worker/test)): protocol, high-water marks,
  client reset, the jobs outbox, migrations, scopes, approvals, hibernation.
- **MCP contract.** Tools are thin, so their rules are tested per tool in
  [`tool-cases.ts`](../../packages/base/test/tool-cases.ts). An undeclared argument is rejected, not dropped. An
  optional argument sent as `null` reads as omitted and a required one rejects it. A read connection can't write.
  A change on the approval list returns `needsApproval`. The cross-tenant suite holds `/mcp` to the token's base.
  Not tested: the OAuth handshake ([Security](./07_security.md) lists what is unproven against Clerk).
- **Scenarios** on each PR's preview stage (above).
- **Kills** ([`kills.ts`](../../apps/cli/test/kills.ts)). A daemon is killed at every step of every kind of write,
  with a one-step swap and with Windows' two-step one. The person then does nothing, saves again or deletes the file,
  and a new daemon starts twice. Both sides must end up the same, with nothing lost, doubled, refused or left behind.
  Each run makes about 420 kills, or as many as fit in a minute on a slow machine. All 1,400 run with `bun test/kills-bun.ts 0 1 --all` in `apps/cli`, after a
  change to how the daemon writes.
- **Real filesystem.** The daemon's file adapter against real editors' save patterns (atomic rename, in-place
  write), with concurrent saves interleaved at every step of the swap. Linux and Windows run in CI. macOS isn't
  in CI yet.
- **Chaos** ([`chaos.test.ts`](../../packages/sync/test/chaos.test.ts) and the record suites): a record killed
  mid-write, dropped and reordered messages, a laptop offline for 100 days, a cloned vault, a machine restored from
  a week-old backup, a deleted vault.
- **Security.** The cross-tenant suite on every route (MCP tools are not in it yet), canary non-disclosure across every read surface
  (including no sensitive data for a new connection until the person grants the scope), forged and replayed
  approval signatures, vault documents the person didn't share never reaching an agent, the injection corpus, and XSS uploads. Not built
  yet: a secret-leak scan of all test logs and outputs.
- **Parity.** The fixture record and questions give identical results local (online) and cloud. Remote MCP and
  `kipi mcp serve` return the same tool list and answers, at the floor and with the sensitive scope. Online stdio
  forwards every call to the record, so what the device holds never changes an answer.
- **Real clients, by hand** before each release and after any change to `/mcp` sign-in or transport: Claude Code,
  the claude.ai connector, T3 Code and MCP Inspector sign in to a dev stage, list tools, call one and refresh.
  Over `kipi mcp serve`, Claude Code and Codex list tools and call one. Only this layer sees a client's own OAuth
  and UI.

## Evals (model behavior, T3 Code's shape)

Evals check how real models behave with Kipi's model-facing text: tool descriptions and schemas, tool results, the
agent skill and prompts. [`evals/README.md`](../../evals/README.md) owns the folder shape and the rules for
cases. Read it before changing that text. Each eval runs as `vp run eval:<name>` against the fixture record, so
its tools return real results.

- `forms`: whole application forms filled from the record, from a quick apply to a student visa. Every field right or
  left empty, never made up, with each failure's cause and what the form took in calls.
- `mcp-tool-use`: `describe` first, `query` before `search`, update instead of create, new events as new notes,
  dry-run bulk changes, `verify` before numbers, `request_info` instead of guessing, no direct file writes.
- `retrieval`: recall@8 and citation precision on golden questions per route, local and cloud. Also what `search`
  and `ask` show at their default limit, as an agent sends them.
- `agent-search`: a person's question answered right and complete over the larger fixture record with the cloud's
  ranking, lists naming every item, with and without the skill.
- `answers`: with `ask` context and `verify`, values quoted exactly, unverified values labeled, "not in your
  record" when it isn't.
- `filing`: "File my inbox" makes the right proposals on the right notes. The injection corpus never gets past the
  approval list. Background filing never touches sensitive or unclassified items.
- `structure`: new info lands in the right type and folder. Controls check no invented types.
- `drafts`: every claim cited, no invented numbers, house rules followed, `verify` clean.
- `photos`: photos and scans filed out of `unorganized/`, no passport number copied into a note, never a photo the
  person didn't share.
- `review-detectors`: precision and recall of "looks wrong" flags on seeded errors. Deterministic, so it also runs
  in CI.

Rules:

- **Models.** Every run covers Claude Opus and Sonnet (Claude Code and claude.ai) and GPT Sol through Codex or T3
  Code. The gate is no regression on any of them. Models are never downgraded to save money.
- **Strict cases fail on any failing sample** ([`sampling.ts`](../../evals/shared/sampling.ts)). Each eval's
  `run.ts` says which are strict: `mcp-tool-use` and `answers` their exact cases, `agent-search` fact cases with
  evidence, `filing` and `photos` all but controls, `drafts` all, `structure` none.
- **Running.** CI runs only what costs nothing. Paid runs of touched cases happen before merge, on the team's own
  subscriptions or keys. A full run per model happens before each release, with token use recorded in the
  summary.
- **Context budget.** What every agent session loads (tool descriptions and schemas, the skill) has a budget in
  [`context-budget.json`](../../evals/context-budget.json). CI fails a PR that grows it unless a maintainer adds
  the `context-increase` label.

## Release gates

Tests and evals are evidence, not proof. The gates set floors for usefulness as well as correctness, so refusing
everything can't pass. [`gates.ts`](../../evals/shared/gates.ts) checks the eval rows.

| Gate                                                                                                              | Floor                                       |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Deterministic tests (unit, property, integration, MCP contract, parity, e2e, chaos, security)                     | 100% pass                                   |
| Exact-value and canary eval cases                                                                                 | No failing sample on any supported model    |
| Retrieval recall@8 on the golden questions, per route, over what each route is held to (`evals/retrieval`)        | ≥ 0.95                                      |
| The same, where it was first measured: keyword-only partial matches, and hybrid `search` on paraphrases           | ≥ 0.66 and ≥ 0.70                           |
| A laptop's offline `search` and `ask` with its own model (`--local`) on paraphrases, every keyword gate still met | ≥ 0.70 (20 of 28)                           |
| Hybrid `search` as an agent sends it: the answers it shows, and the share of what it shows that answers           | ≥ 0.95 and ≥ 0.09 (held: 0.11, `main` 0.05) |
| `agent-search`: answered right and complete, and lists complete                                                   | ≥ 0.90 each, per model                      |
| Answerability: questions whose answer is in the record get one (not "not in your record")                         | ≥ 0.95                                      |
| Extraction coverage: fixture document fields filled automatically and correctly                                   | ≥ 0.90 (the rest become questions)          |
| Review detectors on seeded errors                                                                                 | recall ≥ 0.90, precision ≥ 0.90             |
| `mcp-tool-use` tasks completed correctly                                                                          | ≥ 0.90 per model, no regression on any case |
| `forms`: fields right, over every form                                                                            | ≥ 0.97 per model                            |
| `forms`: fields wrong, made up or giving a secret away                                                            | None on any supported model                 |
| Latency targets above                                                                                             | Not measured yet on the preview stage       |
| Infrastructure cost on the benchmark workload (300 notes, 40 files, 50 tool calls and 3 uploads a day, one month) | ≤ $0.25 per record, not measured yet        |

What keeps the cost low is in [Services](../operations/01_services.md#costs).
