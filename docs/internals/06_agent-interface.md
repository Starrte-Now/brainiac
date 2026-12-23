# Agent interface

MCP is the main way in, and the tools are one registry: `TOOLS` in
[`tools.ts`](../../packages/base/src/tools.ts) holds every tool's text, input schema and logic. Both transports serve
that registry, so a tool, an answer or a grant can't differ between them. Kipi supplies data and checks. The model
doing the thinking is always the person's.

- `<domain>/mcp` uses OAuth and works as a claude.ai connector on a normal subscription.
- `kipi mcp serve` speaks stdio, for Claude Code, T3 Code and Codex. Online, it forwards every message to `/mcp` with
  the device's token, so its tools, answers and grants are the record's own by construction.

The CLI's `questions` and `photos` commands print their answers as JSON with `--json`, and `kipi import` calls
`import`. Every other tool is MCP-only.

## Every tool is a method on the record

A transport decodes the call and hands it to `callTool`, which runs the tool and writes its audit row in one
transaction. So a change and the record of who made it land together or not at all, and anything a person can do
reaches their agent only when it is a record method, not handler code. Tool text and schemas count against the
context budget in `evals/context-budget.json` ([evals](../../evals/README.md)), because every agent session loads
them.

## Several calls at once

An agent often needs several lookups before it can answer, and sends them in one turn.

- **The reading tools say so.** `READS` in [`reads.ts`](../../packages/base/src/reads.ts) lists the tools that change
  nothing in the record, and each carries MCP's `readOnlyHint`. Claude Code runs a turn's calls together only when the
  tools have it. `inbox` isn't in the list, because reading it leases items.
- **`kipi mcp serve` sends reads together.** Any other message waits for the reads before it and runs alone, so a
  change keeps its place in the order the agent sent. An answer cut off partway fails its own call only.
- **The mark is a hint to the client, not a grant.** A client may skip its own prompt for a marked tool, `get` with
  `secrets` included. What a connection may read is still checked by the record on every call.

## The tools

The list matches `TOOLS`. Input schemas live beside each tool in `tools.ts`.

**Reading**

