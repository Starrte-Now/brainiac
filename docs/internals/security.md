# Security and privacy

[The contract](contract.md) states the rules: levels, the hold window, the approval list, privacy classes, retention. This page says how they are enforced and which traps the code guards.

## Secrets

Passport numbers, portal logins and test registration numbers live in a vault. Notes hold `secret:name` references only. Whoever receives a value has it, so Kipi controls _where_ a value can go. A person's own Claude can reach everything they keep, secrets included (the owner's decision, December 2026): people store what they mean their agent to use, and nobody keeps a card number here.

A value goes to one of three places:

- **`fill_form`**: into a form field on the secret's saved domain, when you press Fill in the extension. The agent never receives the value, and lookalike domains are refused.
- **Show**: your screen, after a passkey check. The whole value, identity numbers included.
- **`get {secrets}`**: the agent's model, as tool output. Needs sensitive access plus a separately approved direct-read grant, never a background run. Identity numbers (one an IdDocument's `number` names) are masked to the last 3 characters, a `never` secret is withheld, and each read is logged (`secret:<name>`).

Rules:

- **No secret injection into commands.** A command that receives a secret can store or print it (`gh auth login --with-token` lets `gh auth token` print it back), and on a laptop an agent's shell is your shell. So there is no `kipi with`. You copy the value yourself after a passkey "show".
- **Fill policies.** `ask` (default) needs approval per fill. `allow` skips that prompt. Both permit separately authorized direct reads. `never` blocks fills and reads.
- **Secrets from proposals.** A secret written with a proposal remembers it (`secrets.proposalId`). Rejecting or withdrawing the proposal deletes the secret in the same transaction, unless a note (even trashed) or another open proposal names it, or the person saved it since. Secrets the person saved belong to no proposal.

### The fill path

Code: `packages/base/src/secrets.ts`, domain rules in `packages/core/src/domains.ts`.

- `fill_form` (write level) stores a fill for 15 minutes: field names, the agent's own values and secret names, never a value. It is refused up front when a secret couldn't go to that page (`never`, no saved domain, another host). The refusal may name a secret's saved domain, or for an unknown name the secrets that could fill that page, never a value.
- A host is the URL parser's, https only, and a URL with credentials before the host is refused. A host matches only when it is the saved domain or a subdomain. `placement` flags a refused host that imitates the domain (an IDN label, the name inside another, a letter or confusable pair off) as "likely phishing".
- Values leave only through the person's session: `POST /api/fills/<id>` with the page's URL, sent by the extension's Fill press. The fill and its secrets are judged again then. An `ask` secret needs a passkey over `fillHash`, which covers the fill, the host, and each secret's domain and a digest of its sealed bytes, so a value replaced while the prompt is open isn't released. A fill is used once, and its release is an audit row (`fill`, secret names) under the asking connection.
- Only the person saves secrets (`/api/secrets`), on the site's Secrets page, which never shows a value. Making a secret `allow` on a new domain needs a passkey over `secretHash`. It names the value (an HMAC under the data key, never a plain digest; for a kept value, a digest of its sealed bytes) and the record's count of secret saves, kept in `meta` and never reset, so re-saving a forgotten secret can't replay a signature from a passkey that keeps no counter.
- The extension (`apps/extension`) reads the tab's URL from Chrome, never from an agent or the page, writes released values straight into that tab's fields, and never logs or stores them. It holds the session through Chrome's grant for the one site origin the person set. Its origin (`EXTENSION_ORIGIN`, fixed by the manifest key) may POST only to `/api/fills/<id>` and its `/dismiss`.
- An `ask` secret answers 409 and opens the site's `/fill` page, because an extension can't ask for a passkey for the site's rpId. The page shows the fill as the record lists it, signs the challenge the record lists with the fill, never one from the URL, and posts it to itself. A script the extension put in that tab hands it back to press Fill again. The Worker holds that check for that fill, once.

Traps:

- A page that moves after the click gets nothing, same site included. The page script checks it is still at the click's URL, in the document it writes to. A passkey fill checks the tab again after signing.
- A label shared by two forms fills only the form with the most named fields, and nothing on a tie.
- Nothing is ever submitted.

### Storage

- One cloud vault for every mode. Secrets are never written to a laptop.
- Each secret and every uploaded file is sealed (AES-256-GCM, bound to its name or hash) with the record's data key. The record keeps that key in `meta`, wrapped by the stage's `VAULT_KEY` in Cloudflare's Secrets Store. Every unseal is audited.
- Replacing `VAULT_KEY` makes every vault unreadable, so prod's is protected like any prod resource. Rotation keeps the old key bound beside the new one until every record has rewrapped ([runbook](../../infra/README.md#rotating-the-vault-key)). A record wrapped by a key the Worker no longer holds refuses to open and never makes a new data key.

