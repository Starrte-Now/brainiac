# Onboarding

```
# Not built yet: curl -fsSL https://<domain>/install.sh | sh   (CLI + agent skill + Claude Code hook)
# Today apps/cli's build script (bun build --compile) makes the kipi binary.
kipi login --server https://<domain>         # browser sign-in; KIPI_TOKEN for CI
kipi scan ~/CV.pdf ~/linkedin-export.zip     # read-only preview; nothing leaves the machine
kipi import                                  # filed as proposals you review
kipi mcp serve                               # stdio server command for a local MCP client
```

- **Claude Code plugin**: `/plugin install kipi@kipi` adds the skill and a hook that keeps Claude Code
  off the vault files (`apps/cli/plugin/`). It doesn't install the CLI or connect MCP: do that first (`kipi login`,
  then the remote URL or `kipi mcp serve`).
- **Web only**: sign up with a passkey, choose Claude under Connect an agent, and confirm the connector in
  claude.ai. Drop a CV or LinkedIn export and say "file my inbox". Your Claude proposes the notes and you review
  them on the site. The site's Overview shows a getting-started checklist with an optional tour.
- **Existing vault**: `kipi import --vault ~/notes` maps OKF types and leaves your files untouched.

## Connect an agent

Open Account, then Connect an agent (also in the sidebar). Setup needs internet access.

- Claude opens its prefilled connector form. Codex desktop shows a setup prompt to review.
- The Antigravity shortcut copies a terminal command. The Grok shortcut copies the URL and opens Connect Apps.
- Every client can use the current site's `/mcp` URL with the manual instructions. Copying the URL does not
  authenticate an agent.
- Remote connections use Streamable HTTP and OAuth with a client metadata URL (CIMD). After `kipi login`, the
  CLI's `kipi mcp serve` is the local stdio alternative.

After connecting, ask your agent "what is my current role and since when?" Connected apps show each connection's
access and recent activity, and let you disconnect.

## First cited answer

1. On Overview, ask the agent to run `describe`.
2. Open Account, then Choose notes, then Folders and note types. Select Project to share all current and future
   projects, and save the access with your passkey.
3. Edit the example with a real project and decision.
4. Accept its proposal in Proposals, and check the summary in Review.
5. In a fresh chat, ask for the decision and its citation.

Check activity looks at the last 50 calls per active connection. It can see a later online `get` of the latest
normal project by the connection that created or proposed it. It cannot see chat boundaries, offline reads or
answers. Only you confirm the citation, on this device, for that revision.

## What scan and import do

`kipi scan` reads files on the laptop and prints what each becomes. Nothing is sent. `kipi import` alone
sends what the last scan read (`apps/cli/src/imports.ts`, mapping in `packages/core/src/imports.ts`). Every note
arrives as a proposal to accept or reject on the site's Proposals page, even from a write-level connection.

What the record already has is left out: the same type key (like a role's org, title and start) or the same
title. Importing twice changes nothing. When a left-out copy disagrees with the record (a CGPA of 3.71 in one
file, 3.74 in another), the import names the fields that differ and picks nothing for you. Text your Claude
already filed from the inbox isn't taken in again while the record remembers it (30 days). A note with no title,
key or path is matched by its text.

- **LinkedIn export** (the zip or its folder):
  - Each position becomes a Role and each school an Education. Education is sensitive because it holds grades,
    so importing schools takes the sensitive scope.
  - A month (`Jul 2025`) becomes its first day for a start and its last day for an end. A year alone becomes no
    date. Either way the note's text says what LinkedIn wrote (`LinkedIn says Sep 2025 to now.`), and the values
    stay unverified until you check them.
  - A Role needs the day it started, so a position with no start month goes to your inbox, and your Claude asks
    you when it began.
  - Skills, certifications, projects, publications, honors, languages, courses, volunteering and test scores go
    to your inbox as text for your Claude to file.
  - Connections, messages and the rest are about other people or LinkedIn itself, and are never read.
- **OKF vault** (a folder):
  - Each note with a `type` goes as it is, at its own path with its own id, minus any `verified` mark. Only you
    verify a value in Kipi.
  - Notes in the manifest's sensitive areas, and notes holding grades (every Education
    note, anything with a CGPA or a grade), arrive sensitive. They need a connection with the sensitive scope.
    Without it they are left out with that reason.
  - Notes without a type, files that aren't notes, and anything in `identity/` or `finance/` stay on disk.
    Upload those on the site.
  - The record checks each note against its own types. Every record has Education, Role and TestScore from the
    start. A role that says `company` where a Role says `org`, or has only a year for its start, comes back with
    that reason and stays on disk.
  - While the record has no types of its own, a note of a type it doesn't have (your vault's Decision or Signal)
    is taken as it is. The site shows it has no schema until your Claude gives it one with `organize`.
- **CV** (`.pdf`, `.txt` or `.md`): its text goes to your inbox, and your Claude files it ("file my inbox", or
  `kipi filing now`). Kipi runs no model, so it never guesses roles from prose.
- A note or CV longer than 200,000 characters is left out with that reason. The rest is imported.
- Text that prints an ID or account number (the upload checks in `packages/core/src/checks.ts`) is never sent.
  Upload that file on the site, where it goes into the vault.
- The folder this laptop syncs is refused, since it is already the record.