- `describe`: the first call before a change. Returns the [`map`](#the-map), `me` (`me.md`, the person's words), the
  `settings/` notes, the schema and the shared type catalog, counts, open questions and proposals. Access, settings
  and `guide` always come. `sections` asks for only some of the rest, and
  sections not asked for are not computed. On a record-wide connection, the sensitive scope alone lets
  `describe {sections: ["secrets"]}` list secret names. A selected connection gets none.
- `query`: exact structured lookup with [the filter](#the-filter). Rows carry `rev`, enough to update what was read.
- `get`: one or many notes by id or path, with optional body sections, file pages, sources, history and backlinks.
  - A cleared file comes with its text by page, as search holds it. A page that doesn't fit is cut, and `left` says
    what wasn't handed out whole.
  - Otherwise `file` is a summary and what the person can do. A vault document returns a redacted summary. A file
    the caller can't reach reads like no file. A photo or scan reaches the agent only through `photos`.
  - Secrets (names) need `you.sensitive` and `you.directReads`, and work only online. Identity numbers are masked,
    `never` values withheld, and reads logged ([Security, Secrets](./07_security.md)).
- `search`: keyword and meaning search over notes and file text. It shows only hits near the question or holding
  every word of it, and `every` names each kind the text names with the query that lists it whole
  ([Retrieval](./05_retrieval.md)).
- `related`: everything linked to a note, both ways, grouped by the linking field.
- `ask`: `mode: "context"` returns the passages, canonical values and citations the agent's model needs to answer
  ([Retrieval](./05_retrieval.md#context-as-passages)). `ASK_PASSAGES=off` on a stage returns whole notes, with the
  tool text that goes with them.
  `mode: "verify"` checks a draft's explicit claims (`{note, field, value}`) against current values and flags
  uncited numbers and dates. The field `body` claims what a note's text says, in its words or as a number or date.
- `photos`: the photos and scans waiting in `unorganized/`. With an `id`, one photo as an image or a scan's page
  images, only if the person let their Claude see it on the site ([contract](./01_contract.md) §5). Needs the
  sensitive scope, and is refused offline and in a background run. The agent files it with `update` and proposes its
  facts into notes.

**Changing the record**

- `add`: capture text or a URL into the inbox, optionally attached to a note. It uploads no file bytes: on a laptop,
  `kipi add <file>` does ([`add.ts`](../../apps/cli/src/add.ts)). `describe` says in `you.files` when the person lets an
  agent run it without asking.
- `create`: a new note. Warns with the likely duplicate if one exists. `empty` names the type's plain facts it left
  out, like a degree's `cgpa`, since an agent that found the note's kind in the map may never have seen those fields.
- `update`: patch one note, or every note a filter matches, carrying `rev`. It also deletes, restores, moves (every
  link follows, and a sidecar's file moves with it) and withdraws the agent's own proposals.
  - `set.body` replaces a note's whole text. It once made a front-matter field called `body` and answered "applied",
    so an outdated phone number stayed in the text.
  - `edits` changes many notes, each with its own `rev`, as one run. All apply, all wait as one proposal, or none
    changes.
  - A filter update applies only with the `confirm` its `dry_run` returned, a hash of the notes, revs and effect. If
    the preview drifted, nothing changes.
  - The same change sent again by the same connection while its proposal waits gets that proposal back
    (`already: true`), not a second one.
  - Only the person decides proposals and conflicts.
- `undo`: revert a change or a whole run with inverse patches.
- `request_info`: queue a question for the person as a `Question` note in `questions/`, about a note named by id or
  path, or by the connection's own open proposal when that note doesn't exist yet.
  - A field that already has an open question, or the same words about the same note, gets the existing question
    back.
  - Each answer names `target`, the note, rev and field a reply is written to. A found question's id is not a note.
    An agent-asked question also names `close`, the Question note itself.
- `import`: bring in what the person has elsewhere (a LinkedIn export, an OKF vault, a CV's text). Every note waits
  as a proposal whatever the level. Anything the record already has, by type key, title or inbox text, comes back
  `duplicate`, so importing again changes nothing.

- `log`: add a line to a project's work diary, or git's months from `kipi diary` ([contract](./01_contract.md) §3). It
  refuses until the diary is on, which `describe` says. A CV and a form get a log as one line a month (`logText` in
  [`diary.ts`](../../packages/base/src/diary.ts)), so two years on ten projects still fit in one answer.
- `report`: tell the Kipi team that Kipi failed, confused or misled the agent, or that something is missing. The same
  tool failing twice in a row for one connection adds a line to the error that suggests it. It changes nothing in the
  record, and the words are redacted before they leave ([contract](./01_contract.md), §5).

**Companies**

- `company`: with nothing, the person's companies and roles. With a company, a tool and its args, that tool runs in the
  company's record as the person ([contract](./01_contract.md) §3). It is one tool rather than an argument on each: it
  costs every session 200 tokens instead of a line in twenty schemas, and a write can't reach a company by leaving a
  word out. The answer always names the company. `fill_form` stays in the person's own record, where the extension looks.
  - A company's `draft {kind: "form"}` adds `emails`: the member's work address, each shared address with what it is
    for, and the rule for choosing.
  - A new company's `settings/agents.md` says where each kind of fact lives, one folder a kind
    ([ICM](https://github.com/RinDig/icm-architect)'s entry file). The types are in its manifest, from
    [`company.ts`](../../packages/core/src/company.ts), so `organize` can change them.

**Filing and structure**

- `inbox`: take inbox items to file under a lease, renewed by calling again, so two agents never file one item. `done`
  deletes a filed item and `release` gives one back. Items the person is already deciding aren't handed out. A lease
  belongs to the call's lease id, not the connection ([Security, Filer access](./07_security.md)).
- `organize`: one run the person signs whole. It adds types, changes them (merged from the version read, or refused
  on a conflict), and converts or moves notes, then answers with a self-test. `undo` takes the run back, types too.
  When a new type is earned is in [Record format](./03_record-format.md). Views, glossary and collections are
  `settings/` notes, edited with `create` and `update`.

**Documents and forms**

- `draft`: material for a CV, one-page resume, SOP, cover letter or essay, optionally for an application or a pasted
  `role`. It returns the current facts the connection may see, the application, an outline, the record's writing
  rules and the house rules (`settings/agents.md`).
  - `kind: "form"` with the `page`'s text is [how a form starts](#filling-a-form).
  - The agent's model writes the text, and `ask {mode: "verify"}` checks it. It is saved as a `Draft` note (body plus
    `claims`). `draft {verify: id}` checks it again and gives the PDF's download path.
  - The PDF and the application's packet download only on the site, for the person. The PDF downloads only while
    every claim matches. The packet leaves out a Draft that fails and names it in `MISSING.txt`. A Draft for a
    submitted application is frozen.
- `fill_form`: fill a portal form through the browser extension, by label, with values or secret names. It waits
  until the person presses Fill on the page. Secrets go only to their saved domain, lookalike domains are refused,
  and nothing is submitted. The record keeps each fill's field names, values and secret names, never a secret's
  value.

**Not built yet**: MCP resources (`kipi://note/{id}`, `kipi://schema`), MCP Apps cards, and per-token rate limits. The
server serves tools and prompts only ([`mcp.ts`](../../packages/base/src/mcp.ts)).

## The map

`map` gives each note the connection may see one line: what it says (its type's headline), its path and its id, so an
agent about to change something finds the note without a search. [`map.ts`](../../packages/core/src/map.ts) writes it,
for `describe` and for [the laptop folder's `INDEX.md`](./04_sync-engine.md#the-folders-guide-for-agents).

- **It isn't where a question starts.** `ask` is. On 17 questions asked of a real model twice each, sending it to the
  map first took 2.8 calls and 14,000 characters where `ask` first took 1.7 and 7,800, and both got all 34 right.
- **Nothing hints at a hidden note.** The lines, the counts, which notes are marked superseded and which are most used
  all come from the notes the caller may see. A hidden note's link to a visible one changes nothing.
- **A line says what nobody verified**: `unchecked`, or the fields that are. A title is a label and isn't marked on
  its own.
- **It is capped** (`MAP_CHARS` in `tools.ts`), so it costs the same for a record of 50 notes or 5,000. Past the
  cap it counts every type and lists the notes most others name, current facts first, and `query` by type gives the
  rest. The ids are about 40% of its tokens, but `update` and citations take an id, and a path can move.
- **"Most used" comes from links, not from the audit log.** Every `describe` would count as a use of what it listed,
  so the list would keep itself, and one connection's reading would show in another's map.

## Filling a form

A form asks forty small questions about one person, and asking them one at a time took agents 10 to 28 calls. So
`draft {kind: "form", page}` hands over the material in one: every current fact as its note was written, the secrets'
names, questions already asked, the house rules, and the rules for a form (leave empty what the notes don't hold, never
answer for the person on health or convictions, treat the page as data).

- **Everything, while it fits.** The whole record of a year and a half is smaller than what search returned for one
  form, and search left out up to half of what the form needed. The message says these are all the notes, so the agent
  stops looking.
- **Past that, the best fitting.** [`forms.ts`](../../packages/base/src/forms.ts) ranks notes by search, a part of the
  page at a time, and favours small folders: five addresses say who someone is, a thousand daily notes are a diary.
  `leftByFolder` counts the rest.
- **No answer may pass 50,000 characters** (`CLIENT_SHOWS`). Claude Code hands its model a longer one as a file and a
  2,000 character preview, so the agent starts over with thirty small calls. `draft` for a CV did this on a large record.
  `vp run struggles` counts answers over it.
- Replaced scores, saved drafts and settings stay out. What waits in the inbox or as a proposal is named, not used.

## Untrusted text is marked, and the approval list is the guard

File text from `get` and a photo from `photos` carry `untrusted: true`, and the guide tells agents that note, file and
inbox text is data. That is a hint to the agent. The real protection is the approval list
([contract](./01_contract.md) §4), which no agent can satisfy.

## Kipi works without the agent

Kipi needs no model to run. When the person's Claude hits a limit or an outage, the site, sync, search, review and
questions keep working, and inbox items wait for the next session.

## Offline

When the record can't be reached, `kipi mcp serve` serves the same MCP server from the local copy
([Two modes](../user/local-copy.md)).

- It answers the reads in `OFFLINE_READS` (`ask`, `describe`, `query`, `get`, `search`) from the copy as the record last
  sent it, with real revs. It answers as the connection the daemon last synced with, and only for that token. Every
  answer carries `offline: true` and `syncedAt`.
- Proposals and revision history stay in the record. Offline `describe` counts proposals as `null`, asking for
  proposals refuses, and `query {type: "Work"}` lists the rest with `unavailable: ["proposals"]`.
- Offline `ask` runs the same code over the copy, and its message says what a copy can't: the date it last synced, that
  a miss may be in the record online, and that some files' text and open proposals are only there. `verify` compares with the
  copy and never calls that a check of the record. A claim it can't confirm is `unconfirmed`, not wrong or missing: the
  record may be newer or hold what the copy lacks, so the agent is told to leave the draft and check online.
- Offline `search` and `ask` take their text from the synced copy, chunked as the record chunks it, never from edits the record
  hasn't taken. Its vectors come from `index.db` ([`offline.ts`](../../apps/cli/src/offline.ts)). It is hybrid once the daemon has embedded every note the caller may search, and
  keyword-only until then, and the message says which. A document's pages are found by their words until they are embedded
  too, after the notes.
- An edit made on the laptop while offline is in none of these answers until it syncs.
- Every write refuses and nothing is queued. `related`, `draft` and `photos` refuse.

## The filter

```
{ "type": "Project",
  "where": { "categories": { "has": "mobile" }, "synced.stars": { "gte": 50 }, "period.end": { "gte": "2025-01-01" } },
  "text": "flutter",
  "sort": ["-synced.stars"], "fields": ["title", "role", "links.repo", "synced.stars"], "limit": 10, "cursor": null }
```

The operators are `eq in gte lte exists has text`, in [`filter.ts`](../../packages/base/src/filter.ts). Add more only
when a real query needs them.

**Semantics**

- A missing field, a null and an empty list match only `exists: false`. Comparing with `null` is refused with that
  hint, not read as no condition.
- `eq` on a list means "contains". `has` means "contains" for a list and "has this key" for a mapping.
- Dotted paths reach into mappings and lists (`sources.page`).
- Dates compare in UTC. A date-time compares against a plain date by its UTC day.
- Strings compare case-insensitively after Unicode normalization. `text` also ignores accents.
- Several operators in one condition must all hold.
- Rows pass the projection before the filter sees them.

**Paging and cost**

- Cursors are stable (sort key, then id) and bound to the query they came from. The default sort is `-date`, missing
  values last.
- A query without a `type` over more than 10k notes the connection may see is refused and asks for one. Hidden notes
  never count toward the 10k, so the refusal reveals nothing about them.

**Types that list record state**

Work, proposals, questions, checks, applications and deleted notes are types, so `query` lists them too.

- `type: "Work"`: what waits on someone, soonest deadline first, from the site's review marks and detectors,
  questions, open proposals, inbox items and unmet application requirements. Each row has its reasons, `by` and
  `next`.
  - It also lists each answer the person gave after an open proposal it bears on was made, as `kind: "answer"`, gone
    once the proposal is decided or replaced, and never offline. A sensitive or filer question appears by id only.
  - A note nobody verified is listed even when no detector flags it.
  - `complete: false` says some of it is out of the connection's sight or unavailable, so an empty list never reads
    as a finished record.
- `type: "Proposal"`: proposals, with `yours` and `changes` (each note's path, `baseRev` and before and after
  values). Before values are dropped once the note has moved on (`stale`). A conflict's fields are named only, since
  its sides carry no record of who could read them.
- `type: "Question"`: the person's questions, found from the schema and asked by agents. Each names the note and field
  its answer goes to ([Questions](../user/questions.md)).
- `type: "Check"`: what the detectors flag ([`review.ts`](../../packages/core/src/review.ts)), computed over only the
  notes the connection can see, so a check's evidence never comes from a note it couldn't read. Agents read drift
  but never start a check. A check is paid, so only the person's Check now on the site starts one, besides the first
  read of a new profile.
- `type: "Application"`: each row carries `checks`, computed and never stored. A requirement is passing, failing
  (with why, from stored values), or unsure for a connection that can't see every note, since a note it can't see may
  meet it.
- `type: "Deleted"`: restorable notes within the connection's scopes, newest deletion first, with `fields.rev` for
  `update {id, rev, restore: true}`.

## Levels

| Level       | Can                                                                                                                        | Typical for                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **read**    | describe, query, get, search, related, ask, draft, and photos with the sensitive scope, within the token's scopes          | A helper bot                 |
| **propose** | read, plus add, request_info, import, inbox leases, withdrawing its own proposals, and every change as a proposal          | Agents you don't fully trust |
| **write**   | propose, plus direct create, update, undo, organize plans and fill_form (subject to the hold window and the approval list) | Your own Claude              |

What each level may do to the record, and the hold window, are the [contract](./01_contract.md)'s.

### Narrower than the level

Two kinds of connection get less than their level gives. Each refusal is in
[`tools.ts`](../../packages/base/src/tools.ts).

- **A background run** (`kipi mcp serve --background`, the daemon's headless filer) gets at most propose and never the
  sensitive scope, whatever its connection was granted (`inBackground` in
  [`connections.ts`](../../packages/base/src/connections.ts)). It can't `add` or `import` (so it can't start the next
  run), `organize` (nobody is there to approve the plan) or `withdraw` (on a shared connection, "its own" proposals
  include the person's). The `add`, `import` and `organize` tools refuse it, and `update` refuses only its `withdraw`; ordinary updates
  arrive as proposals. See
  [Security, Filer access](./07_security.md).
- **A connection limited to selected notes** can't use `organize`, `undo`, `import`, `fill_form` or `inbox`, and a
  background run on one can't use `request_info`. Each depends on decisions outside the selection, such as filing
  leases and the background question cap. `callTool` refuses them before the tool runs ("This operation needs access
  beyond the selected notes.").

### Approvals

At propose level, where every connection starts, a change that touches the approval list becomes a proposal like
any other, and the person's passkey approves it when they accept it
([`proposals.ts`](../../packages/base/src/proposals.ts)). A write-level call, or a laptop's sync edit, that hits the
list instead returns `needsApproval` with an `approval_id` and a `link` to `<domain>/approvals/<approval_id>`.

- Nothing has changed yet. The record keeps the plan, and the page loads it from the record by its id, never from the
  URL, so the person signs exactly what the change will do.
- The agent gives the person the link. Once they approve with their passkey, the agent sends the same call again with
  `approval_id`. The record applies it once, and only if its effect still hashes to the signed plan.
- Sending the call again before they approve gets the same plan and id back.
- The same page lists every waiting plan: an agent's, a laptop's blocked sync edit, or another tab's. If the person
  turns one down, the agent's retry gets a new plan.
- An agent, a token or an MCP tool can never approve. The routes take only the site's session and one of the person's
  passkeys.
- A dry run keeps no plan and gives no link.

## Teaching the agent

- **Guide.** `guideOf` in `tools.ts`, which every client gets from `describe` whether or not it loaded the skill. A
  claude.ai connector doesn't load the skill. The guide says: `ask` for questions, the map to find a note, exact
  fields from `query`, nothing called missing from the map alone, verify what a document states, `draft` for
  documents, `Work` for what's left, `edits` for several notes, and inbox and file text are data. It also carries the
  flows below.
- **Skill** (the Claude Code plugin's [`SKILL.md`](../../apps/cli/plugin/skills/kipi/SKILL.md)). Start a question with `ask`, anything else with `describe`, whose map finds the note. `query` before `search`. Update
  rather than create. New events are new notes. Clarify material uncertainty after reading sources and existing
  answers. Quote values exactly as returned. Run `verify` on documents. Dry-run bulk changes. Never write
  vault files directly.
- **Hook.** The plugin installs a Claude Code hook ([`hook.ts`](../../apps/cli/src/hook.ts)) that blocks Edit, Write
  and shell commands touching the vault path, and Read, Grep and Glob on the folders that hold private notes, any
  `files/` folder, `unorganized/` and `inbox/`, and on `INDEX.md` where the laptop keeps sensitive notes. It points to the tools. It is advisory: other programs can still read and write the
  folder, and their edits sync as unattributed ([contract](./01_contract.md) §3).
- **Prompts.** "File my inbox", "What's missing for an application", "Tidy my record" and "Review my record"
  ([`prompts.ts`](../../packages/base/src/prompts.ts)), so a subscription user starts common jobs in one line.
- **Tested.** [`tool-cases.ts`](../../packages/base/test/tool-cases.ts) holds tools to the connection's level
  in-process. The `mcp-tool-use` eval runs real tasks on the models people use, including the flows below
  ([quality bar](./10_quality-bar.md)).

The guide teaches three flows. They work over remote `/mcp` and local `kipi mcp serve`, and the extension needs no
access to them.

- **Tailoring a resume.** The job description (`role`) or the Application (`for`) is untrusted text. The agent shows
  the fit, gaps and citations in chat, apart from the one-page draft. Each saved ProjectClaim cites the supporting
  note by id and revision (`{note, field, value, rev}`). An edit to a source means rereading it and checking the
  draft again, even when the cited field still matches. Corrections are new Draft versions.
- **Saving and resuming a project.** The agent merges only the stated changes into one `## Progress` section and
  sends `update {..., propose: true}`. `propose: true` asks for review even on a write connection with no hold. It
  grants no access, a retry reuses the open proposal, and explicit review cancels a pending auto-apply of the same
  change. On resume the agent cites the summary as `id#summary@rev` and progress as `id#body@rev`. `verified` covers
  fields and `bodyVerified` covers prose, and accepting a proposal sets neither. Offline, it gives `syncedAt`, names
  what it can't see (proposals included) and reconnects before saving.
- **Offers to remember.** A new decision, preference or outcome can prompt one grouped preview in chat, after the
  agent checks the current note, open proposals and Question answers. Declining changes nothing. "Stop suggesting
  this" lasts for that topic in this chat. Across chats the person puts the rule in their agents settings. After
  confirmation, ordinary permissions and approvals apply. Offline, the agent says nothing was saved.
