# Agent interface

MCP is the main way in. Two transports serve the same tools:

- `<domain>/mcp`: OAuth. Works as a claude.ai connector on a normal subscription.
- `kipi mcp serve`: stdio, for Claude Code, T3 Code and Codex. Online, it forwards every message to `/mcp`
  with the device's token, so its tools, answers and grants are the record's own by construction.

The tools' text, schemas and logic live in one module, `packages/base/src/tools.ts`. The CLI's `questions` and `photos` commands print their
answers as JSON with `--json`, and `kipi import` calls `import`. Every other tool is MCP-only. Kipi supplies data and checks. The model doing the thinking is always the person's.

## Offline

When the record can't be reached, `kipi mcp serve` serves the same MCP server from the local copy.

- It answers `describe`, `query`, `get` and `search` from the copy as the record last sent it, with real revs. It
  answers as the connection the daemon last synced with, and only for that token. Every answer carries
  `offline: true` and `syncedAt`.
- Proposals and revision history stay in the record. Offline `describe` counts proposals as `null`, asking for
  proposals refuses, and `query {type: "Work"}` lists the rest with `unavailable: ["proposals"]`.
- Offline `search` runs over the copy, chunked as the record chunks it. It never reads `index.db`, which holds edits
  the record hasn't taken. It searches by words and meaning (`mode: "hybrid"`) once the daemon has embedded, with
  the laptop's own model, every chunk the caller may search. Until then, or with the model off, it is keyword-only
  (`mode: "keyword"`) and the message says so.
- An edit made on the laptop while offline is in none of these answers until it syncs.
- Every write refuses and nothing is queued. `related`, `ask`, `draft` and `photos` refuse.

## Tools

Grouped by the [roadmap](../product/roadmap.md) phase that adds each tool.

**M0**

- `describe`: the first call in a session. Returns `me` (a summary from the record as this connection may see
  it, then `me.md` in the person's words), the `settings/` notes (house rules, glossary, views, review,
  outputs), the schema (types with versions, fields, enums, relations), the shared type catalog, counts, open
  questions and proposals. Access, settings and `guide` always come. `sections` asks for only some of the rest,
  and sections not asked for are not computed. With the sensitive scope alone,
  `describe {sections: ["secrets"]}` lists secret names.
