# Security and privacy

[The contract](./01_contract.md) states the rules: levels, the hold window, the approval list, privacy classes and
retention. This page says how they are enforced and which traps the code guards. The record checks every read and
write itself. The server proves who is asking and binds each passkey check to one exact change, and the record
trusts it for both.

## Secrets

Passport numbers, portal logins and test registration numbers live in a vault. Notes hold `secret:name`
references only. Whoever receives a value has it, so Kipi controls where a value can go. A person's own Claude
can reach everything they keep, secrets included: people store what they mean their agent to use, and nobody
keeps a card number here.

A value goes to one of two places. The site never shows a saved value again, not even to the person
([`secrets.ts`](../../packages/base/src/secrets.ts)).

- **`fill_form`.** Into a form field on the secret's saved domain, when the person presses Fill in the
  extension. The agent never receives the value, and lookalike domains are refused. An ID number with no saved
  domain goes to any https page, under a passkey that names the host ([contract §5](./01_contract.md)).
- **`get {secrets}`.** The agent's model, as tool output. It needs sensitive access plus a separately approved
  direct-read grant, and never works in a background run. Identity numbers (one an IdDocument's `number` names)
  are masked to the last 3 characters, a `never` secret is withheld, and each read is logged (`secret:<name>`).

Rules:

- **No secret injection into commands.** A command that receives a secret can store or print it
  (`gh auth login --with-token` lets `gh auth token` print it back), and on a laptop an agent's shell is the
  person's shell. So there is no `kipi with`.
- **Fill policies.** `ask` (the default) needs approval per fill. `allow` skips that prompt. Both permit
  separately authorized direct reads. `never` blocks fills and reads.
- **A secret written with a proposal dies with it.** Rejecting or withdrawing the proposal deletes the secret in
  the same transaction, unless a note (even trashed) or another open proposal names it, or the person saved it
  since. Secrets the person saved belong to no proposal.

### The fill path

Code: [`secrets.ts`](../../packages/base/src/secrets.ts), domain rules in
[`domains.ts`](../../packages/core/src/domains.ts).

- **A stored fill holds no value.** `fill_form` (write level) stores field names, the agent's own values and
  secret names for 15 minutes. It is refused up front when a secret couldn't go to that page (`never`, no saved
  domain unless it is an ID number, another host). The refusal may name a secret's saved domain, or for an unknown name the secrets that
  could fill that page, never a value.
- **Hosts match strictly.** A host is the URL parser's, https only, and a URL with credentials before the host is
  refused. A host matches only when it is the saved domain or a subdomain. A refused host that imitates the
  domain (an IDN label, the name inside another, a letter or confusable pair off) is flagged as "likely phishing".
- **Values leave only through the person's session.** The extension's Fill press sends `POST /api/fills/<id>`
  with the page's URL, and the fill and its secrets are judged again then. An `ask` secret needs a passkey over
  `fillHash`, which covers the fill, the host, and each secret's domain and a digest of its sealed bytes, so a
  value replaced while the prompt is open isn't released. A fill is used once, and its release is an audit row
  under the asking connection.
- **Only the person saves secrets**, on the site's Secrets page, which never shows a value. Making a secret
  `allow` on a new domain needs a passkey over `secretHash`. It names the value (an HMAC under the data key, never
  a plain digest) and the record's count of secret saves, which is never reset, so re-saving a forgotten secret
  can't replay a signature from a passkey that keeps no counter.
- **The extension trusts only Chrome.** It reads the tab's URL from Chrome, never from an agent or the page,
  writes released values straight into that tab's fields, and never logs or stores them. Its origin
  (`EXTENSION_ORIGIN`, fixed by the manifest key) may POST only to `/api/fills/<id>` and its `/dismiss`.
- **Passkey fills go through the site.** An extension can't ask for a passkey for the site's RP id, so an `ask`
  secret answers 409 and opens the site's `/fill` page. The page shows the fill as the record lists it, signs the
  challenge the record lists with the fill (never one from the URL), and posts it to itself. A script the
  extension put in that tab hands it back to press Fill again. The server holds that check for that fill, once.

Traps:

- A page that moves after the click gets nothing, same site included. The page script checks it is still at the
  click's URL, in the document it writes to. A passkey fill checks the tab again after signing.
- A label shared by two forms fills only the form with the most named fields, and nothing on a tie.
- Nothing is ever submitted.

### Storage

- **One cloud vault for every mode.** Secrets are never written to a laptop.
- **Everything sealed is sealed with the record's data key.** Each secret and every uploaded file is sealed
  (AES-256-GCM, bound to its name or hash) with that key. The record keeps it wrapped by the stage's `VAULT_KEY`,
  which lives in the deployment's secret store. Every unseal is audited.
