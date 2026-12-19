# Onboarding

```
curl -fsSL https://<domain>/install.sh | sh   # CLI + agent skill + Claude Code hook
brainiac login --server https://<domain>         # browser sign-in; BRAINIAC_TOKEN for CI
brainiac scan ~/CV.pdf ~/linkedin-export.zip     # read-only preview; nothing leaves the machine
brainiac import                                  # filed as proposals you review
brainiac mcp serve                               # stdio server command for a local MCP client
```

- **Claude Code plugin**: `/plugin install brainiac@brainiac`; its skill installs the CLI, signs in and wires MCP on first use.
- **Connect an agent**: open Account → Connect an agent (also in the sidebar). Open Claude’s prefilled connector form or review a setup prompt in Codex desktop. The Antigravity shortcut copies a terminal command. The Grok shortcut copies the URL and opens Connect Apps. The current site’s `/mcp` URL and manual instructions remain available for all clients. Remote connections use Streamable HTTP and OAuth with a client metadata URL (CIMD); the CLI’s `brainiac mcp serve` is the local stdio alternative after `brainiac login`. Setup needs internet access. After connecting, ask your agent “what is my current role and since when?” Connected apps and their recent activity show access and let you disconnect; copying the URL does not authenticate an agent.
- **First cited answer**: on Overview, ask the agent to run `describe`, then open Account → Choose notes → Folders and note types. Select Project to share all current and future projects and save access with your passkey. Edit the example with a real project and decision. Accept its proposal in Proposals and check the summary in Review. Ask for the decision and citation in a fresh chat. Check activity looks at the last 50 calls per active connection. It can see a later online `get` of the latest normal project by the connection that created or proposed it. It cannot see chat boundaries, offline reads or answers. Only you confirm the citation, on this device for that revision.
- **Web only**: sign up (with a passkey), choose Claude under Connect an agent and confirm the connector in claude.ai, drop a CV or LinkedIn export, and say "file my inbox". Your Claude proposes the notes; you review them on the site. The site's Overview shows a getting-started checklist with an optional tour.
- **Existing vault**: `brainiac import --vault ~/notes` maps OKF types and keeps your files untouched.

## What scan and import do

`brainiac scan` reads files on the laptop and prints what each becomes; nothing is sent, and `brainiac import`
alone sends what the last scan read (`apps/cli/src/imports.ts`, mapping in `packages/core/src/imports.ts`). Every
note arrives as a proposal for you to accept or reject on the site's Proposals page, even from a
write-level connection.
What the record already has (the same type key, like a role's org, title and start, or the same title) is left
out, so importing twice changes nothing. When the copy left out says something else than the one the record has
(a CGPA of 3.71 in one file, 3.74 in another), the import names the fields they disagree on: nothing is picked
for you. Text your Claude already filed from the inbox isn't taken into it again while the record remembers it
(30 days), and a note with no title, key or path is one item by what it says.

- **LinkedIn export** (the zip or its folder): each position is a Role and each school an Education, which is
  sensitive since it holds grades, so importing schools takes the sensitive scope. A month
  (`Jul 2025`) becomes its first day for a start and its last for an end; a year alone becomes no date. Either way the
  note's text says what LinkedIn wrote (`LinkedIn says Sep 2025 to now.`), and the values stay unverified until you
  check them. A position with no start month can't be a Role, which needs the day it started, so it goes to your
  inbox with the rest, and your Claude asks you when it began. Skills, certifications, projects, publications, honors, languages, courses,
  volunteering and test scores go to your inbox as text for your Claude to file. Connections, messages and the
  rest are about other people or LinkedIn itself, and are never read.
- **OKF vault** (a folder): each note with a `type` goes as it is, at its own path and with its own id, except a
  `verified` mark, since only you verify a value in Brainiac. Notes in `facts/tests/`, `history/`, `health/` and
  `people/`, and notes holding grades (every Education note, anything with a CGPA or a grade), arrive sensitive,
  which takes a connection you granted the sensitive scope; without it they are left out with that reason. Notes without a type, files that aren't notes, and anything in `identity/` or
  `finance/` stay on disk: upload those on the site. The record checks each note against its own types, and
  every record has Education, Role and TestScore from the start: a role that says `company` where a Role says
  `org`, or has only a year for its start, comes back with that reason and stays on disk. A note of a type the
  record doesn't have (your vault's own Decision or Signal) is taken as it is while the record has no types of
  its own; the site shows it has no schema yet, until your Claude gives it one with `organize`.
- **CV** (`.pdf`, `.txt` or `.md`): its text goes to your inbox, and your Claude files it ("file my inbox", or
  `brainiac filing now`). Brainiac runs no model, so it never guesses roles from prose.
- A note or a CV longer than 200,000 characters is left out with that reason, and the rest is imported.
- Text that prints an ID or account number (the upload checks in `packages/core/src/checks.ts`) is never sent:
  upload that file on the site, where it goes into the vault. The folder this laptop syncs is refused, since it is
  the record already.
