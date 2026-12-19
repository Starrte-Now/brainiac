# Failure modes

What breaks and what handles it, grouped by the [roadmap](../product/roadmap.md) milestone that ships the fix.

## M0

- **Same field edited on two devices.** A conflict proposal keeps both values ([merge rules](sync-engine.md)).
- **Retry after a dropped socket, even months later.** A per-client high-water mark, kept permanently.
- **Laptop offline past the 90-day log.** Snapshot, then pending changes rebased with their base hashes.
- **Mutation 12 arrives before 11.** Strict in-order apply refuses the gap, and the client resends 11, then 12.
- **One blocked mutation stalls the queue.** Every result consumes its `clientSeq`, and the edit moves to blocked.
- **Vault deleted or a bad checkout.** The daemon pauses above 50 notes or 10%. Tombstones last 30 days.
- **Vault copied to another laptop.** `state.db` names its owning device. The copy discards the copied queue and repairs from files against the server, so nothing replays twice.
- **Machine restored from a week-old backup.** `hello` shows a last `clientSeq` below the server's mark: reset, new `clientId`, repair. No edit is dropped.
- **`state.db` lost on a laptop.** Files are kept. Repair diffs files against the server into pending changes or conflicts.
- **Corrupt local index.** `kipi repair` rebuilds it from files and the server, keeping pending changes.
- **An editor saves in the instant before a sync write.** An atomic swap keeps the displaced file. A surprise version becomes your pending change. Displaced versions are kept 7 days for `kipi restore`.
- **YAML reformatted on save.** Raw text is stored, and patches preserve comments, order and quoting.
- **`Résumé.md` vs `Résumé.md` (NFC/NFD), `CV.md` vs `cv.md`.** NFC normalization and case-insensitive clash checks on every path.
- **An agent edits vault files directly.** The Claude Code hook blocks Edit, Write and shell commands on the vault path. Other writers are "unattributed": they sync, but can't verify, approve, loosen privacy or change permissions.
- **A local agent reads grades or a passport scan off the disk.** Sensitive notes stay in the cloud by default, and vault files are never written to disk. The hook blocks Read, Grep and Glob on sensitive folders, `documents/files/`, `unorganized/` and `inbox/`.
- **A verified field edited in Obsidian.** The edit stays in the file as "not synced: needs approval". Approving it syncs it.
- **An agent moves a note out of `facts/` to edit it without a hold.** The hold is keyed on type, and moves out of held areas are held.
- **An agent creates a note that supersedes a verified score.** Superseding creates of held types are held like edits.
- **An agent clears `verified`, then edits the value.** Approvals are judged on the transaction's effect against the DO's own verification records.
- **An agent approves its own held change.** Agents can only withdraw their own proposals. Deciding is human-only.
- **An agent or client fakes a confirmation.** Approvals need a passkey in a signed-in session, bound to the diff.
- **Every passkey lost.** Sign in by email and add one on the account page. It signs in and approves at once, and the address is told it was added.
- **OAuth bug in our self-hosted server.** Conformance tests (MCP Inspector, the claude.ai connector, Claude Code), audience-bound tokens and refresh rotation. A managed fallback is ready.
- **One user reads another's data.** A separate DO per record, the base id from the session, and a cross-tenant suite.
- **A note made sensitive still shows up in a normal search.** Chunks move in the same transaction, and every hit is re-checked against the current class and scopes.
- **A token without sensitive scope sees a grade in a snippet.** Privacy-class chunk families and canary tests.
- **An agent reads a passport scan to get the number.** Every upload starts unclassified and agent-invisible. Vault documents never give agents text, images or URLs.
- **Crash between commit and indexing.** The transactional jobs outbox and alarm re-dispatch.
- **Old ingest result lands after a newer edit.** It installs only if the note revision still matches.
- **Deploy changes the DO SQL schema.** Lazy per-object migrations, additive for one release, tested on fixture shapes.
- **Old CLI writes with an older schema.** The `hello` version check makes it read-only until upgraded.

## M1

- **Prompt injection in an uploaded PDF.** The approval list blocks every leaking or destructive action. Filer runs are propose-only, with no shell or network.
- **An upload seems missing to the person's agent.** The file's page names what keeps each connection from it, and the passkey step. `get` gives the file's text by note id.
- **A model misquotes a number.** `ask` returns canonical values and `verify` catches mismatches. The site itself answers only deterministic questions.
- **Your Claude is unavailable (limit hit, outage).** Kipi needs no model to run. The site, sync, search, review and questions keep working, and inbox items wait.
- **Two agents file the same inbox item.** Inbox leases allow one agent per item.
- **Extraction fails on a scan.** Retries, then "unreadable" with a question. The file stays viewable.
- **Huge or hostile upload.** Byte sniffing, caps and decompression limits. Executables are rejected.
- **Email-in spam or a spoofed sender.** A verified-sender allowlist, and quarantine for everything else.
- **An agent loop hammers the record.** Per-token rate limits. The DO sheds load with 429 and `Retry-After`.

## M2

- **Repo renamed or deleted.** Tracked by `repo_id`. Deletion marks it archived and keeps the snapshot.
- **Connector token expires.** Status turns red, and a question asks you to reconnect.

## M3

- **Secret exfiltration through a command.** Agents get no secret injection into commands, only `fill_form` to the saved domain.
- **Form fill on a lookalike domain.** The domain is bound to the secret, and a user gesture is required.
- **Two devices create incompatible versions of one type.** A schema conflict, never a union.

## Infrastructure

- **Neon unavailable.** Only sign-in and billing need it. Live sessions keep working.
- **Cloudflare-wide incident.** Local copies keep working, exports exist, and we say so plainly (see [Security and privacy](security.md)).
- **Alchemy renames a resource.** A pinned version, the plan diff reviewed in CI, and stateful resources protected.