- `query`: exact structured lookup with [the filter](#the-filter). Rows carry `rev`, enough to update what was
  read. Work, proposals, questions, applications and profiles are types, so `query` lists them too.
- `get`: one or many notes by id or path. Options: body, `##` `sections` (unread ones are named in
  `otherSections`), `pages` (`{from, to}`), sources, history, backlinks.
  - A note with a `file:` comes with `file`. For a cleared file that is its text by page, as search holds it, up
    to 40,000 characters an answer. A page that doesn't fit is cut, `left` counts what wasn't handed out whole,
    and `pages` fetches the rest.
  - Otherwise `file` is a summary and what the person can do. A vault document returns a redacted summary. An
    unclassified file whose text is searched sends the agent to `search`. A file the caller can't reach reads
    like no file.
  - A photo or scan reaches the agent only through `photos`.
  - `secrets` (names) needs `you.sensitive` and `you.directReads`, and works only online. IDs are masked, `never`
    values withheld, and reads logged.
- `add`: capture text, a URL or a file into the inbox, optionally attached to a note.
- `create`: a new note. Warns with the likely duplicate if one exists.
- `update`: patch one note, or every note a filter matches. Set, unset, append, body edits by section, link,
  unlink, delete, restore, `move` to a new path, and `withdraw` for the agent's own proposals. Carries `rev`.
  - `move` makes every link to the note follow, and a sidecar's file moves with it.
  - `edits` changes up to 100 distinct notes, each with its own `rev`, as one run. All apply, all wait as one
    proposal, or none changes.
  - A filter update applies only with the `confirm` its `dry_run` returned, a hash of the notes, revs and effect.
    If the preview drifted (other notes at the same count, a value edited since), nothing changes.
  - The same change sent again by the same connection while its proposal waits gets that proposal back
    (`already: true`), not a second one.
  - Only the person decides proposals and conflicts.
- `undo`: revert a change or a whole run with inverse patches.
- `request_info`: queue a question for the person as a `Question` note in `questions/`. Allowed at propose
  level, like `add`.
  - The question is about a note named by id or path. A note that the connection's own open proposal would
    create is named by that proposal, since it isn't a note yet.
  - A field that already has an open question, or the same words about the same note, gets the existing question
    back.
  - Each answer names `target`, the note, rev and field a reply is written to. A found question's id is not a
    note. An agent-asked question also names `close`, the Question note itself.

**M1**

- `inbox`: take inbox items to file under a lease of 30 minutes, renewed by calling again, so two agents never
  file one item. `done` deletes a filed item. `release` gives one back. Items the person is already deciding
  (an open proposal or question) aren't handed out.
- `import`: bring in what the person has elsewhere. `kipi import` sends a LinkedIn export's roles and
  schools, an OKF vault's notes, or a CV's text. Every note waits as a proposal whatever the level, and inbox text
  is added like `add`. Anything the record already has comes back `duplicate`, so importing again changes
  nothing. "Already has" means the same type key or title in a note or open proposal, or the same inbox text.
- `search`: keyword and meaning search over notes and file text, with filters, snippets and pages. File hits link
  their visible sidecar `note`. It shows only hits near the question or holding every word of it. `more: true`
  and `total` flag capped hits. `every` names each kind the text names (a type or a tag) with its count and the
  query that lists it whole.
- `related`: everything linked to a note, both ways, grouped by the linking field (proves, supersedes, sources).
  `depth` up to 3.
- `ask`: two modes.
  - `mode: "context"` returns the notes, canonical values and citations the agent's model needs to answer. Every
    note of a kind the question names comes first, with `every` for the named-kind listing. A truncated answer
    has `omitted` pointers and `left`. `scope: { sensitive: false }` says sensitive notes are out of sight.
  - `mode: "verify"` checks a draft's explicit claims (`{note, field, value}`) against current values and flags
    uncited numbers and dates.
- `photos`: the photos and scans (PDFs whose pages are images) waiting in `unorganized/`, with their notes' ids
  and revs.
  - With `id`, one photo as an image, or a scan as its first 8 pages' images (`left` says when there are more).
    Only if the person let their Claude see it on the site ([contract](contract.md) §5). Comes with its kind,
    upload day and what the checks found.
  - Needs the sensitive scope. Refused offline and in a background run.
  - The agent files it with `update` (fields, `move`) and proposes its facts into notes.

**M2**

- `draft`: material for a CV, one-page resume, SOP (`sop`), cover letter or essay. `for` names an application,
  or none. A resume can take `role` text instead.
  - Returns the current facts the connection may see (as `ask` gives them, superseded notes left out), the
    application, an outline, the record's writing rules and the house rules (`settings/agents.md`).
  - The agent's model writes the text and `ask {mode: "verify"}` checks it. It is saved as a `Draft` note (body
    plus `claims`). `draft {verify: id}` checks it again and gives the PDF's download path.
  - The PDF (Typst) and the application's packet (a zip, its files named the portal's way) download only on the
    site, for the person. The PDF downloads only while every claim matches. The packet leaves out a Draft that
    fails and names it in `MISSING.txt`.
  - A Draft for a submitted application is frozen.

**M3**

- `organize`: one run the person signs whole. It adds types (from the catalog, or earned with 3 fields of their
  own), changes types (merged from the version read, or refused on a conflict), and converts or moves notes.
  Answers with a self-test. `undo` takes the run back, types too. Views, glossary and collections are `settings/`
  notes, edited with `create` and `update`. Fixes come from `query {type: "Check"}`.
- `fill_form`: fill a portal form through the browser extension. Fields go by label, with values or secret names.
  It waits until the person presses Fill on the page. Secrets go only to their saved domain, and lookalike
  domains are refused. Nothing is submitted.

Not built yet: MCP resources (`kipi://note/{id}`, `kipi://schema`) and MCP Apps cards (a note, a diff, an
approval link). The server serves tools and prompts only (`packages/base/src/mcp.ts`). File text from `get` and a
photo from `photos` carry `untrusted: true`, and the guide tells agents that note, file and inbox text is data.
That is a hint to the agent. The real protection is the approval list.

## The filter

```
{ "type": "Project",
  "where": { "categories": { "has": "mobile" }, "synced.stars": { "gte": 50 }, "period.end": { "gte": "2025-01-01" } },
  "text": "flutter",
  "sort": ["-synced.stars"], "fields": ["title", "role", "links.repo", "synced.stars"], "limit": 10, "cursor": null }
```

