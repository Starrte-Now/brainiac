# Architecture

Each person's record is its own store with one serialized writer. The store holds the notes, the change feed,
approvals, the search index, the jobs outbox and the record's live sockets. Every surface (site, local copy, agents,
extension) reaches a record through the server and changes it only through the record's mutation path. The server
keeps no record state, and the shared database holds only what spans records. This page is the one place that names
today's providers. Every other page uses the terms in the [glossary](./00_glossary.md#infrastructure-terms).

![Clients connect to one server for the site, /mcp and usercontent.<domain>. The server routes each request to that person's record, which holds raw notes, the change feed, approvals, a jobs outbox, and keyword and vector search, and keeps live sockets. The record's wake-up timer dispatches jobs to background workers, which call the extraction and embedding models and install results back into the record only if the note revision still matches. The shared database holds the registry and passkeys. File storage holds sealed files.](./images/architecture.svg)

## Ownership boundaries

- **The record ([`base.ts`](../../apps/worker/src/base.ts), logic in `packages/base`).** Owns a person's notes,
  revisions, change feed, proposals, approvals, connections, secrets, search index and jobs. It is the only writer of
  its own data. Never edit its storage, file storage or another person's record from outside it.
- **Shared logic (`packages/core`).** Schema, note parsing and byte-preserving patches, merge rules, the filter
  compiler, the chunker and masking. Pure code that the site, the server and the CLI all run.
- **The server (`apps/worker`).** Serves every hostname: the site, `/mcp`, the API, files on `usercontent.<domain>`
  and the background-jobs consumer. It takes the record id from the session or token, never from a path or query
  string. A route, sync message or MCP tool decodes input, calls one method on the record, and maps errors.
- **The local copy (`apps/cli`).** The `kipi` CLI, the daemon, stdio MCP and the Claude Code hook. It runs
  `packages/base` over local SQLite, so offline answers use the same queries as the cloud.
- **Sync (`packages/sync`).** One sync client for the browser and the daemon. Merge and delivery rules are in the
  [sync engine](./04_sync-engine.md).
- **The site (`apps/web`).** A static single-page build the server serves. It holds no rules of its own.
- **Isolated workers (`apps/ocr`, `apps/typst`).** OCR for the upload checks and Typst for drafts' PDFs. The server
  reaches them only over RPC, so their memory and wasm stay out of its cold start.
- **The extension (`apps/extension`).** Fills forms an agent asked for. The site trusts its one origin for the fill
  routes only.
- **Infrastructure ([`alchemy.run.ts`](../../alchemy.run.ts)).** Every cloud resource, per stage.
  [infra/README.md](../../infra/README.md) has the stages, secrets and prod guards.

## One writer per record

- **A company is another record, not a shared part of one.** Its registry row is under `company:<id>`, never a person,
  so it has its own store, writer, search and approvals. Members reach it through the server, which finds their role
  first ([contract](./01_contract.md) §3).
- **Isolation by construction.** Each record is a separate database. A query bug can't return another person's rows,
  because they aren't in the database being queried.
- **Parity by construction.** The record and the CLI both run SQLite with full-text search through `packages/base`,
  and its tests run every case on both engines. Logic that belongs to both modes goes there, not in the server.
- **No outside I/O inside a mutation.** Every mutation is one transaction that assigns the next `seq`. The record
  interleaves requests only while one awaits I/O, so a mutation never awaits anything between reading a revision and
  committing. Work that needs the network goes through the jobs outbox.
- **Live and cheap.** Idle sockets on a sleeping record cost nothing, so every open tab and daemon stays connected.
- **It fits the size.** A record is about 5 to 50 MB of SQLite. Files go to file storage.

## Durable intent and side effects

A committed mutation means the intent is recorded, not that extraction, embedding or a connector refresh finished.

- **The jobs outbox.** A mutation that needs follow-up work (extract, embed, reindex, refresh, remind) writes a job
  row in the same transaction ([`jobs.ts`](../../packages/base/src/jobs.ts)). The record's wake-up timer dispatches
  pending jobs. A job nobody acknowledges within its lease is sent again, up to a cap, then marked failed. After a
  restart, pending jobs are dispatched again.
- **Results install only if the revision matches.** A job carries the note revision it was made for. Its result
  installs only if the note is still at that revision. Otherwise the result is dropped and a job for the new revision
  runs. Until then, search uses old chunks only to find notes ([retrieval](./05_retrieval.md)).
- **A failed note job says so.** `indexHealth` in [`index-health.ts`](../../packages/base/src/index-health.ts) lists
  the notes whose current revision search doesn't hold. `search`, `ask` and `describe` report the ones the caller may
  see, `get` marks the note, and `kipi doctor` counts them. Exact lookups still work. A note that was indexed before is still
  found by its current words, since an edit replaces those at once, but not by the meaning of what changed. Only the person can retry, one note at a time. The retry is a new job, so a late
  answer to the old one is dropped. Offline copies index themselves and know nothing of the record's jobs. A failed file job shows on the file's page, which offers to read it again.
