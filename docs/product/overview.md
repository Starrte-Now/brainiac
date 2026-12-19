# Overview

Kipi keeps everything an application asks for in one place: achievements, projects, papers, grades, test
scores, CVs, recommendation letters, IDs, profiles and links. Each is a typed markdown note with sources. The
record syncs live to the site, the phone and any laptop that keeps a local copy, and works fully with or without
anything on disk. People work on it with the Claude they already pay for (Claude Code, claude.ai, T3 Code)
through MCP or a thin CLI, with no API key. Agents can request fills by name, but reading saved values takes
your separate approval.

## Who it's for

Anyone who keeps retyping the same life into forms. Each job below is one "application" in Kipi: a target
with a checklist of requirements. Kipi matches each requirement to existing facts and files before asking for
anything new.

| Job                            | What Kipi pulls together                                                                 | What it watches                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| University or school admission | Transcripts, grades, test scores, SOP drafts from facts, activity lists, awards, letters | Deadlines, missing letters, score validity                 |
| Study abroad and visas         | Passport, offer letter, proof of funds, IELTS or TOEFL, travel history                   | Passport and score expiry, documents each country requires |
| Scholarships and PhDs          | Papers with author position, research projects, referees, an academic CV                 | Funding deadlines, referee follow-ups                      |
| Job search                     | Roles, projects with metrics and repos, skills, a resume per job, cover letters          | Pipeline status, an out-of-date LinkedIn, follow-ups       |

## Name

Kipi (formerly Brainiac) is built in the open at `arkieforge/brainiac`. The CLI is `kipi` and the MCP tools
are `mcp__kipi__*`. The public site is `keepkipi.com` and the app `app.keepkipi.com`. Every stage has its own
host, so the docs write `<domain>` for the app's, as in `<domain>/mcp`.

## What makes it different

- **Typed facts with proof.** Memory products store loose snippets. Kipi's front-matter is validated data,
  with sources tied to the exact fields they prove. "Is my CGPA 3.71 or 3.74?" has one answer and a page to show
  for it.
- **Your Claude does the work.** Filing, organizing, drafting and answering run in your Claude, on your
  subscription. Kipi supplies the record, the tools and the checks. Risky changes need an approval only you
  can give, tied to that exact change.
- **Exact and honest.** Numbers and dates come straight from stored fields. Every answer can be checked against
  the record, and values nobody verified are labeled unverified. Profiles elsewhere (LinkedIn, X, Google
  Scholar) are checked for drift, and GitHub repos stay in sync.

## Two modes, every feature in each

The mode decides only whether a laptop keeps a working copy. Tool names, answers and rules are the same in both,
and `kipi daemon install --vault <dir>` keeps a local copy. `kipi daemon uninstall` stops the daemon and removes
its service. The folder, the CLI's config and sign-in, and offline reads of the last synced copy stay until you
delete them.

- **Cloud** is the full product, with nothing on disk and no install: site, remote MCP, thin CLI, API and browser
  extension.
- **Local copy** is an option on top, for privacy and offline use. It is an Obsidian-compatible folder of normal
  notes. Sensitive notes are kept only on a device you choose. Not built yet: files on disk and local-only notes.

Inbox items wait safely until an agent files them. Not built yet: the site showing how many inbox items wait for
your Claude.
Background filing takes normal items only. Sensitive and unclassified items wait for a session you're in.

### Feature parity

| Feature                      | Cloud (nothing on disk)                                                                                                                                                                                 | Local copy                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Capture (tell, files, links) | Site drop zone, MCP `add`, `kipi import`. Not built yet: phone share and email-in                                                                                                                       | Same, plus the `inbox/` folder                                                              |
| Filing                       | Your Claude through the connector ("file my inbox")                                                                                                                                                     | Headless Claude Code the daemon starts on your subscription, or any agent through the tools |
| Editing                      | Site editor (schema form, markdown source with live preview), live                                                                                                                                      | Any editor or Obsidian, live                                                                |
| query, search, related, ask  | In the DO: FTS5, vectors and graph                                                                                                                                                                      | Local SQLite with the same code (below)                                                     |
| File text                    | Extracted at ingest (below)                                                                                                                                                                             | Cloud extraction for synced files, pdf.js for local-only files (below)                      |
| Agents                       | Remote MCP `<domain>/mcp` (OAuth)                                                                                                                                                                       | `kipi mcp serve` (stdio)                                                                    |
| Review, questions, approvals | Site and phone                                                                                                                                                                                          | Same. `kipi questions` lists questions, and review and approvals are on the site            |
| Applications, CVs, packets   | Built in the cloud, PDFs through Typst                                                                                                                                                                  | Same. PDFs and packets download from the site, online only                                  |
| Secrets                      | Cloud vault. Form fill uses values by name. An agent reads a value only with the sensitive scope and a separately approved direct-reads grant, identity numbers masked (`packages/base/src/secrets.ts`) | Same vault, never written to disk                                                           |
| Offline                      | No (the one gap)                                                                                                                                                                                        | Yes                                                                                         |

**Search on a local copy** runs the same code on local SQLite over the notes the device holds. Online, it
forwards sensitive notes the device doesn't hold to the DO. Offline, it ranks by meaning with EmbeddingGemma on
the laptop once the laptop's notes are embedded. Before that, or with `kipi search --offline-model off`,
offline search is keyword-only and says so.

**File text** in the cloud is extracted at ingest with Workers AI `toMarkdown`. Photos and scans are read only by
OCR for the vault's checks, and your Claude files the photos and scans you let it see. On a local copy, synced
files use the cloud extraction, local-only files use the bundled pdf.js text, and your Claude reads the rest.
