# Development

## First checkout

Install [Vite+](https://viteplus.dev), which provides `vp`:

```sh
curl -fsSL https://vite.plus | bash
```

From the repository root:

```sh
vp i               # dependencies (pnpm) and, through `prepare`, the git hooks
vp run doctor      # what this machine is missing
vp run repos:sync  # optional: the reference repos
```

Then set up [Doppler](#secrets). Without it, the tests and [`vp run dev:standalone`](#standalone-dev) still run.

- In a T3 Code worktree, `t3.json` runs [`setup-worktree.ts`](../../scripts/setup-worktree.ts) on creation: it
  installs dependencies, runs `doppler setup`, installs Playwright's Chromium, links the main checkout's `.env` and
  shares the reference repos. If module resolution looks broken, it probably didn't run, and `vp run doctor` says what
  is missing.
- The pre-commit hook runs `vp staged`: format, then lint, on staged files.
- `.devcontainer/` mirrors CI (Ubuntu, `vp`, `gh`) and runs `vp i` when the container opens.

## Ground rules

- **Never deploy prod.** Never run `vp run deploy --stage prod` or point a dev stage at prod resources. Prod
  deploys go through CI ([infra/README.md](../../infra/README.md) has the guards).
- **Never use real personal data** in code, fixtures, evals, screenshots, issues or PRs. Use the fictional
  fixture student.
- **Secrets come from Doppler, not `.env`.**
- **Never ask a person to sign in for you.** Use [dev sign-in](#signing-in-while-you-work).
- **Stop what you started.** Run dev servers from your own shell so they end with your session. Don't detach them
  with `nohup`, `setsid` or `tmux` unless asked.
- **A second checkout goes next to this one.** `git worktree add` it beside this checkout, not in `/tmp`, and
  remove it when done.

## Running dev servers

- `vp run dev` runs the server and site on `localhost:1337` against your own Neon branch (stage `dev_$USER`),
  through `doppler run`.
- `vp run dev:standalone` runs the same on `localhost:1341` with no accounts or secrets, all in memory
  ([below](#standalone-dev)).
- `KIPI_PORT` moves either one. `vp run dev` takes four ports from it (the server, OCR, Typst and usercontent).
- Under `vp run dev`, uploaded files open from `http://usercontent.localhost:1337`, the stand-in for
  `usercontent.<domain>`. Browsers resolve `*.localhost` to loopback.
- The extension: run `vp build` in `apps/extension`, then load its `dist/` unpacked in Chrome.

**Trap: one checkout, one site build.** `vp run dev` and `vp run dev:standalone` both build the site into
`apps/web/dist`, and `vp run destroy` deletes it. With two servers in one checkout, the second build or a destroy
makes the first's pages answer 500. Use a worktree per server.

**Trap: the vault key in a second worktree.** Every checkout shares the dev stage's Alchemy state, but the vault
key's local value lives in each checkout's `.alchemy/local/secrets-store`, seeded only when Alchemy creates or
changes the key. A second worktree's dev server then fails every upload with
`Secret "kipi_vault_key_dev_<you>" not found`. Stop the server and copy that folder from a checkout where uploads
work.

## Secrets

Secrets (Cloudflare, Neon, Clerk, the connectors, treg, Polar) live in Doppler: workplace **LaunchPad**, project
**keepkipi**, config `dev`. Config `prd` holds CI's prod deploy secrets and the read-only token for prod's logs.
[infra/README.md](../../infra/README.md) lists each secret, the stages and how prod is protected.

Doppler logins are scoped per folder, so a laptop with several workplaces picks the right one by directory:

```sh
doppler login --scope <your checkout>        # approve in the browser with the LaunchPad account
doppler login --scope <folder of worktrees>  # the folder above this repo's T3 Code worktrees
doppler setup --no-interactive               # reads doppler.yaml: project keepkipi, config dev
```

`vp run dev`, `plan`, `deploy` and `destroy` run through `doppler run`, so Alchemy gets the secrets. On macOS the
Doppler token lives in the login keychain, so Doppler works only in a signed-in session.

## Signing in while you work

Every stage but prod has dev sign-in, turned on by `DEV_SIGN_IN_TOKEN` in Doppler `dev`. Nobody signs in by hand.
[Security](../internals/07_security.md) says what the token can and can't do.

- **A browser.** `vp run dev:sign-in --stage pr-12` prints a link. Open it once, in your browser or the agent's,
  to become the fictional fixture student, Nadia Karim (`nadia.karim@example.edu`). `--as <tag>` makes a separate
  fresh account (`nadia.karim+<tag>@example.edu`). `--next /path` picks where it lands.
- **An agent or script calling `/mcp`.** `vp run dev:token --stage pr-12` prints the account's static token
  (`brd_...`). Run it once per stage first, since that creates the account there. The token never expires and is
  the same on every stage sharing the dev token, so one MCP config works:

  ```sh
  claude mcp add --transport http kipi-pr-12 <origin>/mcp --header "Authorization: Bearer <token>"
  ```

  - It opens only that account's `/mcp`, as a new MCP client would: propose level, no sensitive notes. It ends
    when `DEV_SIGN_IN_TOKEN` is rotated.
  - `--as <tag>` gives each agent its own account and token, so parallel agents don't share a record.
  - `--level write`, `--sensitive` and `--hold 0` widen the connection without a passkey, so an agent can test a
    write or a sensitive note with no browser.

- **The laptop's side** (`kipi daemon run`, `kipi mcp serve`, the sync socket) takes only a `kipi login` token.
  `vp run dev:token --stage pr-12 --cli` prints one for the fixture account (`brn_...`). Set it as `KIPI_TOKEN`
  and give each run its own `HOME`, where the CLI keeps its settings. Each call makes a new CLI connection.
- **Test data.** Both commands fill a new account's empty record with Nadia's notes from `fixtures/nadia`, written
  through the record's mutation path. A record with notes is left alone. `--empty` skips the seed. Her November
  IELTS score arrives unverified, since verifying takes her passkey. Verify it on the site to test that flow.
- **Importing a folder.** `fixtures/vaults` holds her record kept different ways: hq-shaped, a researcher, a job
  seeker, a messy one. On an `--empty` account, run:

  ```sh
  KIPI_TOKEN=<token> bun apps/cli/src/main.ts import fixtures/vaults/messy --server <origin>
  ```

- **Passkeys and approvals.** A dev session has no Clerk user, so no passkey. Where the site would ask the device
  for one, it asks the stage, and the request approving that change then gets one check, as with a real passkey.
  Pressing Approve on the site does this, and `vp run e2e` relies on it.
- **Real passkey ceremonies** (a first approval making a passkey). Run `doppler run -- vp run dev:standalone` and
  sign in at `/sign-in` as a fictional user of the development instance, in Chromium with a virtual
  authenticator. A `+clerk_test` address takes the code `424242`.
  - Clerk turns its own passkeys off when `navigator.webdriver` is set or the user agent says `HeadlessChrome`.
  - A virtual authenticator answers Clerk's autofill request by itself.
  - Kipi passkey sign-in answers "isn't open here yet" while the instance's Account Portal is on, as it is in the
    development instance ([Security, "Passkey sign-in"](../internals/07_security.md#passkey-sign-in)).

The token rides in the link's `#fragment`, which the browser never sends, so request logs never see it. Browser
history may keep the link. Treat it like a password, and never paste one into an issue, PR or chat.

## Testing in parallel

- **Each agent its own server.** `KIPI_PORT=1351 vp run dev:standalone` takes one port and shares nothing, so any
  number run at once. With `doppler run --` in front it also has Clerk.
- **A second `vp run dev`** needs its own ports and its own stage, or both share one Neon branch and one set of
  records. Destroy that stage when done, since the Neon plan allows 10 branches.

  ```sh
  KIPI_PORT=1437 vp run dev --stage dev_${USER}_2
  ```

- **Each agent its own account.** `--as <tag>` on `dev:sign-in` and `dev:token`. Dev accounts never reach Clerk,
  so there is no limit.
- **Scenarios.** `vp run e2e --stage <stage>` runs every scenario at once, each in its own browser context on a fresh
  account. On a stage you just deployed, run `vp run doctor --stage <stage>` first. It waits out the first 15 seconds or
  so, when Cloudflare still answers some requests with a 404 of its own and a page can come up blank. `--scenario <name>` runs
  one, `--headed` shows the browser, and `--evidence <dir>` saves a screenshot after each step. The
  [quality bar](../internals/10_quality-bar.md) has the rules for writing tests and scenarios.

## Standalone dev

`vp run dev:standalone` runs the real server and site on `http://localhost:1341` with no Doppler, Cloudflare
account or Neon branch, for a contributor or cloud agent without the team's secrets. Miniflare runs the Worker's
own bundle with local bindings ([`standalone.ts`](../../apps/worker/standalone/standalone.ts)). Neon is an
in-memory PGlite with `infra/migrations` applied, reached through the Hyperdrive binding.

- **Signing in.** `dev:sign-in`, `dev:token` and `vp run e2e` take `--stage standalone` and work as
  [above](#signing-in-while-you-work). Its token is fixed and public, since the server listens on loopback only
  and holds only fixture data.
- **Same as a stage:** the record, sync, `/mcp` with a dev token, approvals with the passkey stand-in, uploads and
  the vault, the jobs outbox, and OCR and Typst, whose Workers run locally too.
- **Different:**
  - Search is keyword only, and an uploaded PDF stays unread. Workers AI has no local stand-in.
  - No Clerk keys, so only the dev link signs in and no MCP client can sign in through OAuth.
    `doppler run -- vp run dev:standalone` adds the development instance's keys, and then both work on any port.
  - Emails print to the server's console.
  - The GitHub and ORCID connectors, drift checks, link snapshots and billing are off, as on any stage without
    their settings.
  - Everything is in memory. A restart ends every account and record, so sign in again.
  - Connections share one PGlite session, so transactions are not isolated. A write can be rolled back with
    another connection's open transaction. Fine for one person. Never put it in front of anyone else.
- **Checking it.** `vp run doctor --stage standalone` runs a stage's signed-out checks, except HTTPS and stored
  logs.

## Checks

- `vp run check:changed` before you push: CI's checks cut to what your branch changed (format and lint of changed
  files, typecheck, the tests that reach them, the site's browser tests when the site changed, knip). `--base
  <ref>` defaults to `origin/main`. CI still runs everything.
- While you iterate: `vp test run <files>` and `vp run typecheck` (`effect-tsgo`, cached per package).
- `vp check` is format, lint and the type-aware checks. `vp run knip` finds unused files, exports and
  dependencies. `vp run test:browser` runs the site's browser tests.
- `vp run bench` and `vp run bench:offline` measure p95s against the
  [quality bar](../internals/10_quality-bar.md#fast-with-numbers).
- `vp run eval:<name>` runs one model eval ([evals/README.md](../../evals/README.md)).

## Stages

```sh
vp run plan --stage <name>      # what a deploy would change, without applying it
vp run deploy --stage <name>    # deploy a stage (default live_$USER, never prod)
vp run destroy --stage <name>   # tear down a stage, Neon branch included
```

[infra/README.md](../../infra/README.md) lists the stages and how prod is protected. To debug a deployed stage
(`vp run doctor --stage`, `vp run logs`, search telemetry, prod watch), see
[Observability](./02_observability.md).

## Reference repos

`.repos/` holds shallow checkouts of libraries Kipi leans on, so agents read real source: `effect` and `alchemy`
(each at the installed version's tag), `clerk`, and `t3code`. It is gitignored, excluded from lint, format, tests
and editor search, and never imported (lint: `kipi/no-reference-repo-import`).