- **A job's outside I/O happens before its install.** A link snapshot, for example, is sealed into file storage
  first, and the install records it in one transaction.
- **File deletes run after commit.** A purge queues the file's blob, and the wake-up timer deletes it from file
  storage once the purge commits. Blobs are named by their bytes, so the record serializes work per blob: a delete
  must never land between a re-upload's write and its row.
- **Slow jobs have a queue of their own.** Reading a file and asking another site (papers, profiles, links) go through
  `file-jobs`, two at a time, and the rest through `jobs`, a batch at once. Cloudflare adds no consumer to a queue
  while a batch runs, so whatever makes a batch slow keeps everyone's new notes out of search. If one queue is down,
  the other still gets its jobs.
- **A few jobs in flight per record,** counted apart for each queue. Each install makes room for the next, so a fresh upload waits for one job, not
  for every job queued before it.
- **Inbox filing uses leases, not jobs.** An agent takes items with `inbox`, and each item is held by one lease at a
  time, so two agents never file the same item.
- **Connector refreshes are jobs too.** A result writes through the mutation path as `connector:<name>`. A result the
  record refuses (it would change a verified value) leaves the job failed. A failed refresh is never retried at once,
  so nothing fetches in a loop. Schedules and costs per connector are in [connectors](./08_connectors.md).
- **Two schedulers.** Inside a record, its wake-up timer runs the record's own jobs, and a record re-arms it after a
  migration. Expiry reminders wake it on their days. Outside any record, the server's cron triggers run the weekly
  questions email, the GitHub connector's daily sweep, and a ten-minute sweep only while a vault key rotation runs
  ([`index.ts`](../../apps/worker/src/index.ts) `scheduled`). The weekly email skips a stage with no sending address
  and an owner with no address.

## What lives where

- **The record holds raw markdown and parsed front-matter.** Hot fields get generated columns and indexes. There are
  no tables per type: applications or links are queries over front-matter, so a new type needs no migration.
- **Computed state is not stored.** Questions are computed from the notes or are Question notes, checks are computed
  on read, and search reads graph edges from front-matter. The `questions`, `checks` and `edges` tables exist but stay
  empty. Don't write to them expecting a reader.
- **The shared database holds only what spans records.** The registry from owner to record id, companies with their
  members and invites, Kipi's own passkeys
  and their ceremonies, GitHub App installations and the records they feed, search samples and usage events. Billing keeps nothing
  there: the billing provider knows the customer by user id, and the record keeps the plan.
- **File storage holds bytes only.** Every original is sealed with the record's data key and keyed by the record and
  the file's keyed id. That id is an HMAC under the data key, so dedupe is per record, never global, and no one can
  probe whether another person uploaded a file ([security](./07_security.md)).
- **Tokens name their record.** A CLI token is `brn_<base id>_<secret>` and a file token `brf_<base id>_<secret>`,
  each stored as a hash of the whole token. The server routes either one without the shared database. A file token is
  single-use, lasts one minute and opens one file for the site origin that asked. The prefixes predate the rename to
  Kipi. Changing them breaks every issued token.
- **Retention inside the record.** The change feed and each sync change's answer are kept 90 days, and an older
  cursor gets a snapshot. A client's high-water mark is kept permanently, so a retry months later is still
  recognized. Displaced versions on a laptop are kept a week for `kipi restore`. User-facing retention (tombstones,
  undo, search samples, usage events, account deletion) is in [the contract](./01_contract.md).

## Schema changes reach records lazily

- **Each record migrates itself** the first time it wakes after a deploy, and re-indexes in the background when the
  chunking or the embedding model changed.
- **Migrations are additive for one release**, so the previous server still runs on a migrated record. They are tested
  on fixture shapes.
- **An old CLI is not stopped yet.** Not built: a version check in `hello` that makes an old client read-only until
  it upgrades. The server stores the client's version but doesn't compare it.

## Caching and file delivery

- **Browser.** IndexedDB holds the snapshot, cursor and pending mutations, per account, cleared on sign-out after
  every open tab lets go. Sensitive notes are cached only on a device the person marked as theirs with a passkey.
  Elsewhere they load on demand, and the site saves their edits straight to the record, online only, so none waits in
  the queue.
- **Record memory** holds the parsed schema, the vector matrix and hot notes. They are rebuilt on write inside the
  record and reloaded lazily after it sleeps, which the [latency targets](./10_quality-bar.md) budget for.
- **The edge cache** holds the site's shell and static assets only, versioned per deploy.
- **Private files are never in a shared cache**, and every read is authorized first.
  - Every upload starts unclassified, so the record seals each one with its data key before it reaches file storage
    ([`vault.ts`](../../packages/base/src/vault.ts)).
  - Files are served only from `usercontent.<domain>` with a single-use token
    ([`usercontent.ts`](../../apps/worker/src/usercontent.ts)), never by signed URL. The site's own origin never
    serves a file's bytes.
  - An unclassified or vault file's original needs a passkey check from the last ten minutes.
  - This is not end-to-end encryption, and Kipi says so.

