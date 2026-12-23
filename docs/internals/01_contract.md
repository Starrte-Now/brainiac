# The contract

One set of rules for authority, models, permissions, approvals, privacy and retention. When another doc
disagrees with this page, this page is right and the other doc is the bug. [Security and privacy](./07_security.md)
says how each rule is enforced. Terms are defined in the [glossary](./00_glossary.md).

## 1. Who holds the truth

- **The record is the authority for every synced note.** A local copy is a working copy, editable offline and
  synced through the [sync engine](./04_sync-engine.md).
- **Local-only notes take the disk as their authority.** Not built yet. The plan is an explicit opt-in per note or
  folder. They never reach the cloud, and the site shows only a count. The disk has no hold window and no approval
  list, so anything with the person's shell can change a local-only note.
- **The stored form is the raw markdown text.** Front-matter is parsed from it for queries. An edit changes only the
  YAML node or markdown block it touches, and every byte outside it stays as it was. A property test checks exactly
  that.

## 2. Models: the person's subscription, not ours

- **Every model task runs in the person's own agent, on their own subscription.** That covers filing the inbox,
  reading a hard scan, answering, drafting and organizing. The agent is Claude Code, claude.ai (web, desktop, phone)
  with the Kipi connector, T3 Code, Codex, or any MCP client.
- **Kipi runs no generative model and needs no API key.** It runs only cheap, deterministic work: document-to-text
  and embeddings through the cloud extraction and embedding models, search, and checks.
- **Kipi needs no model to stay up.** When the person's Claude hits a limit or an outage, the site, sync, search,
  review and questions keep working, and inbox items wait.
- **Kipi never stores or proxies anyone's subscription login.**
- Not built yet: an Ask box and a hosted filer on the site, for people who add their own API key.

## 3. Who may change what