## Files

`packages/base/src/vault.ts` holds the rules for who sees a file, and `packages/base/src/pages.ts` for what a PDF hides. `viewFile` is the one projection of a file for every read surface. `fileReaches` decides what a connection may reach of a file: a restricted connection reaches only selected files, and it judges the file itself, never the note that names it, so a normal note naming an upload reveals nothing about it.

**Sharing a photo or scan** (`shareFile`) is the one way a file's content reaches an agent. A scan here is a PDF still unclassified or vaulted; a cleared PDF's text already reaches agents. The `photos` tool returns images (a scan's JPEGs, `photoImages`).

- Sharing needs a passkey over `shareHash`, vault document or not, since the checks can't vouch for a photo. The hash names the file's `shares` count, so a signature works once.
- Only a connection with the sensitive scope gets it, never a background run. `photoFor` decides again after reading R2, so a share stopped or a grant narrowed mid-load still holds.
- Sharing never changes the class or exposes OCR text.

**Clearing checks** (`packages/core/src/checks.ts`):

- They err toward finding, since a false hit only keeps a file vaulted. They only tighten: what one extraction found stays found.
- They read only plain text, markdown or CSV whose bytes hide nothing (no markup, character references or long encoded runs). Anything else is `unreadable` and can't clear.
- A PDF's text layer and metadata come from a `file` job (`installFile`), and the checks read all of it.
- When an extraction changes (`PIPELINE`), every file it read leaves search in the transaction that queues its new reading, so nothing the old one let through is found in between.
- A connection's kind is a suggestion. Loosening a confirmed kind needs a passkey over `kindHash`, which names the file's `rev`.
- A file's id is an HMAC under the data key, so an agent can't test guesses at a vault file's contents offline. Uploading the exact bytes still shows whether the record has them.

### PDFs that hide text

Code: `pdfHidesText`, `pdfTextUnseen`, `needsReading` in `packages/base/src/pages.ts`. Every tricky case is tested there.

`pdfHidesText` holds a PDF back when something besides its text could print: an image (XObject or inline), an attached file, form fields, any annotation but a link, a Type3 font, encryption, an earlier revision from an incremental save, or a stream it can't open. It trusts no dictionary: it inflates each stream, within a size limit, and judges the output. Such a PDF stays unclassified, as does one with a garbled page or a table with no numbers (`needsReading`), and every photo.

A held-back PDF's text is still all its text layer holds. So when the checks read it whole, find nothing, and the person consented, its pages are searched as sensitive (`textRead`, `textClass`).

- Consent (`textConsent`) is a first kind confirmation, at upload or with "Confirm kind", or one signed over `kindHash`. A confirmation from before this rule is not consent, nor is changing that kind without a passkey. The site tells every unclassified PDF's owner, under "Confirm kind", that confirming lets its text be searched if the checks find nothing.
- The picture is never searched and never leaves. An agent sees the text only through search. `get` returns a cleared file's pages whole (`fileText`), never this one's.

`pdfTextUnseen` blocks search when the text layer may not be what the page shows. Invisible text (any `Tr` operand that isn't a painted mode, however written) is how scanners lay OCR under a picture and how a page carries words nobody sees. Text covered by a picture, transparent or white on white counts as seen. It reads as a PDF reader does:

- One pass, token by token. Strings and comments are set aside first, so printed words ("Power BI", "/Contents", "endstream") are never operators. A number against an operator (`3Tr`) is split.
- Inline image data is cut out so text around a photo is read. An image's end comes from its own end mark under its filter; an unreadable filter leaves the end unknown.
- Streams are framed by their single `/Length`. Only streams it can name as drawing nothing (font programs, metadata, object or cross-reference streams, colour profiles) are skipped, and object streams are still read for `/Contents`. A picture is decoded only when a page names it.
- Doubt counts as unseen or as hiding text: an image end it can't find, an open string, a filter other than Flate, ASCII85 or hex, a predictor (`/DecodeParms`), a stream opening with `Tr`, page contents it can't resolve, an object stream whose header it can't read, duplicate object numbers (except pictures no page names), and an object header hidden where a reader seeking by offset could find it (in a comment, stream data or a string that also holds `stream` or `/Contents`; XMP and attached files are exempt, never a form or pattern).
- A stream's dictionary is found by looking back no further than the previous stream, so a file of many streams is read once. Past 100,000 strings, comments and streams in one read, or 10,000 streams, a file counts as built to spend the Worker's memory, and as hiding text.

**The stated limit** (owner's decision). Both functions guard against what real writers produce, not every hand-built file aimed at a blind spot. Such a file can hide only words its maker chose, the person uploaded it, and its text reaches only their own agents with the sensitive scope, as data. An ordinary file that leaks, a real CV wrongly hidden, or an upload that stalls the jobs queue is a bug.

### OCR and passports

- OCR (`apps/ocr`) reads photos and a PDF's JPEGs only to find. A hit keeps the file vaulted, and a passport's MRZ is parsed from its text. OCR never clears a file, because a region it can't lay out (tilted, faint, blurred, tiny) leaves no trace. Its text never reaches search or an agent.
- OCR misreads digits. So in OCR text an IBAN counts by shape, without mod 97. A misread MRZ still reads as one (a long run with a filler pair), and a misread check digit only stops the parse.
- An MRZ is parsed only when every check digit holds. The number goes to a secret named for the file, so no upload can overwrite one.
- No check digit covers names, issuer, nationality or sex. A country code must be letters. Each is kept only when the printed zone above the MRZ in the same image says it too, so the MRZ can't confirm itself. A one-letter value (the sex, Germany's `D`) can't be confirmed. So the sex is left out, and an unconfirmed issuer, or two passports in one image, writes no note and the file stays vaulted.
- A passport parsed after upload is written as its uploader; a connection's waits as a proposal.

### Uploads and the usercontent origin

- Built: the site's upload (`apps/worker/src/site.ts`: 25 MB cap, type kept as given, filename kept for the person only and out of every note) and the sandboxed origin. Planned: byte sniffing, per-plan caps, decompression limits, rejecting executables, flagging Office macros.
- File bytes come only from `usercontent.<domain>` (`USERCONTENT_ORIGIN`, `apps/worker/src/usercontent.ts`) at `/f/<token>`. A stage without a custom domain shows no files. The site's origin answers `/f/` with 404.
- Every answer there, 404s included, carries `Content-Security-Policy: sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'`, `nosniff` and `private, no-store`. It reads and sets no cookie and serves only files, so a page there can't act as the person though browsers send it the site's cookies. `/sync` and every site route refuse other origins.
- The token (`brf_<base id>_<secret>`) is minted for the person only, never a connection. It opens one file once and lasts a minute. The record keeps its hash and the asking site origin, the only origin CORS lets read the bytes.
- Unclassified and vault originals need a passkey check in the last 10 minutes (`vouched` in `apps/worker/src/auth/identity.ts`).
- The site shows HTML and SVG in an `<iframe sandbox>` with no flags, images in `<img>`, and fetches a PDF once for pdf.js.

## The record's checks

- **Isolation.** One DO per record. The base id comes from the session or token, never a URL. R2 keys are built server-side. CI runs a cross-tenant attack suite against every route (`apps/worker/src/index.test.ts`, which also fails when a route the Worker serves is missing from its list). MCP tools are not in it; each tool reads its record from the connection, never from its arguments.
- **Authorization projection** on every read surface, including indexes, caches and file URLs (see "RAG"), with canary tests.

### Approval enforcement

The Worker verifies the passkey and binds it to the exact change ([Approval checks](#approval-checks)). The record verifies nothing cryptographic and trusts the Worker, as it does for who is signed in.

- Every change (mutation, sync edit, undo) is judged at the end of its own transaction, on each note it wrote, as the note started and ended. Clearing `verified` is itself held, so clear-then-edit fails at step one.
- A held change rolls back whole and returns its plan: each note's id, base revision, path, class and effect. The signature covers all of it. An approval is used once, by a change with that exact effect.
- Adding, removing or redirecting a `supersedes` edge into a verified note is held.
- Deleting more than 5 notes is held whatever they hold, in one change or across a connection's changes in a day (from the change feed).
- A change to more than 20 notes needs a signature; a review session that showed them all covers it.
- A review session belongs to its starter, the only one who can open it. It covers edits to the notes it showed, and a `supersedes` edge it moves must point at a shown note. For an undo it covers deletes and restores, never a bulk delete.
- Front-matter is judged on its JSON copy, as YAML 1.2 core whatever its `%YAML` line says. Anything JSON would lose or blur is refused: tags, `.inf`, `.nan`, integers past 2^53, non-name keys (mapping, list, null, alias), keys that read alike (`1` and `"1"`), `__proto__`.
- A `verified` block whose `fields` isn't a list of names covers every field and the body. `body: true` covers the body byte for byte.
- Approvals judge values, not spelling: `100` rewritten as `0100`, or a comment added beside it, needs no signature.
- Each `needsApproval` plan is kept unsigned so the site can list it. Citing an unsigned plan lets nothing through. Signing on the site signs the record's own copy of its items by id. Unsigned plans go with the daily purge (`purge` in `packages/base/src/jobs.ts`); signed ones are never pruned.
- Only the site's session route decides approvals or opens a review (lint: `kipi/session-only-record-methods`).
- Known gap: `supersedes` is judged when a note sets it, not when its target is verified later.

### Connections

Code: `packages/base/src/connections.ts`, `hold.ts`, `proposals.ts`. Selection rules are in contract §3.

- A tool call names its connection. The record loads level, selection, scopes and hold from its own table, never the caller. The actor is always `connection:<id>`.
- Connecting gives the floor: propose, no sensitive scope, a 3-day hold. Raising the level, granting a scope or shortening the hold needs a passkey over `grantHash` of the exact grants and the connection's `rev`. Every grant change bumps `rev`, so an old signature can't raise a connection lowered since. Tightening needs none.
- `connections.directReads` defaults to off, even on existing sensitive grants. Only the account page turns it on, after sensitive access, and removing sensitive access clears it in the same transaction. Direct reads check the live row after waiting for the vault key.
- The site grants or stops the sensitive scope from a file's page or the account page (`allowScope`, behind the session and that passkey check). The file's page shows what keeps each connection from the file (`handoff`), and a prompt naming the note by id, never the file's name.
- Without the sensitive scope, a sensitive note is "no note" on every path: no revision, no values in a failed check, no name in a path clash. An undo that touched one is refused. Adding, redirecting or removing a `supersedes` edge to a hidden note or to none is refused alike, so the answer never says what a hidden note is.
- A read connection changes nothing. A propose connection's changes all wait for the person.
- A write connection's change is held when its effect, judged per note like approvals, changes or removes an existing value of a held type (`held: true` in the manifest). Also held:
  - rewriting existing body text. A new paragraph or heading after it is new. Text run onto its last line, or onto the next line with no blank line, changes it.
  - deleting a held-type note, or restoring one with other values;
  - moving a note out of a held type's folder, or moving a held-type note anywhere;
  - pointing `supersedes` at a held-type note.
- The approval list is judged first. A signature that satisfies it also releases the hold.
- A held change is rolled back and stored with its mutation. A held undo also keeps the last `seq` it covered, so later edits aren't undone with it. When the hold expires, the alarm applies it with the connection's current grants. If the connection is gone or below write, it waits for the person.
- A release applies exactly the held effect or nothing. On a note changed since, a field patch applies if replaying it does the same; anything else becomes a conflict, or for an undo, waits for the person.
- A longer hold pushes back what is waiting. Lowering a connection below write leaves its waiting changes to the person.
- Only the site's session route decides proposals. Accepting applies one as the person's change, so their review session covers it. Accepting a conflict writes its kept-out side.
- Sync edits carry no connection, so they are unattributed: they skip the hold, never the approval list. A read-level connection's sync edits are refused.
- A CLI token is `brn_<base id>_<secret>`. `/sync`, `/cli/logout` and `/mcp` route by the id, and the record stores a hash of the whole token, so the secret under another id matches nothing.
- A session reaches its record through Neon `bases`. The Worker drops any client-sent actor header before setting the one the record trusts.
- A reconnecting MCP client gets its old connection back, grants included. So Disconnect (`disconnectApp`) ends the connection and keeps the app out in the record (`blocked_apps`, below) until the person allows it again, at the floor.
- Known gap: removing a `supersedes` edge into a held-type note, or deleting the note holding it, isn't held when that note's own type isn't held.

**Rollback trap.** Every build deployed after selections are enabled must keep the connection checks from #285. An older Worker ignores the selection in `connections.scopes` and reopens access. Roll forward, or backport the enforcement first. The same holds for laptop builds without selected snapshots.

### Audit

`packages/base/src/audit.ts`. Every tool call writes one `audit` row in its own transaction (`callTool`), so a change and its row land together or not at all, refused calls included.

- The row names the connection, the tool, every note shown or changed (never a hidden one), the cited approval if the record issued it, and whether a background run made it. The headless filer shares the device's connection with the person's sessions, so that flag tells them apart.
- Allowing or stopping direct reads is logged too.
- No tool reads the log. The account page shows each connection's last 50 entries. Sync edits and the person's own changes live in the change feed.
- Known gap: rows are kept forever, and a disconnected connection's rows stay but aren't shown.

## Agents

- **Prompt injection.** The main risk is your own Claude reading a hostile PDF or email and acting on it. Everything that can destroy or leak through Kipi is on the approval list (contract §4), which no agent can satisfy. Text from files, emails and pages is also marked `untrusted` in tool results, as a hint.
- **What Kipi can't stop.** Your Claude can send anything a connection reads elsewhere through its other connectors. Sensitive access and direct reads start off. Sensitive access is granted with a passkey on a file's page or the account page; direct reads only on the account page.
- **Laptop copies.** On disk the sensitive scope binds only Kipi's tools (contract §5). The daemon uploads inbox files at once and keeps them out of the local index.

### Filer access

Background filing (no person present) handles normal material only. Sensitive items wait for your own Claude session on a connection with the sensitive scope; the inbox lease only makes it the one agent filing that item. Unclassified items stay redacted for everyone until you confirm their kind.

- A lease is per `inbox` call's lease id, not per connection, because the headless run and your Claude Code session share the device's token. `update` and `undo` leave a leased item alone, and `done` deletes only the leased revision.
- `kipi filing on` saves where `claude` is, since the login service has only the system PATH. The daemon then runs one headless run at a time for new normal inbox items, in an empty directory, with `--restricted --tools ""` (no built-in tools, settings ignored), `--strict-mcp-config` listing only Kipi, and `--allowedTools "mcp__kipi__*"`. The run reaches no shell, files or other connectors.
- Its server, `kipi mcp serve --background`, sends `kipi-background: 1`. The record narrows those calls (`inBackground`) to propose with no sensitive scope, whatever the device was granted, so every change waits for you and no hold releases it. A background run also can't add or import inbox items (so it can't start the next run) or withdraw proposals (on a shared connection, those include yours). Any client may send the header, because it only narrows.
- Its `request_info` questions are marked `from: filer` and shown as untrusted text without links. The weekly email only counts them, since mail apps link URLs. At most 3 wait at once across runs (`FILER_QUESTION_CAP`), so an injection can't flood your questions.
- Changes to numbers, dates or verified facts come as proposals citing the source page.
- The `filing` eval (`evals/filing`) runs a real headless run through the daemon's `fileInbox`, asserts its tools are Kipi's only, and files an injection corpus that never gets a change applied.

## Connectors and email-in

- **GitHub** (`apps/worker/src/connectors/github.ts`). A webhook needs GitHub's signature and reaches only records linked to its installation. A member's link to an organization installation keeps their GitHub sign-in (the App's refresh token, rotated on use) in Neon, sealed with AES-GCM under a key derived from `SIGNING_SECRET` and bound to the link's row. Rotating that secret drops every kept sign-in, and those people reconnect. A link reads only repos that sign-in can see, and nothing once GitHub refuses it.
- **Email-in.** Not built yet. The plan: accepted only from your verified addresses; anything else is quarantined for you to release. Attachments get the same ingest checks as uploads.

## Auth

Clerk holds sessions, offers email and older passkey sign-in, and is the OAuth 2.1 server for MCP clients (`apps/worker/src/auth/identity.ts`). A Kipi passkey signs in through a Clerk ticket. The maintainer moved here from self-hosted Better Auth in December 2026, knowing Clerk bills per active user and gives up two guarantees, both named below.

### Sessions

- The session token is a 60-second JWT in the `__session` cookie. The Worker checks it with Clerk's SDK against Clerk's keys, with no call to Clerk once an isolate has them, and accepts only tokens made for this origin (`azp`).
- Clerk's script renews it from every page. `/auth.js` loads it as `kipiAuth` for the Worker's pages and the web app. An expired page reads as signed out; the sign-in page finds the Clerk session and sends the person back.
- Trap: with no site page running, requests get 401 after a minute, so the extension works only while a Kipi tab is open.

### People

- A record's owner is the Clerk user id (`bases.ownerId`). Kipi stores no address and asks Clerk's Backend API for the verified primary address when needed.
- A person's first request through Clerk, from the site or an MCP client, claims the record of the Better Auth account with the same verified address (`registry.ts` `claim`). Both sides proved the address, and a code to it was already the way into that account.
- Every way in must claim, enforced by `baseOf`'s signature: a record made without claiming would orphan the old one.
- It claims one record. Of two old accounts that spelled one address in different case, it takes Clerk's spelling, then the older.
- Old Better Auth passkeys don't move.

### Passkeys

Kipi keeps its own passkeys (`apps/worker/src/auth/approval-passkeys.ts`, Neon `approval_passkeys`) and checks every WebAuthn signature itself, because Clerk can't prove which passkey answered which challenge:

- Its session token records only factor age (`fva`), and a Clerk passkey and an email code both give `[0, -1]` (checked 2026-12-04).
- Its signed reverification id names an attempt that may have been canceled.
- The Backend SDK (`@clerk/backend` 3.34.0) returns neither a passkey's public key nor a completed assertion over a challenge Kipi chose ([Clerk's reverification docs](https://clerk.com/docs/guides/secure/reverification#correlate-a-reverification-with-a-specific-action)).

### Passkey sign-in

- `/sign-in/passkey/options` puts a challenge in a `__Host-`, HttpOnly, SameSite=Strict cookie sealed with `SIGNING_SECRET` for five minutes, writing nothing for an anonymous request.
- `/sign-in/passkey/check` verifies user verification, origin, RP id, signature and user handle; the credential picks the account. Neon takes the challenge once (`passkey_sign_ins`) in the statement that moves the counter, only while the passkey is still the person's.
- The Worker then asks Clerk for a 60-second sign-in ticket ([`createSignInToken`](https://clerk.com/docs/reference/backend/sign-in-tokens/create-sign-in-token)), which the page redeems with Clerk's `ticket` strategy. A ticket works once: a second redemption fails with `sign_in_token_already_used_code`.
- No `secondFactorVerification` is passed, so the ticket is a first factor only. An account with a second factor gets `needs_second_factor`, is told to sign in by email, and the ticket is spent.
- Signing in approves nothing and opens no original.

**Tickets are bearer tokens.** Anyone with a Kipi passkey can script the two routes with a software passkey (the Origin check stops browsers, not scripts) and hold a ticket for their own account. Clerk's sign-in form redeems a `__clerk_ticket` in its URL on mount (`.repos/clerk/packages/ui/src/components/SignIn/SignInStart.tsx`), so a link carrying one signs a visitor in to the attacker's record (login CSRF), where what they save or connect goes to the attacker.

- `/sign-in` strips `__clerk_ticket` and `__clerk_invitation_token` before mounting the form. Clerk's hosted Account Portal can't. On the development instance on December 5, 2026, a fresh browser opening the portal's `/sign-in?__clerk_ticket=…` was signed in. In production a portal session is the site's too, since both share Clerk's client on one domain.
- So tickets are minted only while the portal is off. `ticketsOpen` (`identity.ts`) asks the portal's `/sign-in` (`accounts.<domain>`, on development `<slug>.accounts.dev`) and caches the settled answer per isolate for a minute. Only a 404 opens tickets; Clerk documents that disabling the Account Portal makes its pages 404 ([docs](https://clerk.com/docs/guides/account-portal/disable-account-portal)), which no instance here has shown yet. Anything else (a page, a redirect, a bot challenge like `accounts.clerk.com`'s 403, no answer, an unmappable host) keeps them shut and, except a live page, is logged. The person is then sent to email before any passkey prompt.
- After disabling the portal, check that `curl -i https://accounts.<domain>/sign-in` answers 404, or passkey sign-in stays shut. After re-enabling it, a ticket can still be minted for up to a minute and redeemed for one more.
- A 404 proves only the portal is off. Before disabling it, the instance's sign-in URL must be the site's `/sign-in`, because Clerk's ticket redirect (`/v1/tickets/accept`) lands there. Check by fetching a fresh ticket's `url` without following redirects: it must point at `/sign-in`, with the ticket still `pending` and no new session. The site serves MCP sign-in and consent itself, so the portal can go once the instance's Paths point at the site.

Traps in the sign-in page:

- Clerk's form holds a passkey autofill request open, and a browser runs one WebAuthn request at a time. `/auth.js` unmounts the form (aborting that request) before its own prompt, and remounts it if the person didn't sign in.
- That autofill also offers Kipi passkeys, which Clerk can only refuse. Each instance should turn off **Passkeys → Allow autofill** (`passkey_settings.allow_autofill`, on in the development instance as of December 5, 2026).
- Clerk's "Use passkey instead" link is hidden. Each button points to the other when given the wrong kind of passkey.
- Clerk's Manage sign-in hides its add-passkey button, so nobody makes a passkey that approves nothing.

### Approval checks

Rules in contract §4. Mechanics:

- The Worker binds each challenge to one session, record and change. A person with no passkey gets a registration challenge with the same binding, and the verified registration stores the passkey and marks the check in one statement. A person with one signs a fresh assertion.
- An approval takes the matching check in one statement within two minutes, only while its passkey is still the person's.
- A check for no particular change opens originals for ten minutes or removes a passkey within two, and approves nothing. Adding a passkey counts as the session's check, never a change's.
- The record stores session, record, change, passkey and time with the approval.

### New passkeys work at once

Anyone signed in by email can add a passkey that signs in and approves, so whoever takes over the address can too. Any session age works, unlike Clerk's add, which wants a factor from the last ten minutes. The maintainer chose this in December 2026 over the 72-hour wait it replaced, since no one waits three days to approve their own change. What's left is the notice email, which names three steps: remove the unfamiliar passkey on the account page (signing with your own), sign out other sessions under Manage sign-in (or the intruder adds another), and change the email password.

### Migration and rollback

- `approval_passkeys` and its user handle are unchanged, so approval-only passkeys now sign in too.
- Passkeys made before December 5, 2026 weren't discoverable. Where the authenticator honoured that (security keys; synced managers make every passkey discoverable), the person signs in by email, removes it (signing with it) and adds a new one, since a device refuses a second passkey for one account. An old security key that can't be discoverable still approves but can't sign in.
- A person with only a Clerk passkey keeps signing in with it ("Use an older passkey on this browser"). Their first approval makes their Kipi passkey in one prompt, after which the Clerk passkey can go.
- `0012_passkey_ceremonies.sql` only adds a defaulted column and a table. Rollback is redeploying the previous Worker on the same schema: Kipi passkeys still approve, and people sign in with Clerk's factors. Leave Clerk's passkey sign-in on while anyone may rely on it.

### MCP

`/mcp` answers a tokenless client with 401 and protected-resource metadata (RFC 9728) naming Clerk's issuer.

**Sign-in on the site.** Once the instance's **Paths** point at the site (`infra/README.md` lists them), Clerk's authorize step sends a signed-out browser to `/sign-in?redirect_url=<Frontend API>/oauth/authorize…`.

- `landing` (`apps/worker/src/auth/pages.ts`) lets every exit from `/sign-in` (both passkey buttons, a signed-in visit, Clerk's form as its forced redirect) go only to Clerk's two authorize paths on its own Frontend API.
- Clerk's form also takes a forced landing from its own URL and fragment (`sign_in_force_redirect_url`, which beats the prop). So before Clerk loads, the page strips tickets and every landing parameter but its own, which must appear once (Clerk joins repeated values).
- If an opener later changes only the fragment, Clerk's router may already hold it, so the page strips it, goes inert and reloads. COOP would block that opener, and also MCP clients that sign in through a popup and reply via `window.opener`.
- Clerk's own round trips (a social sign-up that becomes a sign-in) carry the landing once and keep it. Clerk allows only this domain and its subdomains as a landing.
- The `sign-in-address` scenario checks the strip on load and the reload after a fragment change.
- Trap: on a development instance, `Clerk.load` follows a `redirect_url` to some Frontend API paths (`/v1/tickets/accept` among them) on any page loading `/auth.js`. Only `/sign-in` strips it first, so these guarantees are production's.
- `kipiAuth.go` leaves through `Clerk.buildUrlWithAuth`, which carries a development session along. A dev session's stand-in refuses to leave the origin.

**Consent on the site.** Clerk then sends the browser to `/oauth-consent` with the request in the URL. Clerk's card (`mountOAuthConsent`) asks Allow or Deny. Above it the page says what a new agent can do (`connect` in `connections.ts`), that a returning one keeps its grants, and that a disconnected one stays out until allowed.

- The page is unframeable (`frame-ancestors 'none'`), since it lets an agent into the record.
- It sets referrer policy `strict-origin-when-cross-origin`, or some browsers post with `Origin: null` and Clerk refuses ([custom consent page](https://clerk.com/docs/js-frontend/guides/configure/auth-strategies/oauth/custom-consent-page)).
- A crafted consent link does no more than a crafted authorize link: Clerk checks the redirect URI, shows its domain and waits for Allow. A signed-in visit to `/sign-in?redirect_url=<authorize…>` likewise goes straight to authorize. Clerk may answer a bad request by redirecting to the client's registered URI (RFC 6749 §4.1.2.1), a hop that link already had.

**Until then, and stages.** Until the Paths change, Clerk's hosted pages do both, with email or a Clerk passkey. Every non-prod stage shares the development instance, whose Paths name one host, so all their MCP sign-ins go through that stage. Pick one that stays up, not localhost or a `pr-n` preview.

**Clients and tokens.**

- Clients identify by metadata URL (CIMD), which Clerk publishes only when the instance enables it.
- Access tokens are JWTs that live a day; refresh tokens ten years. Clerk has no DPoP.
- `/mcp` accepts only tokens whose `aud` is this origin's `/mcp`, because Clerk signs tokens for every OAuth client of its instance. That needs the instance's audience claim on, and a client naming no resource is refused.
- Both are instance OAuth settings (`client_id_metadata_documents_advertised`, `aud_claim_enabled`). The deploy doctor fails prod without the first.
- `kipi mcp serve` uses a CLI token, routed by its id and checked by that record's `authenticate`.
- A tool failure reaches the agent as a fixed message; the error goes only to logs.

### Disconnect

Clerk can't end one person's grant to one client or recall its tokens. So the record keeps a disconnected app out itself (`blocked_apps`), whatever token it holds, until the person presses Allow on the account page and it reconnects at the floor.

### What was checked against Clerk

On the development instance, 2026-12-02 to 2026-12-05, with fictional accounts made through the Backend API and deleted after:

- A sign-in, the Worker verifying its token, an approval refused without a passkey check, and an OAuth code flow with PKCE reaching `/mcp`.
- Chromium with a virtual authenticator, against a standalone Worker with the instance's keys: a passkey-less account signed in by password, made its passkey in its first approval with one ceremony, approved a second change with one check, signed out, and signed in with that passkey. A replayed ticket was refused. A Clerk passkey was refused by "Sign in with your passkey", which pointed to the older link that then worked. A banned user's ticket was refused with `user_banned`.
- The MCP OAuth flow with Clerk's hosted-page redirects rewritten to the site's: 401, discovery, authorize with PKCE and `resource`, an email code on `/sign-in`, Allow on `/oauth-consent`, a token, and `initialize` answering 200, at 1280 and 390 px. Deny returned `access_denied`. The client was a public OAuth application.
- The `passkey-approval` scenario runs first registration and later assertions in Chromium against the real Worker.

Not checked: a locked user, passkey sign-in and a first approval in Safari or Firefox (Safari may want an extra tap when a prompt starts long after the press), a second-factor account, a production instance, a CIMD client, social sign-in on the MCP path, and the flow with the Paths actually changed.

### Dev sign-in

Every stage except prod has it (`apps/worker/src/dev.ts`). Whoever holds `DEV_SIGN_IN_TOKEN` (Doppler `dev`) becomes the fictional fixture student or a tagged copy, with a dev session JWT signed by that token, so no scenario or agent reaches Clerk. The holder can:

- get a static `/mcp` token: an HMAC of the account's address under the dev token. It opens that one account's `/mcp` at a new client's level and is valid until the dev token rotates;
- seed the record with fixture notes (`/dev/seed`), only while it is empty, through the mutation path as the person;
- stand in for a passkey check (`/dev/passkey` with `{ action }`): a `passkey_approvals` row for that one change, taken once and only by a dev account. Scenarios need it to approve anything.

It never reaches prod: `alchemy.run.ts` doesn't bind the token there, the Worker 404s `/dev/` and ignores dev sessions when `STAGE` is `prod`, and the deploy doctor fails if prod's bindings include the token. The token travels in the link's fragment and then a header, never a request URL, so request logs don't keep it (browser history may). A wrong token looks like no route, and the comparison is over hashes in constant time.

## Residency and backups

- **Residency, stated narrowly.** Not built yet. The plan: EU accounts get EU-jurisdiction DOs, EU R2 and an EU Neon project, and the settings page lists every processor and its region. Until then nothing is placed by region. Your own Claude processes tool output under your Anthropic terms. Workers AI and treg providers may process data outside the EU. Anything unverified isn't claimed.
- **Backups, stated honestly.** DO point-in-time recovery (30 days) and R2 durability cover bugs and mistakes, not a Cloudflare-wide outage. A local copy and the export are the real off-provider copies. Targets: one record restored within 4 hours, losing at most 1 hour. Not built yet: a quarterly drill that restores a fixture record (notes, files, schema, secret keys) into staging and runs the parity tests.