## Today's providers

| Term                                      | Today                                                                                                           |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The record, the record's store            | A Cloudflare Durable Object per record, with its own SQLite and FTS5                                            |
| The server                                | One Cloudflare Worker serving every hostname                                                                    |
| The shared database                       | Neon Postgres through Hyperdrive, one branch per stage                                                          |
| File storage                              | Cloudflare R2                                                                                                   |
| Background jobs                           | Two Cloudflare Queues, quick and slow, consumed by the same Worker                                              |
| The record's wake-up timer                | The Durable Object's alarm                                                                                      |
| The cloud extraction and embedding models | Workers AI: `toMarkdown`, and the model `EMBED_MODEL` names in [`search.ts`](../../packages/base/src/search.ts) |
| The edge cache                            | Cloudflare's cache                                                                                              |

Link snapshots use Cloudflare Browser Rendering, and the vault key lives in Cloudflare's Secrets Store. Sign-in is a
separate provider ([Auth](./07_security.md#auth)). Every service and its cost is in
[services](../operations/01_services.md).

A Durable Object was chosen because it gives each record a single-threaded writer next to its own SQLite, the same
engine the local copy runs, with sockets that cost nothing while idle. Neon holds the little that spans records, and
R2 holds files with no egress fees.

### What a replacement must still guarantee

The storage and sync layer may move to a sync engine, Convex or a live database. A replacement keeps these, or the
rules on every other page stop holding:

- **One serialized writer per record.** Two mutations to one record never interleave.
- **Mutation transactions with no outside I/O.** Each one assigns the next `seq` and commits or fails whole.
- **A per-client high-water mark.** Strict in-order apply, and a replay gets the answer the first attempt got.
- **Live sockets on the record.** A change reaches every open socket through the read projection, without a poll.
- **Isolation per record.** No query can reach another person's data.
- **Parity with the local copy.** The same queries run in the cloud and on a laptop, or both run against one tested
  implementation.
- **An outbox with revision-checked results.** Follow-up work survives a crash and never installs over a newer edit.
- **A per-record timer.** A record's scheduled work runs inside that record's writer, not in a sweep from outside.
- **Sealed files outside every shared cache.**

## Alternatives considered

- **Convex** has built-in live sync, but every query must filter by record, and its engine differs from local SQLite.
  It is the fallback if the Durable Object sync layer ever costs more than it saves.
- **Neon Realtime** (beta since 2026-10-15) runs live SQL queries over WebSockets. Not used now. Revisit when it is
  generally available and documents resuming an offline client from a cursor.

## Infrastructure failures

- **The shared database is down.** A signed-in request looks its record up in the registry, so it fails. A CLI token
  names its record, so `kipi` sync and `/mcp` with a CLI token keep working, as do open sync sockets. MCP clients
  signed in through OAuth fail.
- **Token checks fail.** `/mcp` answers 503 with `Retry-After` rather than 401, so clients don't re-run sign-in over a
  blip ([`handler.ts`](../../apps/worker/src/mcp/handler.ts)).
- **A Cloudflare-wide incident.** Local copies keep working, and Kipi says so plainly. There is no record export yet. Backups cover
  bugs and mistakes, not this ([residency and backups](./07_security.md)).
- **Alchemy renames a resource.** Alchemy is pinned to one version. Prod refuses a plan that replaces or deletes a
  resource (`RemovalPolicy.protect` in `alchemy.run.ts`), and CI shows every plan.
- **Stages never share data.** Each stage gets its own Neon branch, Hyperdrive connection, R2 bucket, job queues and
  Worker, with routes for `<domain>` and `usercontent.<domain>`.

## Cloudflare runtime traps

### Startup CPU

The Worker's top-level code (everything its entry imports statically, the record's class included) must finish in 1 s
of CPU, or Cloudflare refuses the deploy with `ScriptStartupError`. Cloudflare's own `startup_time_ms` swings by up to
2x between deploys, so the median must stay well under half of that.

- Libraries only some requests use (the sign-in SDK, the MCP SDK) load with `import()` on first use.
  [`startup-imports.test.ts`](../../scripts/startup-imports.test.ts) checks it.
- Most of what's left is ArkType building its scope on import, which the record's class needs at load.
- Cloudflare allows generating code at startup, and ArkType then compiles each validator. `disallow_eval_during_startup`
  ([`flags.ts`](../../apps/worker/flags.ts)) turns that off (#399).
- A chunk that is uploaded but not imported at startup costs nothing.
- Measure a bundle with `wrangler check startup`, or read a deployed version's `startup_time_ms` from the Workers
  versions API.

See the [glossary](./00_glossary.md) for shared terms and the [development runbook](../operations/00_development.md)
for setup and checks.