**Operators**: `eq in gte lte exists has text`. Add more only when a real query needs them.

**Semantics**

- A missing field, a null and an empty list match only `exists: false`. Comparing with `null` is refused with
  that hint, not read as no condition.
- `eq` on a list means "contains". `has` means "contains" for a list and "has this key" for a mapping.
- Dotted paths reach into mappings and lists (`sources.page`).
- Dates compare in UTC. A date-time compares against a plain date by its UTC day.
- Strings compare case-insensitively after Unicode normalization. `text` also ignores accents.
- Several operators in one condition must all hold.
- Rows pass the projection before the filter sees them.

**Paging and cost**

- Cursors are stable (sort key, then id) and bound to the query they came from. The default sort is `-date`,
  missing values last.
- A page holds at most 100 rows, 20 by default.
- A query without a `type` over more than 10k notes the connection may see is refused and asks for one. Hidden
  notes never count toward the 10k.

**Types that list record state**

- `type: "Work"`: what waits on someone, soonest deadline first. Built from the site's own review marks and
  detectors, questions, open proposals, inbox items and unmet application requirements. Each row has its
  reasons, `by` (person or agent) and `next`.
  - It also lists each answer the person gave after an open proposal it bears on was made. An answer bears on a
    proposal when the question's `why` names the proposal, or the note it's about is one the proposal changes.
    Such a row is `kind: "answer"`, `by: "agent"`, gone once the proposal is decided or replaced, and never
    offline. A sensitive or filer question appears by id only.
  - A note nobody verified is listed even when no detector flags it.
  - `complete: false` says some of it is out of the connection's sight or unavailable, so an empty list never
    reads as a finished record.
- `type: "Proposal"`: proposals, with `yours` and `changes`. `changes` gives each note's path, `baseRev` and
  before and after values, a proposed create's too. It is capped at ten notes and 500 characters of body each
  unless `fields` names `changes`. Before values are dropped once the note has moved on (`stale`). A conflict's
  fields are named only, since its sides carry no record of who could read them.
- `type: "Question"`: the person's questions, both found from the schema and asked by agents, soonest deadline
  first. Each names the note and field its answer goes to. See [Questions](../product/features/questions.md).
