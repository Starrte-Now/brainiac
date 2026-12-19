# Data model

Columns live in the code: `infra/migrations/` for Neon, `packages/base/src/schema.ts` for the record. This page keeps what the columns don't say.

## Neon (shared across users)

- **Clerk holds people**, sessions, Clerk-managed credentials and MCP clients' grants. Better Auth's tables (`user`, `session`, `passkey`, `oauth*`) are still in the schema from before the move. Only `user` is read, once per person, to hand them the record their old account owned (`claim` in `registry.ts`). Drop them all once everyone has signed in.
- **`approval_passkeys`** are Kipi's own passkeys (`auth/approval-passkeys.ts`). They sign in and approve, because Clerk can't say which passkey answered which challenge.
- **`passkey_checks`** holds each session's last ceremony for no change in particular: its one-use challenge, and when it last signed with which passkey. Opening originals and removing a passkey read it.
- **`passkey_approvals`** is one check for one change (a plan hash, challenge or nonce) on one record. It is answered once, then deleted by the one request that approves that change. `ceremony` says whether the device signs it (`check`) or makes the first passkey over it (`add`).
- **`passkey_sign_ins`** records each sign-in challenge a verified passkey answered, so each is used once. A later sign-in deletes it five minutes after it expires.
- **`bases`** has one row per owner. `id` is the Base DO's id (`newUniqueId`), as in CLI tokens. `vaultKeyId` is the vault key the record last said wraps its data key, for the rotation sweep. `searchSharing` is the record's sharing revision while "Help improve search" is on, null while off.
- **`github_installations`** are our GitHub App's installations (`connectors/github.ts`).
- **`github_links`** say which records an installation feeds. They are made only once the person proves the installation is theirs. `repos` and `grant` hold what their own GitHub sign-in can see of an organization's.
- **`search_samples`** are redacted samples of a record's searches ([Telemetry](../operations/telemetry.md)).

Billing keeps nothing here (`apps/worker/src/billing.ts`). Polar knows the customer by our user id (its external customer id), and the record keeps the plan in `meta`.

## Base DO SQLite (the record)

`packages/base` owns this schema, its migrations and its queries. The DO and the CLI's bun:sqlite run the same code, and its tests run every case on both engines. Columns are camelCase, so rows read as TypeScript objects. Migrations are additive for one release, so the previous Worker still runs on a migrated record. Each DO migrates itself the first time it wakes after a deploy.

Notes and history:

- **`notes`** stores each note's raw markdown and its parsed front-matter (`fm`). `type`, `title`, `kind`, `status`, `date`, `deadline` and `expires` are generated from `fm`. Typed tables like `applications` or `links` don't exist: they are queries over `notes.fm`, with generated columns and indexes for hot fields.
- **`revisions`** keeps each field's before and after in `patch`. Undo applies it in reverse.
- **`schema`** holds the OKF manifest (not the SQL schema), one row per version, written in the run that changed it.

Sync:

- **`changes`** is the sync feed, kept 90 days. `op` is `create`, `update`, `delete`, `restore`, `classify` or `move`.
- **`landed`** (with `noteId` and `digest`) keeps every sync change's answer for 90 days, so a replay gets the same answer.
- **`clients`** drives strict in-order apply. `ackedUpTo` is the highest `clientSeq` the client sent. `reader` is the principal its cursor was earned under. `actor` is the one that registered the id, the only one that may use it.
- **`results`** rows are dropped once `ackedUpTo` passes them.

Proposals, approvals and access:

