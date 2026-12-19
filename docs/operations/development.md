# Development

## Setup

1. Install [Vite+](https://viteplus.dev) once: `curl -fsSL https://vite.plus | bash`. It provides `vp`.
2. `vp i` installs dependencies and the git hooks.
3. `vp run doctor` checks your machine and tells you what's missing.
4. Optional: `vp run repos:sync` clones the reference repos into `.repos/` (see below).
5. Secrets: set up Doppler for this folder (see [Secrets](#secrets)). Without them, the tests and
   [`vp run dev:standalone`](#standalone-dev) still run.

In a T3 Code worktree, `t3.json` runs `scripts/setup-worktree.ts` on creation, which does steps 2, 4 and 5,
links the main checkout's `.env` and installs Playwright's Chromium.

## Commands

| Command                                                        | Does                                                                                               |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `vp check`                                                     | Format check, lint and type-aware checks                                                           |
| `vp test run [files]`                                          | Tests (Vitest through Vite+)                                                                       |
| `vp run typecheck`                                             | `effect-tsgo` type check in every workspace                                                        |
| `vp run knip`                                                  | Unused files, exports and dependencies                                                             |
| `vp run check:changed`                                         | CI's checks for what this branch changed; run before a push                                        |
| `vp run test:browser`                                          | The site's `*.browser.test.tsx` in headless Chromium                                               |
| `vp run bench`                                                 | p95 of the MCP paths in workerd against the quality bar's targets; fails over a target             |
| `vp run dev`                                                   | Local Worker and site on `localhost:1337`, your own Neon branch                                    |
| `vp run dev:standalone`                                        | The same on `localhost:1341` with no accounts or secrets, all in memory ([below](#standalone-dev)) |
| `vp run plan --stage <name>`                                   | What a deploy would change, without applying it                                                    |
| `vp run deploy --stage <name>`                                 | Deploy a stage (defaults to `live_$USER`; never `prod` from a laptop)                              |
| `vp run destroy --stage <name>`                                | Tear down a stage, Neon branch included                                                            |
| `vp run doctor`                                                | Environment check; `--stage <name>` probes a deployed stage (CI runs it after each deploy)         |
| `vp run logs --stage <name>`                                   | A deployed stage's failed requests                                                                 |
| `vp run search-stats --stage <name>`                           | How agents searched that stage, and findings with where to look ([telemetry](telemetry.md))        |
| `vp run search-samples --stage <name>`                         | The searches themselves: each hit's why and cost, each miss's fate ([telemetry](telemetry.md))     |
| `vp run search-explain "<question>"`                           | One question on the retrieval eval's record, with every note's ranks, z-score, fate and cost       |
| `vp run prod-watch`                                            | Prod's doctor and last day of failed requests, each new problem filed as an issue                  |
| `vp run dev:sign-in --stage <name>`                            | A link that signs a browser in as the fixture student                                              |
| `vp run dev:token --stage <name>`                              | The fixture student's static token for that stage's `/mcp`                                         |
| `vp run e2e --stage <name>`                                    | The scenarios in `scripts/scenarios` in a real browser                                             |
| `vp run scenarios:prove <scenario> --at <step> --stage <name>` | Shows a scenario failing on `main` at that step and passing on the stage: a fix's proof            |

Each script's flags are in its header comment.

## Layout

| Path                     | Holds                                                                            |
| ------------------------ | -------------------------------------------------------------------------------- |
| `alchemy.run.ts`         | Every cloud resource, per stage. Alchemy 2.0, pinned to one beta                 |
| `apps/worker`            | The one Worker: API, `/mcp`, queue consumer, and the `Base` Durable Object       |
| `apps/web`               | The site (TanStack Start, SPA mode); the Worker serves its build                 |
| `apps/cli`               | The `brainiac` CLI, daemon and stdio MCP (Bun)                                   |
| `apps/marketing`         | The public Astro landing page, its own assets-only Worker                        |
| `apps/ocr`               | OCR for the vault's checks: its own Worker, reached only over RPC                |
| `apps/typst`             | Typst for drafts' PDFs: its own Worker, reached only over RPC                    |
| `apps/extension`         | The Chrome extension (MV3); `vp build` there, then load `dist/` unpacked         |
| `packages/*`             | Shared code (`core`, `base`, `sync`, `render`), added by the issues that need it |
| `oxlint-plugin-brainiac` | Repo-specific lint rules, each with tests                                        |
| `evals/`                 | Model-behaviour evals ([README](../../evals/README.md))                          |
| `infra/`                 | Infrastructure notes and the Neon migrations                                     |
| `scripts/`               | Doctor, logs, prod watch, worktree setup, reference-repo sync                    |
| `assets/`                | Brand and icon sources                                                           |
| `.agents/skills`         | Skills for agents working on this repo (`.claude/skills` links here)             |
| `.repos/`                | Read-only reference checkouts, gitignored                                        |

Some folders T3 Code has don't exist here yet, on purpose: `native/` (no native code planned),
`packaging/` (arrives with the CLI release, see the daemon issue), `patches/` (only when a dependency
needs one).

## Secrets

Secrets (Cloudflare, Neon, Clerk, the connectors, treg, Polar) live in Doppler: workplace **LaunchPad**, project
**braniac**, config `dev` (`prd` is for CI's prod deploy, plus the read-only token for prod's logs). [infra/README.md](../../infra/README.md) lists
each one, the stages and how prod is protected. Nothing secret goes in `.env` or the repo. Doppler logins are scoped per folder, so a laptop with
several workplaces picks the right one by directory:

```sh
doppler login --scope ~/Work/brainiac                 # approve in the browser with the LaunchPad account
doppler login --scope ~/.t3/worktrees/brainiac        # T3 Code worktrees of this repo
doppler setup --no-interactive                        # reads doppler.yaml: project braniac, config dev
```

Worktree setup runs `doppler setup` for you. Trap: the dev stage's
Alchemy state is shared by every checkout, but the vault key's local value lives in each checkout's
`.alchemy/local/secrets-store`, seeded only when Alchemy creates or changes it. A second worktree's dev Worker
then fails any upload with `Secret "brainiac_vault_key_dev_<you>" not found`; copy that folder from a checkout
where it works (the Worker stopped). On macOS the token lives in the login keychain, so Doppler only works in a
signed-in session.

## Signing in while you work

Nobody signs in by hand on a dev stage. Every stage but prod has dev sign-in (`apps/worker/src/dev.ts`), turned
on by `DEV_SIGN_IN_TOKEN` in Doppler `dev`, the way T3 Code's reusable dev credential works:

- **A browser:** `vp run dev:sign-in --stage pr-12` prints a link. Open it once, in your browser or the agent's,
  and you're the fictional fixture student, Nadia Karim (`nadia.karim@example.edu`).
- **An agent or script calling `/mcp`:** `vp run dev:token --stage pr-12` prints the account's static token. Run
  it once per stage first, since that is what makes the account there. What the token opens, and the flags that
  give an agent its own account or a wider connection, are in `apps/worker/src/dev.ts` and `scripts/dev-auth.ts`.
- **The laptop's side** (`brainiac daemon run`, `brainiac mcp serve`, the sync socket) takes no dev token, only
  the one `brainiac login` gets: `vp run dev:token --stage pr-12 --cli` prints one. Set it as `BRAINIAC_TOKEN`, and
  give each run its own `HOME`, since the CLI keeps its settings there.
- **Importing a folder:** `fixtures/vaults` holds her record as different people keep theirs (an hq-shaped vault,
  a researcher, a job seeker, a messy one). `--empty` starts an account with nothing in it, and
  `BRAINIAC_TOKEN=<token> bun apps/cli/src/main.ts import fixtures/vaults/messy --server <origin>` sends one in.
- **Test data:** an empty record is a bad test, so both commands first fill a new account's empty record with
  Nadia's notes from `fixtures/nadia`. Her November IELTS score arrives unverified, since verifying takes her
  passkey; verify it on the site to test that flow.
- **Passkeys and approvals:** a dev session is a fixture account with no Clerk user behind it, so it has no
  passkey. Where the site would ask the device for one, it asks the stage instead (`POST /dev/passkey`,
  with the change it's for), and the request approving that change then gets one check, as a real passkey's
  would. Pressing Approve on the site does that for you, and `vp run e2e` relies on it. To test the real ceremonies
  (a first approval making a passkey), run `doppler run -- vp run dev:standalone` and sign in at
  `/sign-in` as a fictional user of the development instance (a `+clerk_test` address takes the code `424242`), in
  Chromium with a virtual authenticator. Clerk turns its own passkeys off when `navigator.webdriver` is set or the user
  agent says `HeadlessChrome`, and a virtual authenticator answers Clerk's autofill request by itself. Signing in
  with a Brainiac passkey answers "isn't open here yet" while the instance's Account Portal is on, which it is on the
  development instance (security.md, "Passkey sign-in").

Your browser's history may keep the link, so treat it like a password and never paste one into an issue, PR or
chat. Prod has no dev sign-in (its guards are listed in `apps/worker/src/dev.ts`).

## Testing in parallel

- **Each agent its own server.** `BRAINIAC_PORT=1351 vp run dev:standalone` takes one port, keeps everything in
  memory and shares nothing, so any number run at once. With `doppler run --` in front it also has Clerk.
- **A second `vp run dev`.** Give the second checkout its own ports and stage,
  `BRAINIAC_PORT=1437 vp run dev --stage dev_${USER}_2`, or the two share one Neon branch and one
  set of records; destroy that stage when done, since the Neon plan allows 10 branches.
- **Each agent its own account.** `--as <tag>` on `dev:sign-in` and `dev:token` is a separate fixture account
  with its own record, and dev accounts never reach Clerk, so there is no limit on them.
- **Scenarios.** `vp run e2e --stage <stage>` gives each scenario a fresh account (`scripts/e2e.ts`). `vp run e2e:extension --stage <stage>` loads the built browser extension in Playwright's full
  Chromium and fills a portal's login after a passkey approval.
- **Trap: one checkout, one site build.** `vp run dev` and `vp run dev:standalone` both build the site into
  `apps/web/dist`, and `vp run destroy` deletes it. Run two servers from one checkout and the second build or a
  destroy breaks the first's pages (they answer 500). Use a worktree per server.

## Standalone dev

`vp run dev:standalone` runs the real Worker and site on `http://localhost:1341` with no Doppler, no Cloudflare
account and no Neon branch, for a contributor or a cloud agent without our secrets. How it stands in for each
binding is in `apps/worker/standalone/standalone.ts`.

- **Signing in:** `vp run dev:sign-in --stage standalone`, `dev:token` and `vp run e2e --stage standalone` work
  as [above](#signing-in-while-you-work). Its token is fixed and public (`standalone` in `scripts/doctor.ts`):
  the server listens on loopback only and holds nothing but fixture data.
- **The same as a stage:** the record, sync, `/mcp` with a dev token, approvals with the dev session's passkey
  stand-in, uploads to R2 and the vault, the jobs queue, and OCR and Typst, whose Workers run locally too.
- **Different:**
  - Search is keyword only, and an uploaded PDF stays unread: Workers AI has no local stand-in.
  - It has no Clerk keys, so nobody signs in but by the dev link and no MCP client can sign in through OAuth.
    `doppler run -- vp run dev:standalone` gives it the development instance's keys, and then both work, on any
    port, with no cloud stage.
  - The GitHub and ORCID connectors, drift checks, link snapshots and billing are off, as on any stage without
    their settings.
  - Everything is in memory: stopping the server ends every account and record, so sign in again after a restart.
  - Connections share one PGlite session, so transactions aren't isolated from each other: a write can be rolled
    back with another connection's open transaction. A connection that goes away mid-transaction has its
    transaction rolled back. Fine for one person; never put it in front of anyone else.
- **Checking it:** `vp run doctor --stage standalone` runs a stage's signed-out checks against it, all but HTTPS
  and stored logs, which it has neither of.

## Reference repos

`.repos/` holds shallow checkouts of the libraries we lean on (`scripts/reference-repos.ts`), so agents can read
real source instead of guessing. It is never imported.

## Dev container

`.devcontainer/` mirrors CI. Open the repo in a container to get the same toolchain.

## Never

- Deploy `prod` from a laptop, or point a dev stage at prod resources.
- Use real personal data in code, fixtures, evals, screenshots or issues. Use the fictional fixture student.
- Read a base id from a URL. It comes from the session or token.
