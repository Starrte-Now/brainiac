# Data model

## Neon (shared across users)

```
// People, sessions, Clerk-managed credentials and MCP clients' grants live in Clerk. Better Auth's tables (user, session,
// passkey, oauth*) are still in the schema from before the move. Only `user` is read, once per person, to hand
// them the record their old account owned (registry.ts `claim`); drop them all once everyone has signed in.
approval_passkeys { credentialId PK, userId, publicKey, counter, transports, createdAt } // Brainiac's own passkeys (auth/approval-passkeys.ts), which sign in and approve: Clerk can't say which passkey answered which challenge
passkey_checks    { sessionId PK, userId, challenge?, challengeAt?, checkedAt?, checkedWith? } // each session's last ceremony for no change in particular: its one-use challenge, and when it last signed with which passkey (opens originals, removes a passkey)
passkey_approvals { challenge PK, sessionId, userId, baseId, action, challengeAt, ceremony, answeredAt?, checkedAt?, checkedWith? } // one check for one change (a plan hash, challenge or nonce) on one record: answered once, then deleted by the one request that approves that change; `ceremony` says whether the device signs it (`check`) or makes the first passkey over it (`add`)
passkey_sign_ins  { challenge PK, expiresAt } // each sign-in challenge a verified passkey answered, so it is used once; a later sign-in deletes it five minutes after it expires
bases        { id, ownerId, jurisdiction?, createdAt, deletedAt?, vaultKeyId?, searchSharing? } // id: the Base DO's id (newUniqueId), as in CLI tokens; one per owner. vaultKeyId: the vault key the record last said wraps its data key (the rotation sweep). searchSharing: the record's sharing revision while "Help improve search" is on, null while off
github_installations { id PK, account, etags, checkedAt?, suspended }   // our GitHub App's installations (connectors/github.ts)
github_links { installationId, baseId, linkedAt, repos?, grant?, checkedAt? }   // which records an installation feeds, made only once the person proves it's theirs; repos and grant: what their own GitHub sign-in can see of an organization's
search_samples { id PK, baseId, createdAt, sample }                 // redacted samples of a record's searches (docs/operations/telemetry.md)
```

Tables and columns are in `infra/migrations/`. Billing keeps nothing here (`apps/worker/src/billing.ts`); the record
keeps the plan in `meta`.

## Base DO SQLite (the record)

`packages/base` owns this schema, its migrations and its queries; the DO and the CLI's bun:sqlite run the
same code, and its tests run every case on both engines. The tables and the rules for changing them are
`MIGRATIONS` in `packages/base/src/schema.ts`.

