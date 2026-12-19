# The contract

One set of rules for authority, models, permissions, approvals, privacy and retention. When any other doc seems to say something different, this one wins. [Security and privacy](security.md) says how each rule is enforced.

## 1. Who holds the truth

- The person's Base Durable Object (DO) is the authority for every synced note. A laptop folder is a working copy, editable offline and synced through the protocol in "Sync engine".
- **Local-only notes** (not built yet; the plan is an explicit opt-in per note or folder): the disk is the authority. They never reach the cloud, and the site shows only a count. Disk has no hold window and no approval list: anything with your shell can change a local-only note.
- **The stored form is the raw markdown text.** Front-matter is parsed from it for queries. An edit changes only the YAML node or markdown block it touches, and every byte outside it stays as it was. A property test checks exactly that.

## 2. Models: your subscription, not ours

- Every model task (filing the inbox, reading a hard scan, answering, drafting, organizing) runs in **the person's own agent on their own subscription**: Claude Code, claude.ai (web, desktop, phone) with the Kipi connector, T3 Code, Codex, or any MCP client.
- Kipi runs no Claude and needs no API key. It runs only cheap, deterministic infrastructure: document-to-text (Workers AI `toMarkdown`), embeddings, search, checks.
- Later, for people who add their own API key: an Ask box and a hosted filer on the site.
- Kipi never stores or proxies anyone's subscription login.

## 3. Who may change what

| Actor                                                                                          | How it writes                                              | Level                                                     |
| ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------- |
| **You on the site or phone**                                                                   | Direct edits                                               | Everything; the approval list below needs a passkey check |
| **The `kipi` CLI and MCP clients** (yours or an agent's: one credential can't tell them apart) | Through Kipi's tools                                       | **read**, **propose** or **write**, per connection        |
| **Unattributed file edits** (anything writing the vault folder directly)                       | Synced like a write-level edit                             | write, minus the approval list                            |
| **Connectors**                                                                                 | Proposals; they may refresh only their own `synced:` block | propose                                                   |

- **Selected access.** Choose a project by name and add its supporting notes one by one. Each follows its ID across renames, moves and restores. Folder rules match descendants at a path segment boundary, ignoring case and Unicode spelling. Type rules match the current type. Any match includes the whole live note, so creating, moving, retyping or restoring a note can change access. A link's text is part of its note; the target needs its own match. An empty selection gives no notes.
- The record checks the current selection, level and sensitive scope on every request, including both sides of a change. A file needs a selected Document note plus the usual file permissions. Selecting notes turns off direct secret reads and named fills, and removing the selection never turns direct reads back on. A selected connection gets no saved secrets, unrelated settings, history or manifest. With selected access, moving notes, managing attachments and changing a note's privacy class (including by adding grades) happen on the site, because they can change other notes. Editing a linked draft also needs access to its application. Inbox leasing and background filing questions need record-wide access, because a hidden decision can lock an item. The extension gains no new access.
- **Migration and revocation.** Established connections keep their grants: the old empty scopes list means all notes within those grants. New remote apps start with an empty selection, chosen in Account or during laptop sign-in. Narrowing and disconnecting take effect at once. Widening needs a passkey over the exact grant and revision. A disconnected laptop answers from its last sync and shows that time. Older laptop clients must upgrade to sync a selection; until then, files and history disclosed before can stay on disk. At the next sync Kipi drops notes no longer included, and revoking a token can prevent that sync. Kipi cannot recall earlier chat messages, copies or downloads.
- **Attribution is honest, not total.** Changes through Kipi's tools are attributed and can be held. Kipi's Claude Code hook is advisory. It blocks file edits and shell commands on the vault path and file reads of its private folders (`apps/cli/src/hook.ts`), and points to the tools. An agent with an unrestricted shell or another client can still write files. Those writes are unattributed: they sync without the hold window, and the approval list still binds them. People who let agents loose on the folder should use cloud mode or local-only notes, and the plan says so rather than promising more.
- **Hold window.** A write-level change through the tools to an _existing value_ on a note of a held **type** becomes a held proposal with `autoApplyAt` (default 3 days, per connection). Held types are the ones marked `held: true` in the manifest: the fact types. It is keyed on type, so moving a note can't escape it, and moving a note out of a held area is held too. Creating a note is never held, since new notes start unverified, except a note that `supersedes` a held-type note, which is held like an edit to it. Held proposals live in the DO, touch no file until released, and release early when you approve or verify them.
- **Only you decide proposals and conflicts.** An agent can withdraw its own proposals, nothing more.

