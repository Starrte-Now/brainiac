# Glossary

Shared vocabulary across Kipi. Rules about who may do what belong in [the contract](./01_contract.md), and
ownership and lifecycle constraints in the [architecture](./02_architecture.md).

## Record and notes

| Term           | Meaning                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Record         | One person's, or one company's, notes, files, history and settings. Also called a base. Each has its own store and writer.  |
| Record's store | Where a record lives in the cloud: its notes, change feed, approvals, search index, jobs outbox and live sockets.           |
| Note           | One markdown file with typed front-matter. The stored form is the raw text, and front-matter is parsed from it for queries. |
| Type           | A note's schema (Role, TestScore, Application, ...): its fields, folder, headline and key.                                  |
| Manifest       | `okf-base.yaml`, the record's declared types and their versions. It changes only through an `organize` run.                 |
| Bundle         | A record as files on disk: notes plus the manifest, readable by any OKF tool without Kipi.                                  |
| Revision       | A note's version number. Approvals, held proposals and job results name the revision they were made for.                    |
| Run            | Changes made together by one call (a batch, an import, an `organize`), undone as one unit.                                  |
| Superseded     | A note another note names in its `supersedes`, such as an older test attempt. It stays queryable but meets no requirement.  |
| Synced block   | The `synced:` mapping a connector owns on a note. A connector may refresh only its own block.                               |
| Sidecar        | The Document or Photo note that describes an uploaded file. Moving the sidecar moves the file.                              |

## Sync and devices

| Term        | Meaning                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------- |
| Seq         | The record's change number. Every mutation is one transaction that assigns the next seq. |
| Change feed | The record's ordered list of changes by seq. Clients resume from a cursor into it.       |
| Local copy  | A laptop folder kept in sync with the record. A working copy, never the authority.       |
| Daemon      | The `kipi daemon` process that keeps a local copy in sync and runs background filing.    |
| Local-only  | A note whose authority is the disk and which never reaches the cloud. Not built yet.     |

## Changes and approvals

| Term           | Meaning                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Proposal       | A change waiting for the person to accept or reject. Conflicts and schema changes are proposals too.                                             |
| Held type      | A type marked `held: true` in the manifest: the fact types.                                                                                      |
| Hold window    | How long a write-level change to an existing value on a held type waits before it applies. 3 days unless the person sets another per connection. |
| Held proposal  | A change waiting out the hold window. It applies on its own when the window ends, or earlier when the person approves.                           |
| Verified       | A note's `verified` block: the values, and optionally the body, the person checked at a revision.                                                |
| Approval       | The person's passkey check recorded against one exact change. The contract lists what needs one.                                                 |
| Passkey check  | One fresh passkey signature over a challenge the server bound to a session, a record and a change.                                               |
| Review session | A passkey check over a review nonce that covers verify, fix and undo on the items shown, for a short time.                                       |

## Access

| Term           | Meaning                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Connection     | An agent's, app's or CLI's access to one record, with a level, scopes and a selection.                                                 |
| Level          | What a connection may do: read, propose or write.                                                                                      |
| Scope          | An extra grant on a connection. The `sensitive` scope lets it see sensitive notes.                                                     |
| Selected notes | A connection limited to chosen notes, folders and types. Also called the filter. See [the filter](./06_agent-interface.md#the-filter). |
| Principal      | Who a read is for: the person, or a connection with its selection and scopes. Every read is projected through one.                     |
| Member         | Someone in a company, as an owner, editor or viewer. The shared database has the only list.                                            |
| Seat           | A member's connection in the company's record. It holds them to their role the way any connection is held.                             |
| Background run | A headless agent session, such as the daemon's filer. The record narrows it to propose, with no sensitive scope.                       |

## Privacy and files

| Term           | Meaning                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Privacy class  | normal, sensitive or secret. It decides indexing, caching and who may read. See [the contract](./01_contract.md).          |
| Sensitive      | The class for grades, test scores, identity details, health, finance and family. Indexed apart, hidden by default.         |
| Saved secret   | A value in the secrets vault (a passport number, a portal password). Never indexed.                                        |
| Vault document | A scan that prints secret values. Stored sealed, never indexed, never shown to an agent unless the person shares the scan. |
| Unclassified   | Every upload's starting state, treated as a vault document until the checks find nothing and the person confirms its kind. |
| Upload checks  | Server-side pattern checks (MRZ, IBAN, ID numbers) that keep a file vaulted when they find a secret.                       |

## Agents and background work

| Term        | Meaning                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Inbox       | Raw input waiting to be filed into notes. An agent takes items under a lease, so two agents never file the same item.                  |
| Filer       | The agent that files the inbox: the person's own Claude, or a background run on the daemon.                                            |
| Check       | A deterministic rule over the current notes, such as a requirement check or a review flag. No model runs a check.                      |
| Connector   | An integration that proposes notes from an outside source (GitHub, DOI, ORCID, profiles, links). See [connectors](./08_connectors.md). |
| Jobs outbox | Follow-up work (extract, embed, refresh, remind) written in the same transaction as the change that needs it.                          |

## Infrastructure terms

Other pages use these words instead of vendor names. The [architecture](./02_architecture.md#todays-providers) maps
each one to today's provider.

| Term                                      | Meaning                                                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The server                                | The process that answers every request and routes it to a record. It keeps no record state.                     |
| The shared database                       | Data that spans records: the registry of records, passkeys, GitHub installations, search samples, usage events. |
| File storage                              | Where uploaded files' bytes live, sealed with the record's data key.                                            |
| Background jobs                           | The work the jobs outbox dispatches after a change commits.                                                     |
| The record's wake-up timer                | The per-record timer that dispatches jobs and starts scheduled work.                                            |
| The cloud extraction and embedding models | Deterministic models that turn documents into text and text into vectors. No generative model.                  |
| The edge cache                            | The shared cache in front of the server. It holds the site's shell and static assets only.                      |
