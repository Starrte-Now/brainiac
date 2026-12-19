# Services

Buy what isn't the product, pay per use, and add a service only when the feature that needs it is being built.
People bring their own Claude, so there is no model bill and no Anthropic account.

## Tier 1: what the MVP runs on

- **Cloudflare** (Workers Paid): Worker, Durable Objects, R2, Queues, Workers AI (`toMarkdown`,
  embeddings), Images, Browser Rendering, Email Service (sending), Workers Logs, Analytics Engine. Almost the whole backend on
  one bill. Idle costs nothing. No R2 egress fees.
- **Neon**: accounts and the base registry. Scales to zero, with a branch per preview stage.
- **Clerk**: sign-up, email and older-passkey sign-in, sessions, and the OAuth server for MCP clients. The Worker
  verifies Kipi passkeys for sign-in and approvals. The maintainer chose Clerk in December 2026 over self-hosted
  Better Auth, which cost $0 and kept approvals as passkey signatures over the change. Clerk bills per active user
  and gives that up. Its other costs are in [Security, "Auth"](../internals/security.md#auth).
- **Polar**: payments as merchant of record. Handles tax in every country for a global student audience. A
  percentage, no fixed fee.
- **Cloudflare Email Service**: reminders and the weekly questions email, sent through the Worker's own binding, no
  other vendor. Sign-in codes are Clerk's.
- **treg**: all paid third-party data (tier 2). One key, per-call prices, providers ranked by measured success,
  credentials server-side.
- **GitHub App**: projects from repos, webhooks. Free. The most important connector, done directly.

## Tier 2: through treg instead of separate vendors

| Kipi job                                                          | treg capability                                               | Price per call (catalog, 2026-11-14) |
| ----------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------ |
| Drift check of your own LinkedIn (public profile, started by you) | `linkedin.user.profile` (9 providers, 99.7% measured success) | ~$0.001                              |
| Drift check of X bio and links                                    | `x.user.profile`                                              | ~$0.0002                             |
| Check the Google Scholar listing of your papers                   | `google.serp.scholar` (Serper, one search per paper title)    | $0.001                               |
| Save a link as clean text                                         | `web.extract` (15 providers)                                  | ~$0.004                              |
| Not built yet: company details on a Role (domain, logo)           | `companies.enrich`                                            | from free                            |

A profile's answer stands for a day (`CHECK_CACHE_MS` in `packages/base/src/profiles.ts`). A link's text and
snapshot, once read successfully, are reused until the address changes. Not built yet: recording each call's cost
against the record's usage. Kipi never builds a profile of anyone but the user. treg has no background-removal tool yet, which matters only when photos ship.

## Tier 3: only when a feature or an eval needs it

| Service                 | Add when                                                                                                       |
| ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Reducto** (or Extend) | The `filing` eval shows `toMarkdown` plus the user's Claude reading page images still misses transcript values |
| **Nango**               | More than ~3 OAuth connectors beyond GitHub and ORCID                                                          |
| **Browserbase**         | Hosted form filling for cloud-only users (the extension covers it first)                                       |
| **Sentry** (free tier)  | The CLI has outside users and needs crash reports                                                              |

## Not used, on purpose

- **Paid eval and tracing platforms** (Braintrust, Langfuse). In-repo evals and Cloudflare's built-in logs cover it.
- **Memory products** (Mem0, Supermemory, Zep). Kipi is the memory.
- **Agent action hubs** (Composio, Klavis, Pipedream). Claude already connects to Gmail, Calendar and Drive.
  Kipi is one more connector.
- **Session replay**, on a site holding passports and transcripts.
- **A second sync engine** (Convex, Zero, Neon Realtime) next to the DO layer.