| Actor                                                                                                 | How it writes                                              | Level                                               |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------- |
| **The person on the site or phone**                                                                   | Direct edits                                               | Everything. The approval list needs a passkey check |
| **The `kipi` CLI and MCP clients** (the person's or an agent's: one credential can't tell them apart) | Through Kipi's tools                                       | **read**, **propose** or **write**, per connection  |
| **Unattributed file edits** (anything writing the local copy's folder directly)                       | Synced like a write-level edit                             | write, minus the approval list                      |
| **Connectors**                                                                                        | Proposals. They may refresh only their own `synced:` block | propose                                             |

### The work diary

- **Off until the person turns it on**, with a `Settings` note of kind `diary`. A connection at propose can only propose
  that note, so turning it on is theirs to accept.
- **On is standing consent for one kind of note.** Any connection at propose or above may add to `WorkLog` notes through
  `log`, without a proposal, and to nothing else. Only a `cli` connection may send git's months, which replace the newest
  one. A log the person deleted or a repo they left out is never written again.
- **On also accepts their own new GitHub repos as projects.** A fork still waits as a proposal.
- **The laptop decides what leaves it.** It sends the person's own commit subjects with secrets taken out, runs no program
  a repo's git config names, and keeps its own list of repos to leave out.
- **A log is sensitive unless the connected GitHub says its repo is public now** and its project is normal. It turns
  sensitive as soon as the repo turns private.

### Selected access

- **A selection names notes, not paths.** The person chooses a project by name and adds its supporting notes one by
  one. Each follows its id across renames, moves and restores. Folder rules match descendants at a path segment
  boundary, ignoring case and Unicode spelling. Type rules match the current type.
- **A match includes the whole live note.** Creating, moving, retyping or restoring a note can therefore change
  access. A link's text is part of its note, and the target needs its own match. An empty selection gives no notes.
- **The record checks on every request.** It checks the current selection, level and sensitive scope, on both sides
  of a change. A file needs a selected Document note plus the usual file permissions.
- **A selected connection gets less.** Selecting notes turns off direct secret reads and named fills, and removing
  the selection never turns direct reads back on. A selected connection gets no saved secrets, unrelated settings,
  history or manifest. Editing a linked draft also needs access to its application. The extension gains no new
  access.
- **Changes that reach other notes happen on the site.** With selected access, moving notes, managing attachments and
  changing a note's privacy class (including by adding grades) happen on the site. Inbox leasing and background
  filing questions need record-wide access, because a hidden decision can lock an item.
- **Existing grants carry over.** Established connections keep their grants, and the old empty scopes list means all
  notes within those grants. New remote apps start with an empty selection, chosen in Account or during laptop
  sign-in.
- **Narrowing is immediate, widening is approved.** Narrowing and disconnecting take effect at once. Widening needs a
  passkey over the exact grant and revision. The one exception: a laptop's first selection, chosen on the sign-in page
  during `kipi login`, is issued after the session is confirmed, without a passkey
  ([`devices.ts`](../../apps/worker/src/devices.ts)). It stays at propose with no sensitive scope,
  which is what any new connection gets, so choosing notes there raises nothing a passkey guards. A person signing in
  a first laptop may not have a passkey yet.
- **Revocation can't recall copies.** A disconnected laptop answers from its last sync and shows that time. Older
  laptop clients must upgrade to sync a selection, and until then files and history disclosed before can stay on
  disk. At the next sync Kipi drops notes no longer included, and revoking a token can prevent that sync. Kipi can't
  recall earlier chat messages, copies or downloads.

### Companies

A company has a record of its own, under the same rules as a person's. Nothing passes between the two unless the person
or their agent writes it there, or the person keeps one of its projects.

- **An owner is the company record's person.** They decide proposals, sign what needs a passkey and see sensitive notes,
  which in a company means owners only. An editor is held like a write connection without the sensitive scope, and a
  viewer like a read one.
- **Members come from one list**, in the shared database, read on every request. Being removed holds from the next one.
- **Owners decide goals, and what agents are told to follow** (`settings/`). A member's change to a type marked `owner: true` in the manifest is a proposal,
  whatever their level.
- **A teammate's own note is theirs.** Only they and the owners change a `TeamMember` note linked to an account: the name
  on their changes and the address their forms take both follow it. Linking takes an address the server knows is theirs.
- **An agent works there as its person, and only once let in.** The `companies` grant is off for every connection until
  the person's passkey turns it on. It gives the agent the lower of its own level and the member's role, and sensitive
  notes only when both have them. A selection of the person's notes doesn't narrow the company's.
- **What an agent's change left held never applies by itself.** The company can't see that the person cut the agent off
  since, so an owner decides it.
- **Letting someone in, or raising a role, takes an owner's passkey** over that address or member and that role, bound to
  the company. Lowering, removing and leaving take none. The last owner can't go.
- **An invite is taken once**, by its link or by signing in with its address, within 7 days. Only the link's hash is
  kept, and what one account may email in a day is capped.
- **A member of any role may keep a project in their own record.** It arrives as a proposal: the project's name, its
  summary, and the part and dates they gave. Never a file, a teammate's name, an email address, or anything of a project
  that is for owners only. Later changes to the name or summary are proposals too, and none applies by itself.
- **The company isn't told who kept a project**, and what they typed goes to their own record alone. Someone who leaves
  keeps what they accepted and hears of no more changes.
- **Reminders of what expires go to every current owner**, at the address they sign in with, and to nobody else there.
  Sensitive notes are only counted, as in a person's. One switch, on until an owner turns it off, holds for the whole
  company, and only an owner reads or changes it. The weekly questions email is never sent for a company.
- **A reminder is tried again only while no owner is known to have got it**, so one that reaches one owner and fails for
  another isn't sent again. Changing an expiry date and then changing it back can send one again.
- **Search samples and usage events are off** for a company's record.

### Attribution and the hold window

- **Attribution is honest, not total.** Changes through Kipi's tools are attributed and can be held. Kipi's Claude
  Code hook is advisory. It blocks file edits and shell commands on the local copy's path and file reads of its
  private folders ([`hook.ts`](../../apps/cli/src/hook.ts)), and points to the tools. An agent with an unrestricted
  shell or another client can still write files. Those writes are unattributed: they sync without the hold window,
  and the approval list still binds them. People who let agents loose on the folder should use cloud mode or
  local-only notes, and Kipi says so rather than promising more.
- **The hold window is keyed on type.** A write-level change through the tools to an _existing value_ on a note of a
  held type becomes a held proposal with `autoApplyAt`, 3 days by default and set per connection. Moving a note
  can't escape the hold, and moving a note out of a held area is held too.
- **Creating a note is never held**, since new notes start unverified. The exception is a note that `supersedes` a
  held-type note, which is held like an edit to it.
- **Held proposals touch nothing until released.** They live in the record, write no file, and release early when
  the person approves or verifies them.
- **Only the person decides proposals and conflicts.** An agent can withdraw its own proposals, nothing more.
- **The person sets each connection's level** on the account page. Every connection starts at propose. Raising the
  level or shortening the hold is signed with a passkey over the exact grant, at the connection's current revision
  (`setLevel` in [`connections.ts`](../../packages/base/src/connections.ts)). Lowering or lengthening it isn't, and
  once a connection is below write, what it left held waits for the person. A raise changes no other grant: the
  selected notes, sensitive access and direct reads stay as they were.

## 4. What always needs your approval

One Kipi passkey signs the person in and approves changes. Kipi keeps its public key and checks every signature
itself, because the sign-in provider can't prove which passkey answered which challenge
([Passkeys](./07_security.md#passkeys), [Passkey sign-in](./07_security.md#passkey-sign-in)). Email and a passkey
made with the sign-in provider before still sign in, and approve nothing.

- **Each approval takes a fresh challenge for the change the site shows.** The server binds it to the session and
  record. The change is named by its plan hash, the record's challenge for the secret, fill or file and its
  revision, or a review nonce.
- **The first passkey can approve.** With no Kipi passkey yet, the device creates one over that bound challenge, and
  the verified registration approves the change in one prompt. With one, the device signs the challenge.
- **A check is used once.** The request approving that change from that session takes the check once, within two
  minutes, while the passkey is still on the account. An expired or canceled prompt, a different change, record or
  session, and a sign-in with any factor approve nothing.
- **The record keeps proof.** It stores the session, record, change, passkey and time. If the change moves on before
  the person approves it, the record refuses the old plan or challenge.
- **Some checks approve no change.** A check for no change in particular opens originals (§5) or removes a passkey.
  A review session opens with a check for its nonce and covers verify, fix and undo on the items it was opened over
  (up to 50) for ten minutes. A new check starts the next session. Scope grants, privacy loosening, secret use and bulk deletes take their own
  checks.
- **Only the person can answer.** The device prompt identifies Kipi. The site shows the change, so a script running
  as the person on the site could request a different change, but it can't reuse an existing check for it. Agents,
  tokens, settings notes and chat clients can only link the person to the approval page.

The list:

- **Any change whose _effect_ alters, clears or deletes a verified value, or sets verification**, however it
  arrives: an update, a delete, an `undo`, a move or type change, a replacement or a schema change. A verified body
  counts as a value: the body of a note checked with `body: true`, or any body when the verification doesn't list
  its fields. The record checks the transaction's result against its own verification records, so clearing
  `verified` first and then editing doesn't get around this.
- **Deleting more than 5 notes, or an update matching more than 20.**
- **Loosening privacy:** making a sensitive note normal or a local-only note synced, or turning "Help improve
  search" back on.
- **Granting or raising a connection's level or a token's scope.** Direct reads of saved secrets take a separate
  passkey check after sensitive access is on, bound to the connection, its revision and the resulting grants.
- **Filling with a secret whose policy is `ask`, submitting a form, and emailing anyone but the person.**
- **Every `organize` run, and any change to the manifest** (types, schema merges, new top-level areas), an undo's
  included.

**New passkeys sign in and approve at once.** Kipi emails the person when one is added, so someone who takes over
their email can sign in, add a passkey and approve at once. Removing a passkey takes a check with one of theirs, and
a removed one neither signs in nor approves. A person who loses them all signs in by email and adds one.

## 5. Privacy classes

| Class         | Examples                                                                 | Rule (same in every mode)                                                                                                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **normal**    | Roles, projects, papers, awards                                          | Synced, indexed, private by default                                                                                                                                                                                                                  |
| **sensitive** | Grades, test scores, passport details, health, finance, family           | Synced and indexed in a separate sensitive index. Visible to the person, and to a connection only if the person grants it the `sensitive` scope with a passkey on the site (off by default). Never in emails, notification previews or shared caches |
| **secret**    | Passport and national ID numbers, portal passwords, bank account numbers | Secrets vault only, never indexed. Direct reads require sensitive access and a separate grant. Identity numbers stay masked                                                                                                                          |

- **A new note in a sensitive area, or a TestScore anywhere, starts sensitive** whoever writes it: the site, an
  agent, an import or the laptop folder. Moving a normal note into such a folder keeps its class, except in an
  `organize` run.

### Saved secrets

- **Sensitive access lists names, not values.** It lets an agent read eligible files and, on a record-wide connection, list secret names. Existing
  connections keep that access and start with direct reads off.
- **Direct reads are a separate grant.** On the account page the person can allow a connection to receive eligible
  values in tool output, even for secrets set to ask before filling. Identity numbers show only their last three
  characters. `never` entries and secrets awaiting proposal acceptance stay withheld. The record logs the decision
  and each read, by name only.
- **Turning access off is clean.** Stopping direct reads keeps notes. Stopping sensitive access clears both grants,
  and restoring it restores only sensitive access. Offline and background calls never receive values.
- **A fill gives the agent nothing.** A write connection can request a fill by name without either grant. The
  extension delivers it only when the person presses Fill on the saved domain, after any required passkey approval.
- **An ID number may fill anywhere, one passkey a site.** Every portal asks for the same passport number, so an ID
  number with no saved site fills on any https page. The secret's own name says it is one (`passport.uto`, `nid.bd`),
  since agents can't name secrets and can write notes. The passkey check names that page's
  host each time, no setting skips it, and a page that imitates any site the person has secrets for is refused. Every
  other secret stays on its saved domain.

### Vault documents

Vault documents are scans that print secret values (passport, national ID, visa, bank statements). They are stored
sealed and never indexed. Their text, page images and file URLs never reach agents, which get a redacted summary,
except a photo or scan the person shares with their Claude (below). A
summary beyond kind, issuer and dates is offered only where a structured parse (like MRZ) defines exactly what is
kept. Passport fields come from a deterministic MRZ parse on the server: name, nationality and dates go to the note
(from a photo or scan, only fields its printed zone confirms), and the number goes to the vault. The person views the
original on the site after a passkey check.

- **Every upload starts unclassified** and is treated as a vault document: no indexing, and no extracted text or page
  images for agents. Its summary says only "unclassified document, waiting for you".
- **A file clears only when the upload checks find nothing _and_ the person confirms its kind.** The checks look for
  MRZ, IBAN and ID-number patterns. Marking the kind at upload replaces the confirmation tap. The checks always run,
  and anything they detect stays vaulted whatever kind was chosen.
- **A laptop's files can open without that confirmation, once the person's passkey says so** ("Files it adds open to your agents",
  the `opensFiles` grant). It covers files added from then on by that laptop alone, in its folder or with
  `kipi add`. The checks still have to read all of a file and find nothing, so a photo, a scan and a PDF with a picture
  always wait. So does one whose kind or name suggests a passport, an ID, a visa, a bank statement or a photo, in the
  same words that keep a kind in the vault ([`file-kinds.ts`](../../packages/core/src/file-kinds.ts)). The file records
  which laptop's grant opened it (`openedBy`), the site shows it as one nobody has looked at, and anything the person
  says replaces it. Turning it off needs no passkey and closes nothing already open.
- **A PDF with a picture or a form is never cleared**, such as a CV with a headshot or a transcript with a crest,
  since nothing reads its picture. If the checks read all of its text and found nothing and the person confirms its
  kind, that text is searched as sensitive, like a cleared file's, while the file stays unclassified. A kind
  confirmed before this rule isn't that consent. Confirming it again hands agents its text, so it needs a passkey.
- **A photo or a scan is never cleared**, because OCR can't vouch it read all of it. A scan is a PDF the checks can't
  clear whose pages are images, including one whose software laid an invisible reading of the page under it. It
  reaches an agent one way only: the person opens it on the site and lets their Claude see it, with a passkey, vault
  document or not, since that hands the picture itself to a model. Then a connection with the `sensitive` scope
  (never a background run) can get the photo as an image, or the scan as page images, to file it, with its kind,
  upload day and what the checks found (kinds, never values). Turning it off needs no passkey and holds at once. Its
  class doesn't change, and its text still never reaches search or an agent.
- **Every upload lands in `unorganized/`** until the person or their agent moves its note, and its file moves with
  it.

### Search samples ("Help improve search")

On for every record unless the person turns it off on the account page. Each `search` and `ask` context an agent runs
in the cloud leaves the record as a sample for the Kipi team, redacted inside the record first
([`sharing.ts`](../../packages/base/src/sharing.ts), [`redact.ts`](../../packages/core/src/redact.ts)). A sample
holds:

- the question, with emails, links, logins, long numbers and IDs removed;
- each normal note search found, by its type and redacted title, each other note by its type alone, and a file's
  page only as a page;
- the notes the agent opened next that search hadn't shown, the same way;
- numbers only beside them: how search ranked each, what each cost the answer, why a missed one was left out, and a
  short hash for the connection so one agent's searches read in order.

A sample never holds a file, a note's text or field values, a secret, an `ask` verify draft, or anything from a laptop
offline. If the upload checks still find anything in the redacted text, none of it is kept. Turning it off needs no
passkey, holds from the next call and deletes every kept sample. Turning it on again is privacy loosening (§4).
Without it, search telemetry is counts and labels only ([search telemetry](./09_search-telemetry.md)).

### Usage events ("Help improve Kipi")

On for every record unless the person turns it off on the account page. It shows the Kipi team where people and their
agents get stuck. An event holds:

- from the site ([`usage.ts`](../../apps/web/src/usage.ts)): pages by their route, controls by their markup, clicks
  that did nothing, errors shown, crashes, forms left half done and the field they stopped at, slow and failed
  requests, passkey outcomes and which setup steps are done;
- from each agent call ([`usage.ts`](../../packages/base/src/usage.ts)): the tool, the client, how it ended, the
  names of its arguments, and why it failed with every argument's value masked. Also numbers about it: how long the
  call and its answer were, how many notes it returned, how long it waited, and whether it repeated an earlier call;
- from each laptop ([`health.ts`](../../apps/cli/src/health.ts)), at most every 15 minutes: its platform, how many notes
  and files it holds or waits to send, and how many aren't synced for each of a fixed set of reasons. The reasons in
  words stay on the laptop, since they can name a file;
- what an agent says with the `report` tool, redacted inside the record first.

Apart from an agent's own words in a report, an event never holds a note's text, title, path or id, a field's value,
a search question, or anything the person types. The `report` tool asks agents to leave record content out. A field
the person named themselves is sent as `custom`. Turning it off needs no passkey, deletes every kept event, and wins
every race with an event in flight. Turning it on again needs no passkey either, since events describe use, not the
record.

A message the person sends with "Something off?" is theirs to give. It goes to the team as written, with the page it
was sent from, whether or not they share usage. Turning sharing off deletes earlier messages too.

### What a laptop copy holds

- **Normal notes by default, with their files.** `kipi files off` leaves only notes syncing.
- **Sensitive notes stay in the cloud** unless the person runs `kipi sensitive on` on that laptop. It asks them in a
  terminal, and Kipi's hook refuses an agent that tries. An agent that works around both already holds the laptop's
  sign-in, so what protects the notes is the connection's sensitive scope, which takes the person's passkey. `kipi sensitive off` takes the copies off the disk.
- **Kipi never writes a vault document to disk**, only its sidecar note. A file whose checks haven't finished, or whose
  kind the person hasn't confirmed, counts as one.
- **A cleared file goes to a laptop only beside a note that laptop may hold.** A normal file goes to any connection that
  sees its note. A sensitive file needs both the connection's sensitive scope and the device's setting. A selected
  connection gets a file only through its selected Document note. The record decides each time
  ([`laptop-files.ts`](../../packages/base/src/laptop-files.ts)), and the device's setting can only narrow the answer.
  Every upload that clears is sensitive today.
- **A file that stops being allowed leaves the disk at the next sync**: reclassified, its note withheld or deleted, or
  the access removed. That holds with file sync off or paused. A copy the person has edited is theirs and stays. A
  connection hears nothing of a file it may not have, beyond what its sidecar note shows.
- **A file the person saves in the folder is theirs.** It is uploaded as an unattributed edit (§3) and starts
  unclassified. Kipi never moves or deletes that original, even when the file turns out to be a vault document.
- **Deleting or changing a file on the laptop never deletes it in the record.**
- **On disk, the sensitive scope binds only Kipi's tools**, not other programs that read files, and Kipi says so.
  Kipi's Claude Code hook also blocks agents' file reads of the folders that hold sensitive notes, vault documents,
  notes' files and the inbox ([`hook.ts`](../../apps/cli/src/hook.ts)).
- Not built yet: making any note or folder local-only when a local copy exists. That trades its cloud features for
  never leaving the disk.

## 6. Retention and deletion

- **Deleted notes are tombstones for 30 days, then purged.** Undo works from revision history (inverse changes) for
  30 days. A run's changes expire together, 30 days after its newest, so undoing a run undoes all of it or none.
- **Search samples are kept 30 days**, then purged by the daily sweep. Turning "Help improve search" off deletes them
  at once.
- **Usage events and messages to the team are kept 90 days**, then purged by the daily sweep. Turning "Help improve
  Kipi" off deletes them at once.
- **Deleting an account removes live data within 24 hours.** Not built yet. The plan: it removes the record's store,
  its files in file storage, indexes, its rows in the shared database, its search samples and its usage events.
  Disaster-recovery copies (the record store's point-in-time recovery, the shared database's restore window) expire within 30 days and
  are never restored into a deleted account.
- Not built yet: the settings page listing processors and what they keep (email delivery logs, page-reader call
  logs).