```
meta         { key PK, value }                                      // schemaVersion (the SQL schema's), seq (the last one assigned), questionEmails and reminderEmails (off when the person turned that email off), dataKey and vaultKeyId (the wrapped data key and which vault key wraps it), billing (on while the stage takes payment, so the plan's limits apply) plan (Polar's last word: free or Pro, until when, and when Polar said it), proposals and files (counters every change bumps, so open tabs know to reload), chunks (a new mark each time the indexer writes), index (what the index was built with), orcid (the linked iD), secretSaves (a count of the person's secret saves), searchSharing and searchSharingRev ("Help improve search")
notes        { id ULID, path, raw TEXT, fm JSON (parsed), rev, hash, seq, class, deletedAt?, deletedFile?,
               type, title, kind, status, date, deadline, expires }  // the last row generated from fm
revisions    { noteId, rev, raw, patch, actor, runId, at }         // patch: each field's before and after; undo applies it in reverse
changes      { seq PK, noteId, rev, op, actor, at }                 // sync feed, 90 days; op: create | update | delete | restore | classify | move
landed       { changeId PK, result JSON, at, noteId, digest }       // every sync change answered, 90 days: a replay gets the same answer
clients      { clientId PK, highWater, ackedUpTo, lastHash, lastSeenAt, appVersion, reader, actor }   // strict in-order apply; ackedUpTo: the highest it sent; reader: the principal its cursor was earned under; actor: the one that registered the id, the only one that may use it
results      { clientId, clientSeq, digest, result JSON, noteId }     // dropped once ackedUpTo passes it
proposals    { id, noteId?, patch, actor, autoApplyAt?, status, kind: change | conflict | schema, action?, runId? }   // status: open | applied | rejected | withdrawn; a held change keeps its plan in patch and what applies it in action
approvals    { id, planHash, items JSON [(noteId, baseRev, path, class, patch)], assertion, credentialId, at, usedAt?, actor }   // kept from the needsApproval; assertion '' until signed; used once
review_runs  { nonce, actor, items JSON, assertion, credentialId, expiresAt }   // one signature, only for its opener and the items shown; assertion '' until signed
passkey_keys { credentialId PK, publicKey, counter }                // the last counter each passkey signed with here
connections  { id PK, kind: oauth | cli, oauthClientId?, level, scopes JSON, sensitive, directReads, holdDays, rev, createdAt }   // rev: bumped by every grant change; a grant signature names it; directReads: approved separately for direct vault reads
inbox_leases { itemId, agent, expiresAt, rev }                       // one filer per item, and the rev it read
questions    { id, noteId?, field?, input JSON, suggested JSON?, why, priority, status, class }   // unused: found questions are computed from the notes (questions.ts), asked ones are Question notes
checks       { id, noteId, field?, detector, evidence JSON, suggestion JSON, status }   // unused: checks are computed on read from the notes (review.ts), so none goes stale
jobs         { id, kind: index | file | doi | drift | link | remind, noteId, rev, status, attempts, dispatchedAt }   // transactional outbox; status: pending | dispatched | failed; a file job's noteId is file:<sha256> and its rev the file's; the one remind job's is `reminders`
reminders    { noteId PK, expires, stage: 60 | 30 | 7 | 0, sent }   // the expiry reminder each note last reached, for which expiry, and whether its email went out
files        { sha256 PK, r2Key, mime, bytes, pages?, class: unclassified | vault | normal | sensitive, encrypted, pipelineVersion,
               checks: clean | found | unreadable, findings JSON, kind?, confirmedAt?, noteId?, rev, uploadedBy?, uploadedAt?, sharedAt?, shares, path? UNIQUE, name?, textRead, textConsent, deletedBy?, pageImages? }   // sha256: an HMAC of the bytes under the data key; kind counts only once the person confirms it; rev: bumped by each confirmation; pipelineVersion: the extraction that produced checks (0 while a PDF waits for its first); sharedAt and shares: whether the person lets agents see a photo itself, and how many times they turned that on or off; path: where it sits in the record (`unorganized/files/...` until filed), which its sidecar's file: resolves to; name: the uploader's filename, for the person only; textRead: for a PDF the checks read all the text of and found clean that still shows more (a picture), 1 while it waits for the person to confirm its kind and 2 once its pages are searched as sensitive; textConsent: 1 once a first confirmation or a passkey-signed one consents to that, 0 for every file from before; deletedBy: the sidecar that hid the upload; once no tombstone can restore it, the purge removes the file, its chunks and jobs, and queues its blob in blobs_gone; pageImages: whether a PDF's `file` job found JPEG page images `photos` can hand over (1 yes, 0 no, null unknown)
chunks       { id, noteId, rev, family: normal | sensitive, fileSha?, page?, header, text }   // a cleared file's pages, or a textRead one's: noteId file:<sha256>, the file's, not its sidecar note's
chunks_fts_normal, chunks_fts_sensitive  USING fts5(header, text)
vectors      { chunkId PK, model, q BLOB }                          // int8, exact cosine in memory: held there between questions and read again when meta.chunks changes (a new mark each time the indexer writes); meta.index names the chunking and model the index was built with
edges        { fromId, toId, rel }                                 // empty: search reads edges from notes.fm when it follows them (retrieval.md)
schema       { version, manifest TEXT, runId?, actor?, at? }        // the OKF manifest (not the SQL schema), a row per version, in the run that changed it
file_tokens  { hash PK, sha256, origin, expiresAt }                  // single-use, one minute: opens one file's original on usercontent.<domain> for the site origin that asked; brf_<base id>_<secret>, stored as a hash
tokens       { id, connectionId, hash, expiresAt, revokedAt? }       // CLI tokens, brn_<base id>_<secret>, stored as a hash of the whole token; an MCP client's OAuth token (Clerk's) resolves to a connection by its client id
secrets      { name PK, ciphertext, policy, domain, proposalId? }   // ciphertext: sealed with the data key (meta.dataKey, itself wrapped by the stage's VAULT_KEY), base64; proposalId: the proposal that brought it in, so rejecting that takes it too
audit        { id, at, actor, tool, noteIds, secretName?, approvalId?, background, searched }   // background: a headless run's call; searched: the call ran a search, for telemetry
blobs_gone   { r2Key PK, sha256, at }                                // purged files' blobs, deleted from R2 by the alarm after the purge commits; a failed delete waits for at; one a re-upload of the same bytes owns again stays
fills        { id PK, connectionId?, url, host, fields, expiresAt }  // each form fill an agent asked for (secrets.ts): field names, the agent's values and secrets' names, never a secret's value
github_repos { repoId PK, proposalId, snapshot }                      // repos the GitHub connector proposed a project for, so a rejected one is never proposed again
orcid_works  { key PK, proposalId }                                   // ORCID works proposed as papers, so a rejected one is never proposed again
blocked_apps { oauthClientId PK, at }                                 // apps the person disconnected: the record keeps them out, whatever tokens they still get
last_searches { actor PK, at, ranking }                               // each connection's last ranking (held-search.ts), so the next call can say why a note wasn't shown
```

## R2

```
blobs/{baseId}/{sha256}                     // originals, every one sealed with the record's data key, under the file's keyed id
blobs/{baseId}/derived/{sha256}/{variant}   // thumbnails, page images, rendered PDFs
```

Dedupe is per record, never global, so no one can probe whether someone else uploaded a file.
