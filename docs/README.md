# Kipi docs

## Using Kipi

New to Kipi? Start with the **[User Guide and index](user/README.md)** for how Kipi works, what you need, and
every feature guide.

### Essentials

- [Install Kipi](user/install.md) · [Connect an agent](user/connect-an-agent.md) · [Import your record](user/import.md)
- [Overview and review](user/review.md) · [Questions](user/questions.md) · [Viewing and editing notes](user/viewer.md)
- [Local copy and offline use](user/local-copy.md) · [CLI reference (`kipi`)](user/cli.md)

### Your record

- [Applications](user/applications.md) · [Projects](user/projects.md) · [Papers](user/papers.md)
- [Profiles and drift checks](user/profiles.md) · [Saved links](user/links.md) · [Customization](user/customization.md)

### Privacy and account

- [Privacy and approvals](user/privacy.md) · [Backup and export](user/backup.md) · [Browser extension](user/extension.md) · [Pricing and plans](user/pricing.md)

---

## Working on Kipi

Start with the [development runbook](operations/00_development.md) and [The contract](internals/01_contract.md).
When any other page seems to disagree, the contract wins.

### Internals (in reading order)

- [00 · Glossary](internals/00_glossary.md)
- [01 · The contract](internals/01_contract.md)
- [02 · Architecture](internals/02_architecture.md)
- [03 · Record format](internals/03_record-format.md)
- [04 · Sync engine](internals/04_sync-engine.md)
- [05 · Retrieval](internals/05_retrieval.md)
- [06 · Agent interface](internals/06_agent-interface.md)
- [07 · Security and privacy](internals/07_security.md)
- [08 · Connectors](internals/08_connectors.md)
- [09 · Search telemetry](internals/09_search-telemetry.md)
- [10 · Quality bar](internals/10_quality-bar.md)

### Runbooks

- [00 · Development](operations/00_development.md)
- [01 · Services](operations/01_services.md)
- [02 · Observability](operations/02_observability.md)
- [03 · Exports](operations/03_exports.md)

Plans and open decisions live in GitHub issues and milestones, not here.

## Writing docs

Most code changes need no doc change. Agents can read the code.

- `docs/internals/` holds architectural decisions and their reasons, constraints that span components, and traps
  that are hard to discover from the source. Before adding a paragraph, ask what a maintainer would get wrong
  without it. If reading the code answers the question, leave it out.
- Don't document every feature, enumerate fields, methods, constants, timeouts or migration numbers, narrate
  control flow, keep file catalogs, or append PR summaries. Types, tests and code already record the
  implementation. The glossary defines shared words; it is not a feature index.
- A local reason the code can't show goes in a short comment beside it. Link to source instead of copying it.
- Say "the record", "the server", "the shared database" and "file storage", as the glossary defines them.
  [Architecture](internals/02_architecture.md) is the one page that maps those words to today's providers.
- When a documented decision changes, rewrite or remove the old text. A new internal page needs a distinct,
  durable reason to exist.
- `docs/user/` helps people do things in the shipped product's voice: what a feature does, how to start, and
  what is surprising. No implementation details, contributor tooling or unshipped plans.
- `docs/operations/` holds maintainer setup and debugging runbooks.
- Plain words, no em dashes. `scripts/docs-refs.test.ts` checks every link, path and `kipi` command, and that
  this index lists every page.
