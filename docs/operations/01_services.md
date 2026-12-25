# Services

Buy what isn't the product, pay per use, and add a service only when the feature that needs it is being built.
People bring their own Claude, so there is no model bill and no Anthropic account.

## Tier 1: what Kipi runs on

- **Cloudflare** (Workers Paid): Workers, Durable Objects, R2, Queues, Workers AI (`toMarkdown`, embeddings),
  Images, Browser Rendering, Email Service, Workers Logs and Analytics Engine. Almost the whole backend is on one
  bill.
- **Neon**: accounts and the base registry. It scales to zero, with a branch per stage.
- **Clerk**: sign-up, email and older-passkey sign-in, sessions, and the OAuth server for MCP clients. The server
  verifies Kipi passkeys for sign-in and approvals itself. Clerk bills per active user, where self-hosted Better
  Auth cost nothing.
- **Polar**: payments as merchant of record. It handles tax in every country for a global student audience, for a
  percentage and no fixed fee.
- **Cloudflare Email Service**: reminders and the weekly questions email, sent through the server's own binding.
  Sign-in codes are Clerk's.
- **treg**: all paid third-party data (tier 2). One key, per-call prices, providers ranked by measured success,
  and credentials kept server-side.
- **GitHub App**: projects from repos, and webhooks. Free. It is the most important connector, so Kipi talks to
  GitHub directly.

## Tier 2: through treg instead of separate vendors

| Kipi job                                                          | treg capability                                               | Price per call (catalog, 2026-11-14) |
| ----------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------ |
| Drift check of your own LinkedIn (public profile, started by you) | `linkedin.user.profile` (9 providers, 99.7% measured success) | ~$0.001                              |
| Drift check of X bio and links                                    | `x.user.profile`                                              | ~$0.0002                             |
| Check the Google Scholar listing of your papers                   | `google.serp.scholar` (Serper, one search per paper title)    | $0.001                               |
| Save a link as clean text                                         | `web.extract` (15 providers)                                  | ~$0.004                              |
| Not built yet: company details on a Role (domain, logo)           | `companies.enrich`                                            | from free                            |

- A profile's answer stands for a day, and a link's text and snapshot, once read, are reused until the address
  changes.
- Kipi never builds a profile of anyone but the user.
- Not built yet: recording each call's cost against the record's usage.
- treg has no background-removal tool yet, which matters only when photos ship.

## Tier 3: only when a feature or an eval needs it

| Service                 | Add when                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Reducto** (or Extend) | The `filing` eval shows Kipi's own two readings (`toMarkdown`, then `apps/reader` for the rows) plus the user's Claude reading page images still misses transcript values |
| **Nango**               | More than about 3 OAuth connectors beyond GitHub and ORCID                                                                                                                |
| **Browserbase**         | Hosted form filling for cloud-only users (the extension covers it first)                                                                                                  |
| **Sentry** (free tier)  | The CLI has outside users and needs crash reports                                                                                                                         |

## Not used, on purpose

- **Paid eval and tracing platforms** (Braintrust, Langfuse). In-repo evals and Cloudflare's built-in logs cover
  it.
- **Memory products** (Mem0, Supermemory, Zep). Kipi is the memory.
- **Agent action hubs** (Composio, Klavis, Pipedream). Claude already connects to Gmail, Calendar and Drive. Kipi
  is one more connector.
- **Session replay**, on a site holding passports and transcripts.
- **A second sync engine** (Convex, Zero, Neon Realtime) beside the Durable Object layer.

## Costs

Kipi pays only for deterministic infrastructure: storage, sync, search, document-to-text and embeddings. The
target, still to confirm with real usage, is well under $0.25 of infrastructure per active user per month for a
typical record (a few hundred notes, a few dozen files).

- **No paid eval or observability SaaS.** Evals write JSONL rows plus a summary in the repo. Workers Logs holds
  logs and traces and Analytics Engine holds metrics, both in Workers Paid.
- **One platform.** Cloudflare covers compute, storage, queues, document-to-text, embeddings and email sending.
  Neon holds only shared account data.
- **Pay once per file.** Extraction and embeddings are keyed by sha256 plus pipeline version, so re-uploads and
  moves cost nothing.
- **Idle costs nothing.** Durable Objects hibernate with sockets open, Neon scales to zero, and R2 has no egress
  fees.
- **Paid data per call.** treg is called only when the user triggers it, and its answers are cached.
- Not measured yet: cost per job. Analytics Engine's `usage` dataset counts tool calls and upload bytes per
  record, not cost.
