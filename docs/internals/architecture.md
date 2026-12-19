# Architecture

Each person's record lives in its own Durable Object with its own SQLite database: the record, its change feed, its search index and its live connections. Neon holds what is shared across users (accounts and the base registry). R2 holds files. One Worker serves every hostname. All of it is declared in one `alchemy.run.ts`.

![Clients connect to one Worker serving <domain> (site and MCP) and usercontent.<domain>. The Worker routes to each person's Base Durable Object, which holds raw notes, the change feed, approvals, a jobs outbox, FTS5, vectors and graph edges, and keeps live WebSockets. A DO alarm dispatches jobs to a Queue; the Worker's queue consumer calls Workers AI and installs results back into the DO only if the note revision still matches. Neon via Hyperdrive holds accounts and the registry; R2 holds files.](../assets/architecture.svg)

## Why one Durable Object per person

- **Isolation by construction.** Each record is a separate database. A query bug can't return another person's rows, because they aren't in the database being queried.
- **Parity by construction.** The DO and the CLI both run SQLite with FTS5 through one package (`packages/base`), so cloud and local run the same queries.
- **Ordering.** Every mutation is one SQL transaction that assigns the next `seq`. A DO interleaves requests only while one awaits I/O, so a mutation never awaits anything external between reading the revision and committing.
- **Live and cheap.** Hibernating WebSockets cost nothing while idle.
- **Fits the size.** A record is about 5 to 50 MB of SQLite. The cap per DO is 10 GB, and files go to R2.

## Background work that survives crashes

- **Transactional outbox.** A mutation that needs follow-up work (extract, embed, reindex, render) writes a `jobs` row in the same transaction. A DO alarm dispatches pending jobs to the Queue. It sends a job again if nobody acknowledges it within its lease, up to 5 times, then marks it failed. After a restart, pending jobs are dispatched again.
- **Revision-checked results.** A job carries the note revision it was made for. Its result installs only if the note is still at that revision. Otherwise it is dropped and a job for the new revision runs. Until then, search uses old chunks only to find notes ([Retrieval](retrieval.md)).
- **Inbox filing uses leases, not jobs.** An agent (your Claude) takes items with `inbox`, and each item is held by one lease at a time, so two agents never file the same item.
- **DOI lookups.** The alarm enqueues one for each paper whose lookup is due (`papersDue` in `packages/base/src/papers.ts`): never looked up, a week old, made for another DOI, or older than the last change to the linked ORCID iD. The result is written through the mutation path as `connector:doi`. A result the record refuses (it would change a value the person verified) leaves the job failed. A failed lookup waits a week like a successful one, so a DOI is never fetched in a loop.
- **Profile reads are paid, so the person starts them.** The alarm reads a Profile only once at each link. After that, only the site's Check now (`checkProfiles`) does. A read under `CHECK_CACHE_MS` old answers again, unless it came back unchecked, isn't proven owned, or (Scholar) its papers changed. Those are read again at once (`profiles.ts`). A failed one waits for the person to ask again.
- **Link checks are free, so they run weekly.** The alarm enqueues a `link` job for each Link never read at its current address, or last checked a week ago (`links.ts`), written as `connector:links`. A read pays for text (treg) and takes a snapshot (Browser Rendering) only while the address has none yet, so a successful one is reused. The snapshot is sealed into R2 before the install, its only await, and recorded with its sidecar in the install's transaction.
- **Expiry reminders.** The alarm wakes at the start (UTC) of the days 60, 30 and 7 before an item expires, and of the day itself (`packages/base/src/reminders.ts`).
  - Each item that reached a reminder it hasn't had waits in `reminders`. An item saved already inside a window gets that window's reminder once. A changed expiry starts again.
  - One `remind` job sends all of them in one email that names normal notes and only counts sensitive ones. The Worker finds the owner in Neon and their verified address in Clerk.
  - A laptop copy sends nothing. Its review shows the same `expiring` flags.
  - The person can turn reminders off on `/emails` without touching the weekly questions email. A reminder reached while they're off counts as had, so turning them back on brings the next one, not a backlog.