## 4. What always needs your approval

One Kipi passkey signs you in and approves changes. Kipi keeps its public key and checks every signature itself, because Clerk can't prove which passkey answered which challenge (security.md, "Passkeys"). For sign-in, Kipi then asks Clerk for a one-use ticket that lasts a minute and starts your Clerk session, but only while the Clerk instance's hosted Account Portal is off, since that portal would redeem a ticket from a link (security.md, "Passkey sign-in"). Email and a passkey you made with Clerk before still sign you in, and approve nothing.

Each approval takes a fresh passkey challenge for the change the site shows, bound by the Worker to your session and record. The change is named by its plan hash, the record's challenge for the secret, fill or file and its revision, or a review nonce. With no Kipi passkey yet, your device creates one over that bound challenge, and the verified registration approves the change in one prompt. With one, you sign the challenge. The request approving that change from that session takes the check once, within two minutes, while the passkey is still on your account. An expired or canceled prompt, a different change, record or session, and a sign-in with any factor approve nothing. The record keeps the session, record, change, passkey and time as proof. If the change moves on before you approve it, the record refuses the old plan or challenge.

A check for no change in particular opens originals (§5) or lets you remove a passkey. A review session opens with a check for its nonce and covers verify, fix and undo on the items shown for ten minutes; a new check renews it. Scope grants, privacy loosening, secret use and bulk deletes take their own checks. The device prompt identifies Kipi. The site shows the change, so a script running as you on the site could request a different change, but it can't reuse an existing check for it. Agents, tokens, settings notes and chat clients can only link you to the approval page.

The list:

- Any change whose _effect_ alters, clears or deletes a value you verified, or sets verification, however it arrives: an update, a delete, an `undo`, a move or type change, a replacement or a schema change. A verified body counts as a value: the body of a note checked with `body: true`, or any body when the verification doesn't list its fields. The DO checks the transaction's result against its own verification records, so clearing `verified` first and then editing doesn't get around this.
- Deleting more than 5 notes, or an update matching more than 20.
- Loosening privacy: making a sensitive note normal or a local-only note synced, or turning "Help improve search" back on.
- Granting or raising a connection's level or a token's scope. Direct reads of saved secrets take a separate passkey check after sensitive access is on, bound to the connection, its revision and the resulting grants.
- Filling with a secret whose policy is `ask`, submitting a form, and emailing anyone but you.
- Every `organize` run, and any change to the manifest (types, schema merges, new top-level areas), an undo's included.

**New passkeys** sign in and approve at once. Kipi emails you when one is added, so someone who takes over your email can sign in, add a passkey and approve at once. Removing a passkey takes a check with one of yours, and a removed one neither signs in nor approves. If you lose them all, sign in by email and add one.

## 5. Privacy classes

| Class         | Examples                                                                 | Rule (same in every mode)                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **normal**    | Roles, projects, papers, awards                                          | Synced, indexed, private by default                                                                                                                                                                                                        |
| **sensitive** | Grades, test scores, passport details, health, finance, family           | Synced and indexed in a separate sensitive index. Visible to you, and to a connection only if you grant it the `sensitive` scope, with your passkey, on the site (off by default). Never in emails, notification previews or shared caches |
| **secret**    | Passport and national ID numbers, portal passwords, bank account numbers | Secrets vault only: never indexed; direct reads require sensitive access and a separate grant. Identity numbers stay masked                                                                                                                |

**Saved secrets.** Sensitive access lets an agent list secret names and read eligible files. Existing connections keep that access and start with direct reads off. On the account page you can separately allow a connection to receive eligible values in tool output, even for secrets set to ask before filling. Identity numbers show only their last three characters. `never` entries and secrets awaiting proposal acceptance stay withheld. The record logs your decision and each read, by name only. Stopping direct reads keeps notes. Stopping sensitive access clears both grants, and restoring it restores only sensitive access. Offline and background calls never receive values.

