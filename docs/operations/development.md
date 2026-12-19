# Development

This page has setup, commands and traps. [AGENTS.md](../../AGENTS.md) has the one-line summary and the checks to
run.

## Setup

1. Install [Vite+](https://viteplus.dev), which provides `vp`: `curl -fsSL https://vite.plus | bash`.
2. `vp i` installs dependencies (pnpm 12) and, through `prepare`, the git hooks.
3. `vp run doctor` says what your machine is missing.
4. Optional: `vp run repos:sync` clones the [reference repos](#reference-repos).
5. Set up [Doppler](#secrets). Without it, the tests and [`vp run dev:standalone`](#standalone-dev) still run.

In a T3 Code worktree, `t3.json` runs `scripts/setup-worktree.ts` on creation. It does steps 2 and 4, runs
`doppler setup`, installs Playwright's Chromium, and links the main checkout's `.env`.

The pre-commit hook (`.vite-hooks/pre-commit`) runs `vp staged`: format, then lint, on staged files.

`.devcontainer/` mirrors CI (Ubuntu, Node 26, `vp`, `gh`) and runs `vp i` when the container opens.

## Commands

| Command                                | Does                                                                                            |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `vp check`                             | Format check, lint and type-aware checks                                                        |
| `vp test run [files]`                  | Tests (Vitest through Vite+)                                                                    |
| `vp run typecheck`                     | `effect-tsgo` type check in every workspace                                                     |
| `vp run knip`                          | Unused files, exports and dependencies                                                          |
| `vp run check:changed`                 | CI's checks cut to this branch's changes (`--base <ref>`, default `origin/main`)                |
| `vp run test:browser`                  | The site's `*.browser.test.tsx` in headless Chromium                                            |
| `vp run bench`                         | MCP p95s in workerd against the [quality bar](quality-bar.md); fails over a target              |
| `vp run dev`                           | Worker and site on `localhost:1337` against your own Neon branch                                |
| `vp run dev:standalone`                | The same on `localhost:1341`, no accounts or secrets, all in memory ([below](#standalone-dev))  |
| `vp run plan --stage <name>`           | What a deploy would change, without applying it                                                 |
| `vp run deploy --stage <name>`         | Deploy a stage (default `live_$USER`; never `prod` from a laptop)                               |
| `vp run destroy --stage <name>`        | Tear down a stage, Neon branch included                                                         |
| `vp run doctor`                        | Environment check; `--stage <name>` probes a deployed stage (CI runs it after each deploy)      |
| `vp run logs --stage <name>`           | A deployed stage's failed requests (`--ray <ref>`, `--since 2h`, `--tail`)                      |
| `vp run search-stats --stage <name>`   | How agents searched that stage, with findings ([telemetry](telemetry.md))                       |
| `vp run search-samples --stage <name>` | The searches: each hit's why and cost, each miss's fate ([telemetry](telemetry.md))             |
| `vp run search-explain "<question>"`   | One question on the retrieval eval's record: every note's ranks, z-score, fate and cost         |
| `vp run prod-watch`                    | Prod's doctor and last day of failed requests, each new problem filed as an issue (`--dry-run`) |
| `vp run dev:sign-in --stage <name>`    | A link that signs a browser in as the fixture student, record seeded (`local`, `standalone`)    |
| `vp run dev:token --stage <name>`      | The fixture student's static token for that stage's `/mcp`                                      |
| `vp run e2e --stage <name>`            | `scripts/scenarios` in a real browser (`--scenario`, `--headed`, `--evidence`)                  |
| `vp run scenarios:prove <scenario>`    | A scenario failing on `main` at `--at <step>` and passing on `--stage <name>`                   |

## Layout

- `apps/worker` is the one Worker: API, `/mcp`, queue consumer and the `Base` Durable Object.
- `apps/web` is the site (TanStack Start, SPA mode). The Worker serves its build.
- `apps/cli` is the `kipi` CLI, daemon and stdio MCP (Bun).
- `apps/extension` is the Chrome extension (MV3). Run `vp build` there, then load `dist/` unpacked.
- `apps/marketing` is the public Astro landing page, its own assets-only Worker.
- `apps/ocr` does OCR for the vault's checks and `apps/typst` renders drafts' PDFs. Each is its own Worker,
  reached only over RPC.
- `packages/*` holds shared `core`, `base`, `sync` and `render`. Apps never import each other (lint rule
  `kipi/no-cross-app-import`).
- `oxlint-plugin-kipi` holds repo-specific lint rules, each with tests.
- `evals/` holds model-behaviour evals ([README](../../evals/README.md)), `infra/` infrastructure notes and the
  Neon migrations, `scripts/` the doctor, logs, prod watch, worktree setup and reference-repo sync, and `assets/`
  brand and icon sources.
- T3 Code's `native/`, `packaging/` and `patches/` are absent on purpose. No native code is planned, `packaging/`
  arrives with the CLI release, and `patches/` only when a dependency needs one.

## Secrets

Secrets (Cloudflare, Neon, Clerk, the connectors, treg, Polar) live in Doppler: workplace **LaunchPad**, project
**keepkipi**, config `dev`. Config `prd` holds CI's prod deploy secrets and the read-only token for prod's logs.
[infra/README.md](../../infra/README.md) lists each secret, the stages and how prod is protected.

Doppler logins are scoped per folder, so a laptop with several workplaces picks the right one by directory:

```sh
doppler login --scope ~/Work/kipi                 # approve in the browser with the LaunchPad account
doppler login --scope ~/.t3/worktrees/kipi        # T3 Code worktrees of this repo
doppler setup --no-interactive                        # reads doppler.yaml: project keepkipi, config dev
```

`vp run dev`, `deploy` and `destroy` run through `doppler run`, so Alchemy gets the secrets. On macOS the Doppler
token lives in the login keychain, so Doppler works only in a signed-in session.

Under `vp run dev`, uploaded files open from `http://usercontent.localhost:1337`, the dev stand-in for
`usercontent.<domain>`. Browsers resolve `*.localhost` to loopback.

**Trap: the vault key in a second worktree.** Every checkout shares the dev stage's Alchemy state, but the vault
key's local value lives in each checkout's `.alchemy/local/secrets-store`, seeded only when Alchemy creates or
changes the key. A second worktree's dev Worker then fails every upload with
`Secret "kipi_vault_key_dev_<you>" not found`. Stop the Worker and copy that folder from a checkout where
uploads work.

## Signing in while you work

Every stage but prod has dev sign-in (`apps/worker/src/dev.ts`), turned on by `DEV_SIGN_IN_TOKEN` in Doppler `dev`,
like T3 Code's reusable dev credential. Nobody signs in by hand.

- **A browser.** `vp run dev:sign-in --stage pr-12` prints a link. Open it once, in your browser or the agent's, to
  become the fictional fixture student, Nadia Karim (`nadia.karim@example.edu`). `--as <tag>` makes a separate
  fresh account (`nadia.karim+<tag>@example.edu`). `--next /path` picks where it lands.
- **An agent or script calling `/mcp`.** `vp run dev:token --stage pr-12` prints the account's static token
  (`brd_...`). Run it once per stage first, since that creates the account there. The token never expires and is
  the same on every stage sharing the dev token, so one MCP config works:
  `claude mcp add --transport http kipi-pr-12 <origin>/mcp --header "Authorization: Bearer <token>"`.
  - It opens only that account's `/mcp`, as a new MCP client would: propose level, no sensitive notes. It ends when
    `DEV_SIGN_IN_TOKEN` is rotated.
  - `--as <tag>` gives each agent its own account and token, so parallel agents don't share a record.
  - `--level write`, `--sensitive` and `--hold 0` widen the connection without a passkey, so an agent can test a
    write or a sensitive note with no browser.
- **The laptop's side** (`kipi daemon run`, `kipi mcp serve`, the sync socket) takes only a `kipi login`
  token. `vp run dev:token --stage pr-12 --cli` prints one for the fixture account (`brn_...`), the dev session
  confirming in place of the page. Set it as `KIPI_TOKEN` and give each run its own `HOME`, where the CLI keeps
  its settings. Each call makes a new CLI connection.
- **Test data.** Both commands fill a new account's empty record with Nadia's notes from `fixtures/nadia`, written
  through the record's mutation path. A record with notes is left alone. `--empty` skips the seed. Her November
  IELTS score arrives unverified, since verifying takes her passkey. Verify it on the site to test that flow.
- **Importing a folder.** `fixtures/vaults` holds her record kept different ways: hq-shaped, a researcher, a job
  seeker, a messy one. On an `--empty` account, run
  `KIPI_TOKEN=<token> bun apps/cli/src/main.ts import fixtures/vaults/messy --server <origin>`.
- **Passkeys and approvals.** A dev session has no Clerk user, so no passkey. Where the site would ask the device
  for one, it asks the stage (`POST /dev/passkey`, with the change). The request approving that change then gets one
  check, as with a real passkey. Pressing Approve on the site does this, and `vp run e2e` relies on it.
- **Real passkey ceremonies** (a first approval making a passkey). Run `doppler run -- vp run dev:standalone` and
  sign in at `/sign-in` as a fictional user of the development instance, in Chromium with a virtual authenticator.
  A `+clerk_test` address takes the code `424242`.
  - Clerk turns its own passkeys off when `navigator.webdriver` is set or the user agent says `HeadlessChrome`.
  - A virtual authenticator answers Clerk's autofill request by itself.
  - Kipi passkey sign-in answers "isn't open here yet" while the instance's Account Portal is on, as it is in
    the development instance (security.md, "Passkey sign-in").

The token rides in the link's `#fragment`, which the browser never sends, so request logs never see it. The page
drops it from the address bar, but browser history may keep the link. Treat it like a password. Never paste one into
an issue, PR or chat.

Prod has no dev sign-in. The token is never bound there, the Worker refuses `/dev/` on prod anyway, and the deploy
doctor fails if the prod Worker ever has it bound.

## Testing in parallel

- **Each agent its own server.** `KIPI_PORT=1351 vp run dev:standalone` takes one port and shares nothing, so
  any number run at once. With `doppler run --` in front it also has Clerk.
- **A second `vp run dev`.** It takes four ports from `KIPI_PORT` (default 1337). Give it its own stage too, or
  both share one Neon branch and one set of records: `KIPI_PORT=1437 vp run dev --stage dev_${USER}_2`. Destroy
  that stage when done. The Neon plan allows 10 branches.
- **Each agent its own account.** `--as <tag>` on `dev:sign-in` and `dev:token`. Dev accounts never reach Clerk, so
  there is no limit.
- **Scenarios.** `vp run e2e --stage <stage>` runs every scenario at once on this machine's server, or one after
  another on a deployed stage, each in its own browser context on a fresh account.
- **The extension.** `vp run e2e:extension --stage <stage>` loads the built extension in Playwright's full Chromium
  and fills a portal's login after a passkey approval.
- **Trap: one checkout, one site build.** `vp run dev` and `vp run dev:standalone` both build the site into
  `apps/web/dist`, and `vp run destroy` deletes it. With two servers in one checkout, the second build or a destroy
  makes the first's pages answer 500. Use a worktree per server.

## Standalone dev

`vp run dev:standalone` runs the real Worker and site on `http://localhost:1341` with no Doppler, Cloudflare account
or Neon branch, for a contributor or cloud agent without our secrets. Miniflare runs the Worker's own bundle with
local bindings (`apps/worker/standalone/standalone.ts`). Neon is an in-memory PGlite with `infra/migrations`
applied, reached by the Hyperdrive binding over Postgres's protocol. `KIPI_PORT` moves the server and
`--stage standalone` alike.

- **Signing in.** `dev:sign-in`, `dev:token` and `vp run e2e` take `--stage standalone` and work as
  [above](#signing-in-while-you-work). Its token is fixed and public (`standalone` in `scripts/doctor.ts`), since
  the server listens on loopback only and holds only fixture data.
- **Same as a stage**: the record, sync, `/mcp` with a dev token, approvals with the passkey stand-in, uploads to R2
  and the vault, the jobs queue, and OCR and Typst, whose Workers run locally too.
- **Different**:
  - Search is keyword only, and an uploaded PDF stays unread. Workers AI has no local stand-in.
  - No Clerk keys, so only the dev link signs in and no MCP client can sign in through OAuth.
    `doppler run -- vp run dev:standalone` adds the development instance's keys, and then both work on any port.
  - Emails print to the server's console.
  - The GitHub and ORCID connectors, drift checks, link snapshots and billing are off, as on any stage without their
    settings.
  - Everything is in memory. A restart ends every account and record, so sign in again.
  - Connections share one PGlite session, so transactions are not isolated. A write can be rolled back with another
    connection's open transaction, and a connection that drops mid-transaction has its transaction rolled back.
    Fine for one person. Never put it in front of anyone else.
- **Checking it.** `vp run doctor --stage standalone` runs a stage's signed-out checks, except HTTPS and stored logs,
  which it lacks.

## Reference repos

`.repos/` holds shallow checkouts of libraries we lean on, so agents read real source: `effect` and `alchemy` (each
at the installed version's tag), `clerk`, and `t3code` (for the renderer glue we copy). It is gitignored, excluded
from lint, format, tests and editor search, and never imported.
