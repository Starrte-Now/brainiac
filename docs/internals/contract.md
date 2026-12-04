# The contract

One set of rules for authority, models, permissions, approvals, privacy and retention. When any other section seems to say something different, this section wins.

## 1. Who holds the truth

- The person's Base Durable Object (DO) is the authority for every synced note. A laptop folder is a working copy: editable offline and synced through the protocol in "Sync engine".
- **Local-only notes** (an explicit opt-in per note or folder): the disk is the authority. They never reach the cloud; the site shows only a count. There is no hold window and no approval list on disk: anything with your shell can change a local-only note.
- **The stored form is the raw markdown text.** Front-matter is parsed from it for queries. An edit changes only the YAML node or the markdown block it touches: every byte outside it stays as it was. A property test checks exactly that.

## 2. Models: your subscription, not ours

- Every model task (filing the inbox, reading a hard scan, answering, drafting, organizing) runs in **the person's own agent on their own subscription**: Claude Code, claude.ai (web, desktop, phone) with the Brainiac connector, T3 Code, Codex, or any MCP client.
- Brainiac itself runs no Claude and needs no API key. It runs only cheap, deterministic infrastructure: document-to-text (Workers AI `toMarkdown`), embeddings, search, checks.
- Later, for people who add their own API key: an Ask box and a hosted filer on the site itself.
- Brainiac never stores or proxies anyone's subscription login.

## 3. Who may change what

| Actor                                                                                              | How it writes                                              | Level                                                     |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------- |
| **You on the site or phone**                                                                       | Direct edits                                               | Everything; the approval list below needs a passkey check |
| **The `brainiac` CLI and MCP clients** (yours or an agent's: one credential can't tell them apart) | Through Brainiac's tools                                   | **read**, **propose** or **write**, per connection        |
| **Unattributed file edits** (anything writing the vault folder directly)                           | Synced like a write-level edit                             | write, minus the approval list                            |
| **Connectors**                                                                                     | Proposals; they may refresh only their own `synced:` block | propose                                                   |

- **Attribution is honest, not total**: changes made through Brainiac's tools are attributed and can be held. Brainiac's Claude Code hook is advisory: it blocks Edit, Write and shell commands that touch the vault path, plus Read, Grep and Glob on sensitive folders, `documents/files/`, `unorganized/` and `inbox/`, and points to the tools, but an agent with an unrestricted shell or another client can still write files. Those writes are unattributed: they sync without the hold window, and the approval list still binds them. People who let agents loose on the folder should use cloud mode or local-only notes, and the plan says so rather than promising more.
- **Hold window**: a write-level change through the tools that changes an _existing value_ on a note whose **type** is a held type (the fact types: Education, TestScore, Role, Paper, Project, Award, Trip, IdDocument and the rest of the held areas in the manifest) becomes a held proposal with `auto_apply_at` (default 3 days, per connection). It's keyed on type, so moving a note can't escape it, and moving a note out of a held area is held too. Creating a new note is never held, since new notes start unverified, except a note that `supersedes` a held-type note, which is held like an edit to it. Held proposals live in the DO, are not applied to any file until released, and are released early when you approve or verify them.
- **Only you decide proposals and conflicts.** An agent can withdraw its own proposals, nothing more.

## 4. What always needs your approval

Sign-in is Clerk. Approving takes one of your passkeys for approvals, which Brainiac keeps itself: a passkey you sign in with can't approve, because Clerk counts it the same as an email code. You sign with it, the Worker checks the signature and notes that your session signed just now, and the request that follows names the plan hash (the list of note, base revision and patch it covers) or the challenge of the exact change. A session that signed in the last two minutes approves, and the record keeps that proof with the one change it lets through; a change that moved on since you were asked no longer matches and is refused. The proof names your session and the time, not the change: while it lasts, a page of the site running as you could approve something else. A session that signed in with an email code, Google or a sign-in passkey alone approves nothing. A review session opens with one passkey check, is valid for 10 minutes and is renewed only by a new check. It covers just verify, fix and undo on the items shown in that session; scope grants, privacy loosening, secret use and bulk deletes always need their own approval. An agent, a token, a settings note or a confirm box inside a chat client can never create an approval; they only show the approval link.

