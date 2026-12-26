---
# Publishes this page at <domain>/docs.
slug: index
---

# Kipi User Guide

Welcome to Kipi. This guide explains how Kipi works, what you need before starting, what to expect, and where to find documentation for every feature.

## How Kipi works

Kipi keeps everything an application asks for in one record: achievements, projects, papers, grades, test scores, CVs, recommendation letters, IDs, profiles, and links. Each item is a typed markdown note with its sources. Your Claude (or any agent that speaks MCP) reads and edits the record through Kipi's tools, and you review what it changes on the **site** (desktop and phone browsers). A **laptop** keeps a copy in sync through the `kipi` CLI, and the **browser extension** fills forms.

Kipi runs no generative model. Filing, answering, drafting, and organizing run in your own agent on your own subscription. Kipi only runs models that read files and index text for search.

### Core concepts

- **Record**: Your notes and files, in one place that belongs to you alone. Every edit reaches your other tabs, your phone, and any laptop copy live.
- **Note**: One markdown file with typed fields (a Role has an org, a title, and a start date) and a body. A **type** is the set of fields a kind of note has.
- **Connection**: One agent's or one laptop's access to your record. Each connection has a level (read, propose, or write) and sees only the notes you choose for it.
- **Proposal**: A change waiting for you. You accept or reject it in **Needs you**. Imports and new agents always propose.
- **Approval**: A passkey check from you, tied to one exact change. Risky changes, such as altering a value you checked or deleting many notes, wait for it. No agent can approve.
- **Verified**: A value you checked yourself. Values nobody checked show as unverified everywhere, including in your agent's answers.
- **Local copy**: An optional folder on your laptop that a background daemon keeps in sync. It works offline and opens in any editor, including Obsidian.

## Prerequisites and expectations

- **Bring your own agent**: Kipi needs no API key. Use Claude (web, desktop, or phone), Claude Code, Codex, Antigravity, Grok, T3 Code, or any client that supports remote MCP with OAuth.
- **A passkey**: You sign in and approve changes with a Kipi passkey. Your first approval creates one if you don't have one yet.
- **Cloud is the full product**: The site and remote MCP need nothing installed. A local copy is optional, for offline use and editing in your own tools.
- **Your agent proposes, you decide**: A new agent sees no notes until you choose some, and every change it makes waits for you to accept it.
- **Sensitive data stays guarded**: Grades, IDs, health, and money are sensitive, and you can mark any other note sensitive. No agent sees them unless you grant it access with your passkey.
- **Facts come from fields**: Numbers and dates in answers come straight from stored values. When something is missing or unclear, Kipi asks you instead of guessing.

## Quickstart

1. **Sign up** on the site.
2. **Connect your agent** in **Account → Connect an agent** ([Connect an agent](./connect-an-agent.md)).
3. **Bring in what you have**: upload a CV on the site for an agent with sensitive access to file, or run `kipi scan` and `kipi import` on a laptop for a LinkedIn export, an OKF vault, or a CV ([Import your record](./import.md)).
4. **Review** the proposals your agent made, then check the values that matter in **Needs you** ([Needs you, Home and review](./review.md)).
5. **Optional: keep a local copy** with `kipi daemon install` ([Local copy and offline use](./local-copy.md)).

---

## Documentation index

### Getting started

- [Install Kipi](./install.md): The `kipi` CLI, the Claude Code plugin, laptop sign-in, and starting on the web only.
- [Connect an agent](./connect-an-agent.md): Claude, Claude Code, Codex, Antigravity, Grok, local stdio, levels, selected notes, sensitive access, disconnecting, and a first cited answer.
- [Import your record](./import.md): Scanning and importing a LinkedIn export, an OKF vault, or a CV, and uploading files on the site.
- [Pricing and plans](./pricing.md): Free and Pro, note and file limits, and billing.

### Everyday workflow

- [Viewing and editing notes](./viewer.md): The note pane, fields, body editing, and file previews.
- [Needs you, Home and review](./review.md): What needs you, your record's marks, checking items, and competing decisions.
- [Questions](./questions.md): Where questions come from, answering them, and how many you get.
- [Companies](./companies.md): A shared record for a company, inviting people, roles, and filling in forms for it.
- [Customization](./customization.md): Settings notes, the glossary, organizing your record, and undoing a run.

### Applications and evidence

- [Applications](./applications.md): The tracker, requirements, drafts and CVs, documents and expiry, packets, and letters.
- [Projects](./projects.md): Projects, your personal contributions, and the GitHub connection.
- [Diary](./diary.md): your own words when you want them, and what you build, logged from git on your laptop
- [Papers](./papers.md): Papers, DOIs, and ORCID.
- [Profiles and drift checks](./profiles.md): Your profiles elsewhere and checking them for drift.
- [Saved links](./links.md): Saving links and page snapshots.

### Laptop, extension, and privacy

- [Local copy and offline use](./local-copy.md): Cloud and local copy, the daemon, offline answers, background filing, sync safeguards, and feature parity.
- [Browser extension](./extension.md): Filling portal forms, the secrets vault, and fill policies.
- [Privacy and approvals](./privacy.md): Privacy classes, sensitive notes, passkey approvals, retention, export and deletion, and "Help improve search".
- [CLI reference (`kipi`)](./cli.md): Every `kipi` command.