A write connection can request a fill by name without either grant. The extension delivers it only when you press Fill on the saved domain, after any required passkey approval. The agent receives no value from a fill.

**Vault documents** are scans that print secret values (passport, national ID, visa, bank statements). They are stored encrypted and never indexed. Their text, page images and file URLs never reach agents; agents get a redacted summary. A redacted summary beyond kind, issuer and dates is offered only where a structured parse (like MRZ) defines exactly what is kept. Passport fields come from a deterministic MRZ parse on the server: name, nationality and dates go to the note (from a photo or scan, only fields its printed zone confirms), and the number goes to the vault. You view the original on the site after a passkey check. Vault storage ships in M0, before any upload.

- **Every upload starts unclassified** and is treated as a vault document: no indexing, and no extracted text or page images for agents. Its summary says only "unclassified document, waiting for you".
- It clears only when server-side checks (MRZ, IBAN and ID-number patterns) find nothing _and_ you confirm its kind. Marking the kind at upload replaces the confirmation tap. The checks always run, and anything they detect stays vaulted whatever kind was chosen.
- A PDF that prints text and also holds a picture or a form (a CV with a headshot, a transcript with a crest) is never cleared, since nothing reads its picture. If the checks read all of its text and found nothing and you confirm its kind, that text is searched as sensitive, like a cleared file's, while the file stays unclassified. A kind you confirmed before this rule isn't that consent: confirming it again hands agents its text, so it needs your passkey.
- A photo or a scan is never cleared, because OCR can't vouch it read all of it. A scan is a PDF the checks can't clear whose pages are images, including one whose software laid an invisible reading of the page under it. It reaches an agent one way only: you open it on the site and let your Claude see it, with your passkey, vault document or not, since that hands the picture itself to a model. Then a connection with the `sensitive` scope (never a background run) can get the photo as an image, or the scan as page images, to file it, with its kind, upload day and what the checks found (kinds, never values). Turning it off needs no passkey and holds at once. Its class doesn't change, and its text still never reaches search or an agent.
- Every upload lands in `unorganized/` until you or your agent move its note, and its file moves with it.

**Search samples ("Help improve search").** On for every record unless the person turns it off on the account page. Each `search` and `ask` context an agent runs in the cloud leaves the record as a sample for the Kipi team, redacted inside the record first (packages/base `sharing.ts`, packages/core `redact.ts`). A sample holds:

- the question, with emails, links, logins, long numbers and IDs removed;
- each normal note search found, by its type and redacted title; each other note by its type alone; a file's page only as a page;
- the notes the agent opened next that search hadn't shown, the same way;
- numbers only beside them: how search ranked each, what each cost the answer, why a missed one was left out, and a short hash for the connection so one agent's searches read in order.

Never a file, a note's text or field values, a secret, an `ask` verify draft, or anything from a laptop offline. If the upload checks still find anything in the redacted text, none of it is kept. Turning it off needs no passkey, holds from the next call and deletes every kept sample. Turning it on again is privacy loosening (§4). Without it, search telemetry is counts and labels only (docs/operations/telemetry.md).

Not built yet: making any note or folder local-only when a local copy exists. That trades its cloud features for never leaving the disk.

**What a laptop copy holds.** By default, normal notes. Not built yet: their files on disk; the daemon syncs markdown only. Sensitive notes stay in the cloud unless you choose "keep sensitive notes on this laptop" for a device you marked as yours. Vault-document files are never written to disk, only their sidecar notes. On disk, the sensitive scope binds only Kipi's tools, not other programs that read files, and the plan says so. Kipi's Claude Code hook also blocks agents' file reads of the folders that hold sensitive notes, vault documents and the inbox (`apps/cli/src/hook.ts`).

## 6. Retention and deletion

- Deleted notes are tombstones for 30 days, then purged. Undo works from revision history (inverse changes) for 30 days.
- Search samples are kept 30 days, then purged by the daily sweep. Turning "Help improve search" off deletes them at once.
- Not built yet: deleting an account. The plan: it removes live data (DO storage, R2 files, indexes, Neon rows, search samples) within 24 hours. Disaster-recovery copies (DO point-in-time recovery, Neon's restore window) expire within 30 days and are never restored into a deleted account.
- Not built yet: the settings page listing processors and what they keep (email delivery logs, treg call logs).
