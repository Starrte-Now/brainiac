# Architecture

Each person's record lives in **its own Durable Object with its own SQLite database**: the record, its change feed, its search index and its live connections. Neon holds what is shared across users (accounts and the base registry). R2 holds files. One Worker serves every hostname. All of it is declared in one `alchemy.run.ts`.

![Clients connect to one Worker serving <domain> (site and MCP) and usercontent.<domain>. The Worker routes to each person's Base Durable Object, which holds raw notes, the change feed, approvals, a jobs outbox, FTS5, vectors and graph edges, and keeps live WebSockets. A DO alarm dispatches jobs to a Queue; the Worker's queue consumer calls Workers AI and installs results back into the DO only if the note revision still matches. Neon via Hyperdrive holds accounts and the registry; R2 holds files.](../assets/architecture.svg)

## Why one Durable Object per person

- **Isolation by construction**: each record is a separate database. A query bug can't return another person's rows, because they aren't in the database being queried.
- **Parity by construction**: the DO and the CLI both run SQLite with FTS5 through one package (`packages/base`), so cloud and local run the same queries.
- **Ordering**: every mutation is one SQL transaction that assigns the next `seq`. Because a DO only interleaves requests while one is awaiting I/O, a mutation never awaits anything external between reading the revision and committing.
- **Live and cheap**: hibernating WebSockets cost nothing while idle.
- **Fits the size**: a record is about 5 to 50 MB of SQLite; the cap per DO is 10 GB, and files go to R2.

## Background work that survives crashes

- **Transactional outbox**: any mutation that needs follow-up work (extract, embed, reindex, render) writes a `jobs` row in the same transaction, so a crash can't lose it. Dispatch, leases and retries: `packages/base/src/jobs.ts`.
- **Inbox filing uses leases, not jobs**: an agent (your Claude) takes items with `inbox`, and each item is held by one lease at a time, so two agents never file the same item.
- **Revision-checked results**: a job carries the note revision it was made for. Its result is installed only if the note is still at that revision; otherwise it's dropped and a job for the new revision runs.
- **Connector lookups are jobs too**: the alarm enqueues one for each paper whose DOI is due (`papersDue` in
  `packages/base/src/papers.ts`), and the result is written through the mutation path as `connector:doi`. A result
  the record refuses (it would change a value the person verified) leaves the job failed, and a failed lookup waits
  as long as a successful one, so a DOI is never fetched in a loop.
- **Profile reads are paid, so the person starts them**: the alarm reads a Profile only once at each link; after
  that, only the site's Check now (`checkProfiles`) does. A read under `CHECK_CACHE_MS` old answers again, unless it came
  back unchecked, isn't proven owned, or (Scholar) its papers changed; those are read again at once (`profiles.ts`).
  A failed one waits for the person to ask again.
- **Link checks are free, so they run weekly** (`links.ts`), written as `connector:links`. A read pays for text (treg)
  and a snapshot (Browser Rendering) only while the address has none yet, so a successful one is reused; a snapshot is sealed into R2 before the
  install, its only await, and recorded with its sidecar in the install's transaction.
- **Expiry reminders are a job too** (`packages/base/src/reminders.ts`): one `remind` job sends every reminder due
  in one email that names normal notes and only counts sensitive ones. The Worker finds the owner in Neon and their
  verified address in Clerk. A laptop copy sends nothing: its review shows the same `expiring` flags. The person can turn reminders
  off on `/emails` without touching the weekly questions email; a reminder reached while they're off counts as had,
  so turning them back on brings the next one, not a backlog.
- **No retrieval holes, no stale text**: until new chunks replace them, old chunks are used only to find candidate notes; what's returned (snippets, context) always comes from the note's current revision. A stale snippet is never shown.

## Caching and file delivery

| Layer             | What                                           | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Browser**       | IndexedDB: snapshot, cursor, pending mutations | Kept per account and cleared on sign-out (every open tab lets go of it first). The sensitive class is cached only on a device you marked as yours with a passkey; elsewhere it loads on demand, and the site saves its edits straight to the record, online only, so none waits in the queue                                                                                                                                                                                                                                                    |
| **DO memory**     | Parsed schema, the vector matrix, hot notes    | Rebuilt on write inside the object; reloaded lazily after hibernation (budgeted in the latency targets)                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Edge cache**    | The app shell and static assets only           | Versioned per deploy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Private files** | Originals, thumbnails, extracted text          | Never in a shared cache. Every read is authorized first. Every upload starts unclassified, so it is sealed with the record's data key before it reaches R2 (`packages/base/src/vault.ts`). Files are served only from `usercontent.<domain>` with a single-use token (`apps/worker/src/usercontent.ts`), never by signed URL and never from the site's own origin. An unclassified or vault file's original needs a recent passkey (`VOUCH_MS` in `apps/worker/src/auth/identity.ts`). This is not end-to-end encryption, and the plan says so. |

## Alternatives considered

- **Convex**: built-in live sync, but every query must filter by base, and its engine differs from local SQLite. It's the fallback if the DO sync layer ever costs more than it saves.
- **Neon Realtime** (beta since 2026-10-15): live SQL queries over WebSockets. Revisit when it is GA and documents resuming an offline client from a cursor. Not used now.

## Infrastructure

Every resource, per stage, is declared in [`alchemy.run.ts`](../../alchemy.run.ts); the code map is in
[AGENTS.md](../../AGENTS.md#where-code-lives).

The Worker's top-level code (everything its entry imports statically, the `Base` DO included) must finish in
1 s of CPU, or Cloudflare refuses the deploy with `ScriptStartupError`. Cloudflare's own `startup_time_ms` for a
deploy swings by up to 2x, so the median must stay well under half of that. Libraries only some requests use load
on first use (`scripts/startup-imports.test.ts` checks it), which cut the median from about 405 ms to 311 ms
(#162). Most of what's left is ArkType building its scope on import (about 180 ms by itself), which the `Base` DO
needs at load. A chunk that is uploaded but not imported at startup costs nothing. Measure a bundle with
`wrangler check startup`, or read a deployed version's `startup_time_ms` from the Workers versions API.

In prod a plan that would replace or delete any resource fails before it applies (`RemovalPolicy.protect` in
`alchemy.run.ts`), and every CI deploy shows its plan. [infra/README.md](../../infra/README.md) has the stages,
secrets and guards.