- **Replacing `VAULT_KEY` makes every vault unreadable.** Prod's is protected like any prod resource. Rotation
  keeps the old key bound beside the new one until every record has rewrapped
  ([runbook](../../infra/README.md#rotating-the-vault-key)). A record wrapped by a key the server no longer holds
  refuses to open and never makes a new data key.

## Files

[`vault.ts`](../../packages/base/src/vault.ts) holds the rules for who sees a file, and
[`pages.ts`](../../packages/base/src/pages.ts) for what a PDF hides. `viewFile` is the one projection of a file
for every read surface. `fileReaches` decides what a connection may reach of a file. It judges the file itself,
never the note that names it, so a normal note naming an upload reveals nothing about it. A restricted
connection reaches only selected files.

**Sharing a photo or scan** (`shareFile`) is the one way a file's picture reaches an agent. A scan here is a PDF
still unclassified or vaulted. A cleared PDF's text already reaches agents.

- Sharing needs a passkey over `shareHash`, vault document or not, since the checks can't vouch for a photo. The
  hash names the file's share count, so a signature works once.
- Only a connection with the sensitive scope gets it, never a background run. `photoFor` decides again after
  reading file storage, so a share stopped or a grant narrowed mid-load still holds.
- Sharing never changes the class or exposes OCR text.

**Clearing checks** ([`checks.ts`](../../packages/core/src/checks.ts)):

- **They err toward finding.** A false hit only keeps a file vaulted. They only tighten: what one extraction
  found stays found.
- **They read only text that hides nothing.** Plain text, markdown or CSV with no markup, character references or
  long encoded runs. Anything else is `unreadable` and can't clear. A PDF's text layer and metadata come from a
  background job, and the checks read all of it.
- **A new extraction pulls old readings out of search first.** When extraction changes (`PIPELINE`), every file
  it read leaves search in the transaction that queues its new reading, so nothing the old one let through is
  found in between.
- **A connection's kind is a suggestion.** Loosening a confirmed kind needs a passkey over `kindHash`, which
  names the file's revision.
- **File ids are keyed.** A file's id is an HMAC under the data key, so an agent can't test guesses at a vault
  file's contents offline. Uploading the exact bytes still shows whether the record has them.

### PDFs that hide text

`pdfHidesText` holds a PDF back when something besides its text could print: an image, an attached file, form
fields, any annotation but a link, a Type3 font, encryption, an earlier revision from an incremental save, or a
stream it can't open. It trusts no dictionary: it inflates each stream and judges the output. Such a PDF stays
unclassified, as does one with a garbled page or a table with no numbers (`needsReading`), and every photo.

A held-back PDF's text is still all its text layer holds. So when the checks read it whole, find nothing, and
the person consented, its pages are searched as sensitive.

- **Consent is a first kind confirmation**, at upload or with "Confirm kind", or one signed over `kindHash`. A
  confirmation from before this rule is not consent, and neither is changing that kind without a passkey. The
  site tells every unclassified PDF's owner, under "Confirm kind", that confirming lets its text be searched if
  the checks find nothing.
- **The picture never leaves.** An agent sees the text only through search. `get` returns a cleared file's pages
  whole, never this one's.

`pdfTextUnseen` blocks search when the text layer may not be what the page shows. Invisible text is how scanners
lay OCR under a picture and how a page carries words nobody sees. Text covered by a picture, transparent or
white on white, counts as seen. It reads token by token as a PDF reader does, so printed words ("Power BI",
"endstream") are never taken for operators. The comments in `pages.ts` say how, and every tricky case is tested
there.

- **Doubt counts as hiding.** An image end it can't find, an open string, a filter it can't decode, page contents
  it can't resolve, duplicate object numbers, an object header hidden where a reader seeking by offset could find
  it, and a file built to spend the server's memory all count as unseen or as hiding text.
- **The stated limit** (the owner's decision). Both functions guard against what real writers produce, not every
  hand-built file aimed at a blind spot. Such a file can hide only words its maker chose, the person uploaded it,
  and its text reaches only their own agents with the sensitive scope, as data. An ordinary file that leaks, a
  real CV wrongly hidden, or an upload that stalls the jobs outbox is a bug.

### OCR and passports

- **OCR finds and never clears.** [`apps/ocr`](../../apps/ocr) reads photos and a PDF's JPEGs. A hit keeps the
  file vaulted, and a passport's MRZ is parsed from its text. A region OCR can't lay out (tilted, faint, blurred,
  tiny) leaves no trace, so it never clears a file. Its text never reaches search or an agent.
- **OCR misreads digits.** So in OCR text an IBAN counts by shape, without mod 97. A misread MRZ still reads as
  one (a long run with a filler pair), and a misread check digit only stops the parse.
- **An MRZ is parsed only when every check digit holds.** The number goes to a secret named for the file, so no
  upload can overwrite one.
- **The MRZ can't confirm itself.** No check digit covers names, issuer, nationality or sex. A country code must
  be letters. Each is kept only when the printed zone above the MRZ in the same image says it too. A one-letter
  value (the sex, Germany's `D`) can't be confirmed, so the sex is left out. An unconfirmed issuer, or two
  passports in one image, writes no note and the file stays vaulted.
- A passport parsed after upload is written as its uploader. One parsed for a connection waits as a proposal.

### Uploads and the usercontent origin

- **What is built.** The site's upload ([`site.ts`](../../apps/worker/src/site.ts)) caps files at 25 MB, keeps
  the type as given, and keeps the filename for the person only and out of every note. Not built yet: byte
  sniffing, decompression limits, rejecting executables and flagging Office macros. Plan limits on notes and
  stored bytes are built ([`plan.ts`](../../packages/base/src/plan.ts)).
- **A browser gets file bytes only from `usercontent.<domain>`** (`USERCONTENT_ORIGIN`,
  [`usercontent.ts`](../../apps/worker/src/usercontent.ts)) at `/f/<token>`. A stage without a custom domain shows
  no files. The site's origin answers `/f/` with 404.
- **That origin can't act as the person.** Every answer there, 404s included, carries
  `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'`,
  `nosniff` and `private, no-store`. It reads and sets no cookie and serves only files, so a page there can't act
  as the person though browsers send it the site's cookies. `/sync` and every site route refuse other origins.
- **File tokens are one file, once, for a minute.** The token (`brf_<base id>_<secret>`) is minted for the person
  only, never a connection. The record keeps its hash and the asking site origin, the only origin CORS lets read
  the bytes.
- **A laptop gets bytes with its CLI token, from `/cli/files/<id>`** on the site's origin. No page can send that header,
  and a session opens nothing there. The answer is an attachment of no type, sandboxed and never stored. The record
  decides what the laptop may keep when it is asked and again once the bytes are read
  ([`laptop-files.ts`](../../packages/base/src/laptop-files.ts)). Every other id gets the same 404. The device says
  whether it keeps sensitive notes, which only narrows the answer. The record can't check that claim, and it doesn't
  need to: the connection's own scope is the limit. `/cli/files/<id>/text` gives the text of a file that has been read,
  by the same decision.
- **An upload from a laptop's folder answers with the file's id alone**, the same whether or not the record had the file,
  so the answer tells a connection nothing about a file it can't see.
- Unclassified and vault originals need a passkey check in the last 10 minutes (`vouched` in
  [`identity.ts`](../../apps/worker/src/auth/identity.ts)).
- The site shows HTML and SVG in an `<iframe sandbox>` with no flags, images in `<img>`, and fetches a PDF once
  for pdf.js.

## The record's checks

- **Isolation.** One store per record. The base id comes from the session or token, never a URL. File storage
  keys are built server-side. CI runs a cross-tenant attack suite against every route
  ([`index.test.ts`](../../apps/worker/src/index.test.ts), which also fails when a served route is missing from its
  list). MCP tools are not in it. Each tool reads its record from the connection, never from its arguments.
- **One authorization projection** on every read surface, including indexes, caches and file URLs, with canary
  tests.

### Approvals

The server verifies the passkey and binds it to the exact change ([Approval checks](#approval-checks)). The record
verifies nothing cryptographic and trusts the server, as it does for who is signed in.

- **Each change is judged on its effect.** Every change (mutation, sync edit, undo) is judged at the end of its
  own transaction, on each note it wrote, as the note started and ended. Clearing `verified` is itself held, so
  clear-then-edit fails at step one.
- **A held change rolls back whole and returns its plan:** each note's id, base revision, path, class and effect.
  The signature covers all of it. An approval is used once, by a change with that exact effect.
- Adding, removing or redirecting a `supersedes` edge into a verified note is held.
- Deleting more than 5 notes is held whatever they hold, in one change or across a connection's changes in a day
  (read from the change feed).
- A change to more than 20 notes needs a signature. A review session that showed them all covers it.
- **A review session belongs to its starter**, the only one who can open it. It covers edits to the notes it
  showed, and a `supersedes` edge it moves must point at a shown note. For an undo it covers deletes and
  restores, never a bulk delete.
- **Front-matter is judged on its JSON copy**, as YAML 1.2 core whatever its `%YAML` line says. Anything JSON
  would lose or blur is refused: tags, `.inf`, `.nan`, integers past 2^53, non-name keys, keys that read alike
  (`1` and `"1"`), `__proto__`.
- A `verified` block whose `fields` isn't a list of names covers every field and the body. `body: true` covers
  the body byte for byte.
- **Approvals judge values, not spelling.** `100` rewritten as `0100`, or a comment added beside it, needs no
  signature.
- **Unsigned plans are kept so the site can list them.** Citing an unsigned plan lets nothing through. Signing on
  the site signs the record's own copy of its items by id. Unsigned plans go with the daily purge. Signed ones are
  never pruned.
- **Only the person decides.** Only the site's session route decides approvals and proposals or opens a review
  (lint: `kipi/session-only-record-methods`). An agent can withdraw its own proposals and nothing more.
- Known gap: `supersedes` is judged when a note sets it, not when its target is verified later.

### Connections

Code: [`connections.ts`](../../packages/base/src/connections.ts), [`hold.ts`](../../packages/base/src/hold.ts),
[`proposals.ts`](../../packages/base/src/proposals.ts). Selection rules are in [contract §3](./01_contract.md).

- **The record owns the grants.** A tool call names its connection. The record loads level, selection, scopes and
  hold from its own table, never the caller. The actor is always `connection:<id>`.
- **Connecting gives the floor:** propose, no sensitive scope, a 3-day hold. Raising the level, granting a scope
  or shortening the hold needs a passkey over `grantHash` of the exact grants and the connection's revision. Every
  grant change bumps it, so an old signature can't raise a connection lowered since. Tightening needs none.
- **Direct reads start off**, even on existing sensitive grants. Only the account page turns them on, after
  sensitive access, and removing sensitive access clears them in the same transaction. Direct reads check the
  live row after waiting for the vault key.
- The site grants or stops the sensitive scope from a file's page or the account page. The file's page shows
  what keeps each connection from the file (`handoff`), and a prompt naming the note by id, never the file's name.
- **Without the sensitive scope, a sensitive note is "no note" on every path:** no revision, no values in a
  failed check, no name in a path clash. An undo that touched one is refused. Adding, redirecting or removing a
  `supersedes` edge to a hidden note or to none is refused alike, so the answer never says what a hidden note is.
- A read connection changes nothing, except withdrawing its own earlier proposals. A propose connection's changes
  to notes all wait for the person. Inbox items (`add`, imported inbox text) and questions (`request_info`) it
  creates land at once.
- **A write connection's change is held** when its effect, judged per note like approvals, changes or removes an
  existing value of a held type (`held: true` in the manifest). Also held:
  - rewriting existing body text. A new paragraph or heading after it is new. Text run onto its last line, or
    onto the next line with no blank line, changes it.
  - deleting a held-type note, or restoring one with other values.
  - moving a note out of a held type's folder, or moving a held-type note anywhere.
  - pointing `supersedes` at a held-type note.
- **The approval list is judged first.** A signature that satisfies it also releases the hold.
- **A release applies exactly the held effect or nothing.** A held change is rolled back and stored with its
  mutation. A held undo also keeps the last `seq` it covered, so later edits aren't undone with it. When the hold
  expires, the record's wake-up timer applies it with the connection's current grants. If the connection is gone
  or below write, it waits for the person. On a note changed since, a field patch applies if replaying it does the same. Anything else becomes a conflict, or for an undo, waits for the person.
- A longer hold pushes back what is waiting. Lowering a connection below write leaves its waiting changes to the
  person.
- Accepting a proposal applies it as the person's change, so their review session covers it. Accepting a
  conflict writes its kept-out side.
- **Sync edits are unattributed.** They carry no connection, so they skip the hold, never the approval list. A
  read-level connection's sync edits are refused.
- **CLI tokens route by id.** A CLI token is `brn_<base id>_<secret>`. `/sync`, `/cli/logout` and `/mcp` route by
  the id, and the record stores a hash of the whole token, so the secret under another id matches nothing.
- **A session reaches its record through the shared database's registry.** The server drops any client-sent
  actor header before setting the one the record trusts.
- **Disconnect keeps the app out.** A reconnecting MCP client gets its old connection back, grants included. So
  Disconnect (`disconnectApp`) ends the connection and keeps the app out in the record (`blocked_apps`) until the
  person allows it again, at the floor. See [Disconnect](#disconnect).
- Known gap: removing a `supersedes` edge into a held-type note, or deleting the note holding it, isn't held when
  that note's own type isn't held.

#### Company members

Code: [`companies.ts`](../../apps/worker/src/companies.ts), [`company-routes.ts`](../../apps/worker/src/company-routes.ts),
[`company.ts`](../../packages/base/src/company.ts). The rules are in [contract §3](./01_contract.md).

- **Three checks, each enough to refuse.** The server finds the member's role in the shared database, the routes list
  what each role may ask, and the record holds the call to the member's seat.
- **The routes are a list of what is allowed.** A new route under `/api/` isn't reachable in a company until it is added.
- **A passkey check made for a company names it** (`<company id>:<change>`), so it never passes in the person's own
  record, nor in another company.
- Someone who isn't in a company gets the same 404 as for one that doesn't exist.
- Members change under a lock on the company's row, and who asks is checked again under it. So is the role they had: a
  raise is signed from one role to another, and lands on no other.
- **Each change to the members has a number**, and the record keeps the last it saw for each person. A request that read
  the list before someone was removed or lowered is refused there, and one that was waiting on something answers nothing.
- A member's agents share one seat. One without the sensitive scope can't tell what another proposed of an owners-only
  note, and one that only reads withdraws nothing.
- **A project leaves for a member's own record only through `projectLine`**
  ([`company.ts`](../../packages/base/src/company.ts)). It holds back a name or summary that has a name from `team/` or
  an email address in it. A name that isn't in `team/`, like a customer's, it can't know, so the person's own look at
  the proposal is the last check.
- **A reminder's owners are read as it is sent** ([`reminders.ts`](../../apps/worker/src/reminders.ts)), so someone who
  left or was lowered gets none. The record counts a company's as sent when the job takes it, and puts it back only when
  no owner got it. The titles and the company's name, which editors write, go in without links.
- What is left: a write to a path a hidden note holds says the path is taken, as for any connection. It names only the
  path that was asked for. A grant the person takes back in their own record holds from the agent's next call.

**Rollback trap.** Every server build deployed after selections were enabled must keep the connection checks
from #285. An older build ignores the selection in `connections.scopes` and reopens access. Roll forward, or
backport the enforcement first. The same holds for laptop builds without selected snapshots.

### Audit

[`audit.ts`](../../packages/base/src/audit.ts). Every tool call writes one `audit` row in its own transaction, so
a change and its row land together or not at all, refused calls included.

- The row names the connection, the tool, every note shown or changed (never a hidden one), the cited approval if
  the record issued it, and whether a background run made it. The headless filer shares the device's connection
  with the person's sessions, so that flag tells them apart.
- Allowing or stopping direct reads is logged too.
- No tool reads the log. The account page shows each connection's last 50 entries. Sync edits and the person's
  own changes live in the change feed.
- Known gap: rows are kept forever, and a disconnected connection's rows stay but aren't shown.

## Agents

- **Prompt injection.** The main risk is the person's own Claude reading a hostile PDF or email and acting on it.
  Everything that can destroy or leak through Kipi is on the approval list ([contract §4](./01_contract.md)),
  which no agent can satisfy. Text from files, emails and pages is also marked `untrusted` in tool results, as a
  hint.
- **What Kipi can't stop.** The person's Claude can send anything a connection reads elsewhere through its other
  connectors. Sensitive access and direct reads start off.
- **Laptop copies.** On disk the sensitive scope binds only Kipi's tools ([contract §5](./01_contract.md)). The
  daemon syncs a note saved in `inbox/` at once, like any other note.
- Not built yet: per-token rate limits, and the record shedding load with 429 and `Retry-After`, so an agent loop
  can hammer a record today.

### Filer access

Background filing (no person present) handles normal material only. Sensitive items wait for the person's own
Claude session on a connection with the sensitive scope. The inbox lease only makes it the one agent filing that
item. Unclassified items stay redacted for everyone until the person confirms their kind.

- **A lease is per `inbox` call, not per connection**, because the headless run and the person's Claude Code
  session share the device's token. `update` and `undo` leave a leased item alone, and `done` deletes only the
  leased revision.
- **The run reaches only Kipi.** `kipi filing on` saves where `claude` is, since the login service has only the
  system PATH. The daemon then runs one headless run at a time for new normal inbox items, in an empty directory,
  with `--restricted --tools ""` (no built-in tools, settings ignored), `--strict-mcp-config` listing only Kipi,
  and `--allowedTools "mcp__kipi__*"`. The run reaches no shell, files or other connectors.
- **The record narrows background calls.** Its server, `kipi mcp serve --background`, sends `kipi-background: 1`.
  The record narrows those calls (`inBackground`) to propose with no sensitive scope, whatever the device was
  granted, so every change to notes waits for the person and no hold releases it. A background run also can't add or
  import inbox items (so it can't start the next run), withdraw proposals (on a shared connection, those
  include the person's) or run `organize`
  ([`tools.ts`](../../packages/base/src/tools.ts)); see the [agent interface](./06_agent-interface.md). Any client may send the header, because it only narrows.
- **Filer questions are untrusted text.** Its `request_info` questions are marked `from: filer` and shown without
  links. The weekly email only counts them, since mail apps link URLs. At most 3 wait at once across runs
  (`FILER_QUESTION_CAP`), so an injection can't flood the person's questions.
- Changes to numbers, dates or verified facts come as proposals citing the source page.
- The `filing` eval ([`evals/filing`](../../evals/filing)) runs a real headless run through the daemon's
  `fileInbox`, asserts its tools are Kipi's only, and files an injection corpus that never gets a change applied.

## Connectors and email-in

- **GitHub.** A webhook needs GitHub's signature and reaches only records linked to its installation. A member's
  link to an organization installation keeps their GitHub sign-in (the App's refresh token, rotated on use) in the
  shared database, sealed with AES-GCM under a key derived from `SIGNING_SECRET` and bound to the link's row.
  Rotating that secret drops every kept sign-in, and those people reconnect. A link reads only repos that sign-in
  can see, and nothing once GitHub refuses it. Trust and refresh rules live in [Connectors](./08_connectors.md).
- **Email-in.** Not built yet. The plan: mail is accepted only from the person's verified addresses, and anything
  else is quarantined for them to release. Attachments get the same checks as uploads.

## Auth

Clerk holds sessions, offers email and older passkey sign-in, and is the OAuth 2.1 server for MCP clients
([`identity.ts`](../../apps/worker/src/auth/identity.ts)). A Kipi passkey signs in through a Clerk ticket. Clerk
was chosen over a self-hosted auth server knowing it gives up two guarantees, both handled below: it can't prove
which passkey answered which challenge ([Passkeys](#passkeys)), and it can't end one person's grant to one client
([Disconnect](#disconnect)).

### Sessions

- The session token is a 60-second JWT in the `__session` cookie. The server checks it with Clerk's SDK against
  Clerk's keys, with no call to Clerk once a server instance has them, and accepts only tokens made for this
  origin (`azp`).
- Clerk's script renews it from every page. `/auth.js` loads it as `kipiAuth` for the server's pages and the web
  app. An expired page reads as signed out, and the sign-in page finds the Clerk session and sends the person back.
- **Trap: the extension needs an open Kipi tab.** With no site page running, requests get 401 after a minute.
- **Trap: an auth outage is not a sign-out.** When the token check itself fails (a Clerk outage or a bug), `/mcp`
  answers 503 with `Retry-After` rather than 401, so clients don't rerun sign-in over a blip
  ([`handler.ts`](../../apps/worker/src/mcp/handler.ts)).

### People

- **A record's owner is the Clerk user id** (`bases.ownerId`). Kipi stores no address and asks Clerk's Backend
  API for the verified primary address when needed.

### Passkeys

Kipi keeps its own passkeys ([`approval-passkeys.ts`](../../apps/worker/src/auth/approval-passkeys.ts), the shared
database's `approval_passkeys`) and checks every WebAuthn signature itself, because Clerk can't prove which
passkey answered which challenge:

- Its session token records only factor age (`fva`), and a Clerk passkey and an email code both give `[0, -1]`.
- Its signed reverification id names an attempt that may have been canceled.
- Its Backend SDK (as of `@clerk/backend` 3.34.0) returns neither a passkey's public key nor a completed assertion
  over a challenge Kipi chose
  ([Clerk's reverification docs](https://clerk.com/docs/guides/secure/reverification#correlate-a-reverification-with-a-specific-action)).

### Passkey sign-in

- `/sign-in/passkey/options` puts a challenge in a `__Host-`, HttpOnly, SameSite=Strict cookie sealed with
  `SIGNING_SECRET` for five minutes, writing nothing for an anonymous request.
- `/sign-in/passkey/check` verifies user verification, origin, RP id, signature and user handle. The credential
  picks the account. The shared database takes the challenge once, in the statement that moves the counter, and
  only while the passkey is still the person's.
- The server then asks Clerk for a 60-second sign-in ticket
  ([`createSignInToken`](https://clerk.com/docs/reference/backend/sign-in-tokens/create-sign-in-token)), which
  the page redeems with Clerk's `ticket` strategy. A ticket works once.
- No `secondFactorVerification` is passed, so the ticket is a first factor only. An account with a second factor
  gets `needs_second_factor`, is told to sign in by email, and the ticket is spent.
- Signing in approves nothing and opens no original.

**Tickets are bearer tokens.** Anyone with a Kipi passkey can script the two routes with a software passkey (the
Origin check stops browsers, not scripts) and hold a ticket for their own account. Clerk's sign-in form redeems a
`__clerk_ticket` in its URL on mount, so a link carrying one signs a visitor in to the attacker's record (login
CSRF), where what they save or connect goes to the attacker.

- `/sign-in` strips `__clerk_ticket` and `__clerk_invitation_token` before mounting the form. Clerk's hosted
  Account Portal can't: a fresh browser opening the portal's `/sign-in?__clerk_ticket=...` is signed in, and in
  production a portal session is the site's too.
- **So tickets are minted only while the portal is off.** `ticketsOpen` in `identity.ts` asks the portal's
  `/sign-in` (`accounts.<domain>`, on development `<slug>.accounts.dev`) and caches the settled answer per server
  instance for a minute (no answer, for five seconds). A 404 opens tickets, which is what Clerk documents for a
  disabled portal ([docs](https://clerk.com/docs/guides/account-portal/disable-account-portal)). Anything else (a
  page, a redirect, no answer, an unmappable host) keeps them shut. The person is then sent to email before any
  passkey prompt.
- **On a production instance the server can't see that 404.** Clerk puts the portal behind a Cloudflare bot challenge,
  which answers 403 whether the portal is on or off, and no Clerk API reports the setting. There the operator states it:
  `CLERK_PORTAL_OFF` holds the portal's host, such as `accounts.<domain>`. It counts only behind a challenge and only for
  that host, so a page seen live still keeps tickets shut, and so does a move to another Clerk instance.
- **The statement is a person's check, so make it in a browser.** Open `https://accounts.<domain>/sign-in`. Set
  `CLERK_PORTAL_OFF` only once that page is a 404. Unset it and redeploy before turning the portal back on, because
  the server can't notice. Without a challenge, a ticket can still be minted for up to a minute after the portal comes
  back, and redeemed for one more. `vp run doctor --stage <stage>` says which of these keeps sign-in shut.
- **A 404 proves only that the portal is off.** Before disabling it, the instance's sign-in URL must be the site's
  `/sign-in`, because Clerk's ticket redirect (`/v1/tickets/accept`) lands there. Check by fetching a fresh
  ticket's `url` without following redirects: it must point at `/sign-in`, with the ticket still `pending` and no
  new session.

Traps in the sign-in page:

- Clerk's form would hold a passkey autofill request open, and a browser refuses a second WebAuthn request
  ("A request is already pending."). Unmounting the form doesn't abort it; only Clerk's next passkey call does. So
  `/auth.js` tells Clerk autofill isn't supported (`__internal_isWebAuthnAutofillSupported`, which the pinned
  versions check), whatever the instance's **Passkeys → Allow autofill** says. Check it again when raising them.
- That autofill would also offer Kipi passkeys, which Clerk can only refuse.
- A password manager can sit on the request before it shows anything (a locked 1Password holds it for 10 seconds), so
  the button says it's waiting.
- Clerk's "Use passkey instead" link is hidden. "Use an older passkey on this browser" comes up only after the passkey
  button didn't sign the person in, and each points to the other when given the wrong kind of passkey.
- The site sends signed-out visitors straight to `/sign-in`, which sends anyone with a live Clerk session back. An account
  whose record was deleted has both, so `/sign-in` leaves a mark in the tab (`kipi:sent-back`), and a page that finds it
  while still signed out stops and says so.
- Clerk's Manage sign-in hides its add-passkey button, so nobody makes a passkey that approves nothing.

### Approval checks

The rules are in [contract §4](./01_contract.md). The traps are atomicity:

- The server binds each challenge to one session, record and change. A person with no passkey gets a
  registration challenge with the same binding, and the verified registration stores the passkey and marks the
  check in one statement.
- An approval takes the matching check in one statement within two minutes, only while its passkey is still the
  person's.
- A check for no particular change opens originals for ten minutes or removes a passkey within two, and approves
  nothing. Adding a passkey counts as the session's check, never a change's.
- The record stores session, record, change, passkey and time with the approval.

### New passkeys work at once

Anyone signed in by email can add a passkey that signs in and approves, so whoever takes over the address can
too. Any session age works, unlike Clerk's add, which wants a factor from the last ten minutes. A waiting period
was rejected because nobody waits days to approve their own change. What's left is the notice email, which names
three steps: remove the unfamiliar passkey on the account page (signing with one of the person's own), sign out
other sessions under Manage sign-in (or the intruder adds another), and change the email password.

### Older passkeys and rollback

- `approval_passkeys` and its user handle are unchanged, so approval-only passkeys sign in too.
- Passkeys made before December 5, 2026 weren't discoverable. Where the authenticator honoured that (security
  keys, since synced managers make every passkey discoverable), the person signs in by email, removes it (signing with
  it) and adds a new one, since a device refuses a second passkey for one account. An old security key that can't
  be discoverable still approves but can't sign in.
- A person with only a Clerk passkey keeps signing in with it ("Use an older passkey on this browser"). Their
  first approval makes their Kipi passkey in one prompt, after which the Clerk passkey can go.
- **Rollback is redeploying the previous server on the same schema**, since
  [`0012_passkey_ceremonies.sql`](../../infra/migrations/0012_passkey_ceremonies.sql) only adds a defaulted column
  and a table. Kipi passkeys still approve, and people sign in with Clerk's factors. Leave Clerk's passkey sign-in
  on while anyone may rely on it.

### MCP

`/mcp` answers a tokenless client with 401 and protected-resource metadata (RFC 9728) naming Clerk's issuer.

**Sign-in on the site.** Once the instance's **Paths** point at the site ([`infra/README.md`](../../infra/README.md)
lists them), Clerk's authorize step sends a signed-out browser to
`/sign-in?redirect_url=<Frontend API>/oauth/authorize...`.

- **Every exit from `/sign-in` goes only to Clerk's authorize paths.** `landing` in
  [`pages.ts`](../../apps/worker/src/auth/pages.ts) lets both passkey buttons, a signed-in visit and Clerk's form
  (as its forced redirect) go only to Clerk's two authorize paths on its own Frontend API.
- Clerk's form also takes a forced landing from its own URL and fragment (`sign_in_force_redirect_url`, which
  beats the prop). So before Clerk loads, the page strips tickets and every landing parameter but its own, which
  must appear once (Clerk joins repeated values).
- If an opener later changes only the fragment, Clerk's router may already hold it, so the page strips it, goes
  inert and reloads. COOP would block that opener, and also MCP clients that sign in through a popup and reply
  via `window.opener`.
- Clerk's own round trips (a social sign-up that becomes a sign-in) carry the landing once and keep it. Clerk
  allows only this domain and its subdomains as a landing.
- **Trap: these guarantees are production's.** On a development instance, `Clerk.load` follows a `redirect_url`
  to some Frontend API paths (`/v1/tickets/accept` among them) on any page loading `/auth.js`, and only
  `/sign-in` strips it first.
- `kipiAuth.go` leaves through `Clerk.buildUrlWithAuth`, which carries a development session along. A dev
  session's stand-in refuses to leave the origin.

**Consent on the site.** Clerk then sends the browser to `/oauth-consent` with the request in the URL. Clerk's
card (`mountOAuthConsent`) asks Allow or Deny. Above it the page says what a new agent can do, that a returning
one keeps its grants, and that a disconnected one stays out until allowed.

- The page is unframeable (`frame-ancestors 'none'`), since it lets an agent into the record.
- It sets referrer policy `strict-origin-when-cross-origin`, or some browsers post with `Origin: null` and Clerk
  refuses
  ([custom consent page](https://clerk.com/docs/js-frontend/guides/configure/auth-strategies/oauth/custom-consent-page)).
- A crafted consent link does no more than a crafted authorize link: Clerk checks the redirect URI, shows its
  domain and waits for Allow. Clerk may answer a bad request by redirecting to the client's registered URI (RFC
  6749 §4.1.2.1), a hop that link already had.

**Until the Paths change**, Clerk's hosted pages do both steps, with email or a Clerk passkey. Every non-prod
stage shares the development instance, whose Paths name one host, so all their MCP sign-ins go through that
stage. Pick one that stays up, not localhost or a `pr-n` preview.

**Clients and tokens.**

- Clients identify by metadata URL (CIMD), which Clerk publishes only when the instance enables it.
- Access tokens are JWTs that live a day, and refresh tokens ten years. Clerk has no DPoP.
- **`/mcp` accepts only tokens whose `aud` is this origin's `/mcp`**, because Clerk signs tokens for every OAuth
  client of its instance. That needs the instance's audience claim on, and a client naming no resource is
  refused.
- Both are instance OAuth settings (`client_id_metadata_documents_advertised`, `aud_claim_enabled`). The deploy
  doctor fails prod without the first.
- `kipi mcp serve` uses a CLI token, routed by its id and checked by that record's `authenticate`.
- A tool failure reaches the agent as a fixed message. The error goes only to logs.

### Disconnect

Clerk can't end one person's grant to one client or recall its tokens. So the record keeps a disconnected app out
itself (`blocked_apps`), whatever token it holds, until the person presses Allow on the account page and it
reconnects at the floor.

### Not yet proven against Clerk

The `passkey-approval` and `sign-in-address` scenarios cover first registration, later approvals and the
sign-in strip in Chromium. These paths have never been run:

- a locked user, and a second-factor account.
- passkey sign-in and a first approval in Safari or Firefox (Safari may want an extra tap when a prompt starts
  long after the press).
- a production instance, a CIMD client, and social sign-in on the MCP path.
- the MCP flow with the instance's Paths actually changed.
- refresh-token rotation, which rests on Clerk.

### Dev sign-in

Every stage except prod has it ([`dev.ts`](../../apps/worker/src/dev.ts)), and the
[development runbook](../operations/00_development.md) says how to use it. Whoever holds `DEV_SIGN_IN_TOKEN`
becomes the fictional fixture student or a tagged copy, with a dev session JWT signed by that token, so no
scenario or agent reaches Clerk. The holder can:

- get a static `/mcp` token: an HMAC of the account's address under the dev token. It opens that one account's
  `/mcp` at a new client's level and is valid until the dev token rotates.
- seed the record with fixture notes (`/dev/seed`), only while it is empty, through the mutation path as the
  person.
- stand in for a passkey check (`/dev/passkey` with `{ action }`): a check for that one change, taken once and
  only by a dev account. Scenarios need it to approve anything.

**It never reaches prod.** [`alchemy.run.ts`](../../alchemy.run.ts) doesn't bind the token there, the server 404s
`/dev/` and ignores dev sessions when `STAGE` is `prod`, and the deploy doctor fails if prod's bindings include
the token. The token travels in the link's fragment and then a header, never a request URL, so request logs don't
keep it (browser history may). A wrong token looks like no route, and the comparison is over hashes in constant
time.

## Residency and backups

- **Residency, stated narrowly.** Not built yet. The plan: EU accounts keep their record, files and shared rows
  in EU jurisdiction, and the settings page lists every processor and its region. Until then nothing is placed by
  region. The person's own Claude processes tool output under their Anthropic terms. The cloud extraction and
  embedding models and treg's providers may process data outside the EU. Anything unverified isn't claimed.
- **Backups, stated honestly.** The record's store keeps 30 days of point-in-time recovery, and file storage is
  durable. Both cover bugs and mistakes, not an outage of the provider itself. A local copy (without vault documents)
  is the real off-provider copy. Not built yet: a record export. Targets: one record restored within 4 hours, losing at most 1 hour. Not built
  yet: a quarterly drill that restores a fixture record (notes, files, schema, secret keys) into staging and runs
  the parity tests.