- Any change whose _effect_ alters, clears or deletes a value you verified, or sets verification, however it arrives: an update, a delete, an `undo`, a move or type change, a replacement or a schema change. The DO checks the transaction's result against its own verification records, so clearing `verified` first and then editing doesn't get around this.
- Deleting more than 5 notes, or an update matching more than 20
- Loosening privacy (for example making a sensitive note normal, or a local-only note synced)
- Granting or raising a connection's level or a token's scope
- Using a secret whose policy is `ask`, submitting a form, and emailing anyone but you
- Every `organize` run, and any change to the manifest, an undo's included: types, schema merges and new top-level areas

**New passkeys wait**: a passkey added in your account's first hour approves at once, which is signing up. Any other waits 72 hours, with a notice to your address, and until it has waited or you remove it nothing on your record can be approved or opened as an original. So someone who takes over your email address and adds a passkey can approve nothing for three days, and you are told; removing a passkey that can already approve takes a passkey check, so they can't take yours away either. Losing every passkey is the same wait: sign in by email, add a new one, and it approves after 72 hours.

## 5. Privacy classes

| Class         | Examples                                                                 | Rule (same in every mode)                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **normal**    | Roles, projects, papers, awards                                          | Synced, indexed, private by default                                                                                                                                                                                        |
| **sensitive** | Grades, test scores, passport details, health, finance, family           | Synced and indexed in a separate sensitive index. Visible to you, and to a connection only if you grant it the `sensitive` scope when connecting (off by default). Never in emails, notification previews or shared caches |
| **secret**    | Passport and national ID numbers, portal passwords, bank account numbers | Secrets vault only: never indexed, never returned to agents (see "Secrets")                                                                                                                                                |

**Vault documents**: scans that print secret values (passport, national ID, visa, bank statements) are stored encrypted and are never indexed, and their text, page images and file URLs are never returned to agents. Agents get a redacted summary instead. Passport fields come from a deterministic MRZ parse on the server: name, nationality and dates go to the note (from a photo or scan, only the fields its printed zone confirms), and the number goes to the vault. You view the original on the site after a passkey check. **Every upload starts unclassified** and is treated as a vault document: no indexing, no extracted text and no page images for agents, and its summary says only "unclassified document, waiting for you". It's cleared only when server-side checks (MRZ, IBAN and ID-number patterns) find nothing _and_ you confirm its kind; marking the kind at upload just replaces that confirmation tap. The checks always run, and anything they detect stays vaulted whatever kind was chosen. A PDF that prints its text and also holds a picture or a form (a CV with a headshot, a transcript with a crest) is never cleared either, since nothing reads its picture; but once the checks read all of its text and found nothing, and you confirm its kind, that text is searched as sensitive, as a cleared file's is, while the file itself stays unclassified. A kind you confirmed before this rule isn't that consent: confirming it again hands agents its text, so it needs your passkey. A photo or a scan (a PDF the checks can't clear, its pages images, including one whose software laid an invisible reading of the page under it) is never cleared (OCR can't vouch it read all of it), so it reaches an agent only one way: you open it on the site and let your Claude see it, with your passkey, vault document or not, since that hands the picture itself to a model. Then a connection with the `sensitive` scope (never a background run) can get that photo as an image, or the scan as its pages' images, to file it, with its kind, upload day and what the checks found (kinds, never values); turning it off needs no passkey and holds at once. Its class doesn't change: its text still never reaches search or an agent. Every upload lands in `unorganized/` until you or your agent move its note, and its file goes with it. Vault storage ships in M0, before any upload. A redacted summary beyond kind, issuer and dates is only offered where a structured parse (like MRZ) defines exactly what is kept.

Any note or folder can additionally be made local-only, when a local copy exists. That trades cloud features for that note for never leaving the disk.

**What a laptop copy holds**: by default, normal notes, their files and your local-only notes. Sensitive notes stay in the cloud unless you choose "keep sensitive notes on this laptop" for a device you marked as yours. Vault-document files are never written to disk; only their sidecar note is. On disk, the sensitive scope binds only Brainiac's tools, not other programs that read files, and the plan says so. Brainiac's Claude Code hook also blocks Read, Grep and Glob on sensitive folders, `documents/files/`, `unorganized/` and `inbox/`.

## 6. Retention and deletion

- Deleted notes are tombstones for 30 days, then purged. Undo works from revision history (inverse changes) for 30 days.
- Deleting an account removes live data (DO storage, R2 files, indexes, Neon rows) within 24 hours. Disaster-recovery copies (DO point-in-time recovery, Neon's restore window) expire within 30 days and are never restored into a deleted account.
- Processors and what they keep (email delivery logs, treg call logs) are listed on the settings page.