- **`proposals`** have `kind` `change`, `conflict` or `schema`, and `status` `open`, `applied`, `rejected` or `withdrawn`. A held change keeps its plan in `patch` and what applies it in `action`.
- **`approvals`** are kept from the `needsApproval`, one item per note with its base rev, path, class and patch. `assertion` is `''` until signed, and each approval is used once.
- **`review_runs`** take one signature, only for their opener and the items shown. `assertion` is `''` until signed.
- **`passkey_keys`** keep the last counter each passkey signed with on this record.
- **`connections`** are `oauth` or `cli`. Every grant change bumps `rev`, and a grant signature names it. `directReads` is approved separately, for direct vault reads.
- **`tokens`** are CLI tokens, `brn_<base id>_<secret>`, stored as a hash of the whole token. An MCP client's OAuth token (Clerk's) resolves to a connection by its client id.
- **`file_tokens`** are single-use and last one minute. Each opens one file's original on `usercontent.<domain>` for the site origin that asked. Format `brf_<base id>_<secret>`, stored as a hash.
- **`secrets`** ciphertext is sealed with the data key (`meta.dataKey`, itself wrapped by the stage's `VAULT_KEY`), in base64. `proposalId` is the proposal that brought it in, so rejecting that takes it too.
- **`audit`** rows name the actor, tool and notes, and any secret or approval involved. `background` marks a headless run's call, and `searched` a call that ran a search, for telemetry.
- **`fills`** is each form fill an agent asked for (`secrets.ts`): field names, the agent's values and secrets' names, never a secret's value.
- **`blocked_apps`** are apps the person disconnected. The record keeps them out, whatever tokens they still get.
- **`github_repos`** and **`orcid_works`** record what the GitHub and ORCID connectors proposed as projects and papers, so a rejected one is never proposed again.
- **`last_searches`** keeps each connection's last ranking (`held-search.ts`), so the next call can say why a note wasn't shown.
- **`inbox_leases`** allow one filer per item, and record the rev it read.

Background work:

- **`jobs`** is the transactional outbox. Kinds are `index`, `file`, `doi`, `drift`, `link` and `remind`. `status` is `pending`, `dispatched` or `failed`. A `file` job's `noteId` is `file:<sha256>` and its rev the file's. The one `remind` job's `noteId` is `reminders`.
- **`reminders`** keep the expiry reminder each note last reached (`stage` 60, 30, 7 or 0), for which expiry, and whether its email went out.

Files and search:

- **`files`** has one row per upload. Its `sha256` is an HMAC of the bytes under the data key, so dedupe is per record, never global, and no one can probe whether someone else uploaded a file. `class` is `unclassified`, `vault`, `normal` or `sensitive`. `checks` is `clean`, `found` or `unreadable`.
  - `kind` counts only once the person confirms it, and each confirmation bumps `rev`.
  - `pipelineVersion` is the extraction that produced `checks`, 0 while a PDF waits for its first.
  - `uploadedAt`, `sharedAt` and `shares` track uploads and whether the person lets agents see a photo itself: `shares` counts how many times they turned that on or off.
  - `path` is where it sits in the record (`unorganized/files/...` until filed), which its sidecar's `file:` resolves to ([Record format](record-format.md)). `name` is the uploader's filename, for the person only.
  - `textRead` marks a PDF whose text the checks read whole and found clean, but which still shows more (a picture). It is 1 while the PDF waits for the person to confirm its kind, and 2 once its pages are searched as sensitive.
  - `textConsent` is 1 once a first confirmation, or a passkey-signed one, consents to that search. It is 0 for every file from before.
  - `deletedBy` is the sidecar that hid the upload. Once no tombstone can restore it, the purge removes the file, its chunks and jobs, and queues its blob in `blobs_gone`.
  - `pageImages` says whether a PDF's `file` job found JPEG page images that `photos` can hand over: 1 yes, 0 no, null unknown.
- **`blobs_gone`** lists purged files' blobs. The alarm deletes them from R2 after the purge commits. A failed delete waits for `at`. A blob that a re-upload of the same bytes owns again stays.
- **`chunks`** belong to the `normal` or `sensitive` family, with FTS5 tables `chunks_fts_normal` and `chunks_fts_sensitive`. A cleared file's pages, or a `textRead` file's, have `noteId` `file:<sha256>`: the file's, not its sidecar note's.
- **`vectors`** are int8, scored by exact cosine in memory. The matrix stays in memory between questions and is read again when `meta.chunks` changes, which the indexer marks anew on each write. `meta.index` names the chunking and model the index was built with.

`meta` also holds `schemaVersion` (the SQL schema's), `seq` (the last one assigned), `questionEmails` and `reminderEmails` (off when the person turned that email off), `dataKey` and `vaultKeyId` (the wrapped data key and which vault key wraps it), `billing` (on while the stage takes payment, so the plan's limits apply), `plan` (Polar's last word: free or Pro, until when, and when Polar said it), `proposals` and `files` (counters every change bumps, so open tabs know to reload), `chunks`, `index`, `orcid` (the linked iD), `secretSaves` (a count of the person's secret saves), and `searchSharing` and `searchSharingRev` ("Help improve search").

Three tables exist but stay empty. Found questions are computed from the notes (`questions.ts`), and asked ones are Question notes, so `questions` is unused. Checks are computed on read (`review.ts`), so none goes stale and `checks` is unused. Search reads edges from `notes.fm` when it follows them ([Retrieval](retrieval.md)), so `edges` is empty.

## R2

```
blobs/{baseId}/{sha256}                     // originals, every one sealed with the record's data key, under the file's keyed id
blobs/{baseId}/derived/{sha256}/{variant}   // thumbnails, page images, rendered PDFs
```