## Caching and file delivery

- **Browser.** IndexedDB holds the snapshot, cursor and pending mutations. It is kept per account and cleared on sign-out, after every open tab lets go. The sensitive class is cached only on a device you marked as yours with a passkey. Elsewhere it loads on demand, and the site saves its edits straight to the record, online only, so none waits in the queue.
- **DO memory** holds the parsed schema, the vector matrix and hot notes. They are rebuilt on write inside the object and reloaded lazily after hibernation, which the latency targets budget for.
- **Edge cache** holds the app shell and static assets only, versioned per deploy.
- **Private files** (originals, thumbnails, extracted text) are never in a shared cache, and every read is authorized first.
  - Every upload starts unclassified, so the Base DO seals each one with the record's data key before it reaches R2 (`packages/base/src/vault.ts`).
  - Files are served only from `usercontent.<domain>` with a single-use token (`apps/worker/src/usercontent.ts`), never by signed URL. The site's own origin never serves a file's bytes.
  - An unclassified or vault file's original needs a recent passkey (`VOUCH_MS` in `apps/worker/src/auth/identity.ts`, 10 minutes).
  - This is not end-to-end encryption, and the plan says so.

## Alternatives considered

- **Convex** has built-in live sync, but every query must filter by base, and its engine differs from local SQLite. It is the fallback if the DO sync layer ever costs more than it saves.
- **Neon Realtime** (beta since 2026-10-15) runs live SQL queries over WebSockets. Not used now. Revisit when it is GA and documents resuming an offline client from a cursor.

## Repo layout and infrastructure

```
kipi/
├── alchemy.run.ts           every Cloudflare + Neon resource, per stage
├── packages/
│   ├── core/                schema (ArkType), OKF parse/patch (yaml Document API), merge rules, filter compiler, chunker, masking
│   ├── base/                SQL schema, migrations, queries: runs in the DO and in bun:sqlite
│   ├── sync/                sync client: browser + CLI daemon
│   └── render/              markdown pipeline and viewers (from T3 Code, MIT)
├── apps/
│   ├── worker/              the one Worker: API, MCP, files, queue consumer; serves web's build; exports the Base DO
│   ├── ocr/                 OCR for the vault's checks: its own Worker, reached only over RPC, so Tesseract's memory stays out of the main one
│   ├── typst/               Drafts' PDFs: its own Worker, reached only over RPC, so the compiler's 28 MB of wasm stays out of the main one's cold starts
│   ├── web/                 the site: TanStack Start in SPA mode, built to static files
│   ├── marketing/           the public Astro site
│   ├── cli/                 kipi CLI, daemon, stdio MCP, Claude Code hook (bun build --compile)
│   └── extension/           browser extension (Chrome MV3): fills a form an agent asked for; save link later
├── evals/                   model evals, T3 Code's layout
└── fixtures/                the fictional student's record + golden questions
```

Each stage gets its own Neon branch, Hyperdrive connection, R2 bucket, jobs Queue and Worker, with routes for `<domain>` (site and `/mcp`) and `usercontent.<domain>`. In prod a plan that would replace or delete any resource fails before it applies, and every CI deploy shows its plan. [infra/README.md](../../infra/README.md) has the stages, secrets and guards.

### Startup CPU

The Worker's top-level code (everything its entry imports statically, the `Base` DO included) must finish in 1 s of CPU, or Cloudflare refuses the deploy with `ScriptStartupError`. Cloudflare's own `startup_time_ms` swings by up to 2x between deploys, so the median must stay well under half of that.

- Libraries only some requests use (Clerk's SDK, the MCP SDK) load with `import()` on first use (`scripts/startup-imports.test.ts` checks it). That cut the median from about 405 ms to 311 ms (#162).
- Most of what's left is ArkType building its scope on import, about 180 ms by itself, which the `Base` DO needs at load.
- A chunk that is uploaded but not imported at startup costs nothing.
- Measure a bundle with `wrangler check startup`, or read a deployed version's `startup_time_ms` from the Workers versions API.
