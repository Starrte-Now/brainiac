# Kipi

Your whole record, ready for every application.

Kipi keeps everything an application asks for (achievements, projects, papers, grades, test scores,
CVs, recommendation letters, IDs, profiles and links) as typed markdown notes with sources. It syncs live
to the site, phones and any laptop that keeps a local copy, and people manage it with the Claude they
already use (Claude Code, claude.ai, T3 Code) through MCP. Kipi runs no generative model, only text
extraction and search embeddings, and needs no API key.

- **Live**: the app at [app.keepkipi.com](https://app.keepkipi.com), the public site at
  [keepkipi.com](https://keepkipi.com).
  Every non-draft PR from this repo gets its own preview, linked in a comment on the PR.
- **Docs**: [`docs/`](docs/README.md): product, internals, operations. [The contract](docs/internals/01_contract.md)
  wins over everything else.
- **Tracker**: issues grouped by milestone (M0 record + sync, M1 retrieval + filing + trust,
  M2 applications, M3 hands-off) with an epic per milestone.
- **Stack**: Cloudflare Workers, Durable Objects (one per record, SQLite), R2 and Queues; Neon;
  Clerk for sign-in; deployed with [Alchemy](https://alchemy.run). TypeScript throughout.

## Develop

```sh
vp i              # install (Vite+ on pnpm 12) and git hooks
vp run doctor     # check your machine
vp check && vp test run && vp run typecheck
vp run dev        # local stack via Alchemy
```

See [`AGENTS.md`](AGENTS.md) for commands and rules, and [`CONTRIBUTING.md`](CONTRIBUTING.md) for the
workflow.

## Status

Live. Every push to `main` deploys to the URLs above once CI passes.