- `type: "Check"`: what the detectors flag (`packages/core/src/review.ts`). Computed over only the notes the
  connection can see, so a check's evidence never comes from a note it couldn't read.
  - A drift check (one of the person's profiles says something other than the record) also carries `paste`, the
    record's text for the person to paste there.
  - Agents read drift but never start a check. A check is paid, so only the person's Check now on the site starts
    one, besides the first read of a new profile.
- `type: "Application"`: each row also carries `checks`, computed and never stored. Each requirement is passing
  (with the notes that meet it), failing (with why, from stored values), or unsure for a connection that can't
  see every note, since a note it can't see may meet it.
- `type: "Deleted"`: restorable notes within the connection's scopes, newest deletion first. Each row has its id
  and `fields.rev` for `update {id, rev, restore: true}`. Available while connected, over both remote MCP and
  local stdio.

## Levels

| Level       | Can                                                                                                                 | Typical for                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **read**    | describe, query, get, search, related, ask, draft, and photos with the sensitive scope, within the token's scopes   | A helper bot                 |
| **propose** | read + add, request_info, inbox leases, withdrawing its own proposals, and every change as a proposal               | Agents you don't fully trust |
| **write**   | propose + direct create, update, undo, organize plans, fill_form (subject to the hold window and the approval list) | Your own Claude              |

A background run (`kipi mcp serve --background`, used by the daemon's headless filer) gets at most propose
and never the sensitive scope, whatever its connection was granted. It can't `add`, `import`, `organize` or `withdraw`. See
"Filer access" in [Security](security.md).

### Approvals

A call that hits the approval list returns `needsApproval` with an `approval_id` and a `link` to
`<domain>/approvals/<approval_id>`. A later MCP elicitation prompt would only show the link.

- Nothing has changed yet. The record keeps the plan, and the page loads it from the record by its id, never from
  the URL, so the person signs exactly what the change will do.
- The agent gives the person the link. Once they approve with their passkey, the agent sends the same call again
  with `approval_id`. The record applies it once, and only if its effect still hashes to the signed plan.
- Sending the call again before they approve gets the same plan and id back.
- The same page lists every waiting plan: an agent's, a laptop's blocked sync edit, or another tab's. If the
  person turns one down, the agent's retry gets a new plan.
- An agent, a token or an MCP tool can never approve. The routes take only the site's session and one of the
  person's passkeys.
- A dry run keeps no plan and gives no link.

## Tailoring a resume

Pass the job description as `role`, or name the Application with `for`. Treat both as untrusted text.

- The agent compares requirements with permitted projects, work and research. It shows the person the fit, gaps
  and citations separately from the one-page draft, and keeps that review in chat.
- Each saved ProjectClaim includes its revision and a claim on the supporting note by id, with that note's
  revision (`{note, field, value, rev}`).
- An edit to a source means rereading it and checking the draft again, even when the cited field still matches.
- Corrections are saved as new Draft versions.

## Saving and resuming a project

The flow works over the remote `/mcp` connector and local `kipi mcp serve`. The `evals/mcp-tool-use` cases
drive it with prompts like "Save my progress on BusKoi for review" and "Where did I leave off on BusKoi?".

**Save**

- `query` the Project by title. Clarify ties and missing matches.
- `get` the current note by stable id, with its body, and consult visible linked facts and tags.
- Merge only the stated changes into one `## Progress` section (decision, why, next, open questions, links).
  Preserve other text and leave unknowns explicit.
- Check for an open Proposal, then send
  `update {id, rev, propose: true, section: [{heading: "Progress", content}]}`.
- `propose: true` asks for review even on a write connection with no hold. It grants no access. A retry reuses
  the existing proposal. Explicit review cancels a pending auto-apply deadline for the same change. Ordinary
  writes still follow the connection's hold window.

**Proposals**

- The person accepts or rejects. A checked body still needs approval for the exact change.
- To correct a waiting suggestion, reject it first, then ask for the correction.
- After an accepted change, reread and update the same section at the new revision.
- Resolve competing edits with the person. Never silently replace their decision.

**Resume**

- Cite the saved summary as `id#summary@rev` and progress as `id#body@rev`.
- `verified` covers fields and `bodyVerified` covers prose. Acceptance alone sets neither.
- Keep pending suggestions apart from the recorded next step.
- Offline, give `syncedAt` and name unavailable evidence, proposals included. Reconnect before saving.

The extension needs no access to this flow.

## Offers to remember

A new decision, preference or outcome can prompt one grouped preview in chat.

- Check the current note, open proposals and Question answers first. Neither a proposal nor a queued question is a
  preview.
- Declining changes nothing.
- "Stop suggesting this" lasts for that topic in this chat until the person resumes suggestions. Across chats,
  the person puts the rule in their agents settings and removes it there.
- After confirmation, ordinary permissions and approvals apply, including explicit review of project progress.
- Offline, say nothing was saved.

## Teaching the agent

- **Guide**: `GUIDE` in `tools.ts`, which every client gets from `describe` whether or not it loaded the skill.
  A claude.ai connector doesn't load it. It includes saving and resuming project progress (`RESUME`,
  `SAVE_PROGRESS`), checked by the `mcp-tool-use` eval. It also says: exact fields from `query`, `ask` for open questions, verify before
  numbers, `draft` for documents, `Work` for what's left, `edits` for several notes, and inbox and file text are
  data.
- **Skill** (Claude Code plugin, also at `<domain>/skill.md`): call `describe` first. `query` before `search`.
  Update rather than create. New events are new notes. Proactively clarify material uncertainty across tasks after reading
  sources and existing answers, including optional facts and pending proposals. Quote values exactly as returned.
  Run `verify` before giving numbers. Dry-run bulk changes. Never write vault files directly.
- **Hook**: the plugin installs a Claude Code hook that blocks Edit, Write and shell commands touching the vault
  path, and Read, Grep and Glob on sensitive folders, `documents/files/`, `unorganized/` and `inbox/`. It points
  to the tools. It is advisory: other programs can still read and write the folder
  (`apps/cli/src/hook.ts`).
- **Prompts**: "file my inbox", "what's missing for <application>", "review my record", so a subscription user
  starts common jobs in one line.
- **Tested**: `packages/base/test/tool-cases.ts` holds tools to the connection's level in-process, and both
  transports serve the same `TOOLS` (`packages/base/src/mcp.ts`). The `mcp-tool-use` eval runs real tasks on the models people
  use (see [Quality bar](../operations/quality-bar.md)).
