---
name: verify-brainiac
description: Drive the real Brainiac app on this machine and capture proof that a feature works for a person: the site in a browser, an agent over /mcp, and the laptop daemon, all against one local standalone server seeded with the fixture student. Use when you need to see a change working end to end (not just tests), reproduce a bug a person sees, or record before/after evidence for a PR.
---

# Verify Brainiac

Proof here means driving the app the way a person or their agent does and saving what you saw. Unit tests and
`vp run check:changed` are [`test-brainiac`](../test-brainiac/SKILL.md); this skill is the running app. Its
[feature map](features/README.md) lists each user-facing feature, how to reach it, and what end state proves it.
Read the map's index before driving, then the matching feature file.

The target is `vp run dev:standalone`: the real Worker bundle, Base DO, R2, queue, OCR and Typst in Miniflare, with
an in-memory Postgres. It needs no Doppler and no accounts, and dies with everything in it when stopped, so every
run starts clean. A deployed `pr-<n>` stage or `vp run dev` (`--stage local`) also works with the same commands
where noted, but needs Doppler; never `prod`.

## Launch

Pick a free port per run so you never drive someone else's server (1341 is the default and often taken; 1337-1340
belong to `vp run dev`). One checkout serves one server: both dev commands build the site into `apps/web/dist`, so
a second server from the same checkout breaks the first. Use a worktree per server.

```sh
export BRAINIAC_PORT=1361                  # every command below reads it
RUN_LOG=$(mktemp -t brainiac-standalone)   # the server's output: ready line, emails, errors
EVIDENCE=~/.t3/evidence/brainiac/<feature>-$(date +%Y%m%d-%H%M); mkdir -p "$EVIDENCE"
lsof -nP -iTCP:$BRAINIAC_PORT -sTCP:LISTEN   # must print nothing
vp run dev:standalone > "$RUN_LOG" 2>&1      # as a background task
```

Run it from your own shell as a background task (not `nohup`/`tmux`), and wait for the ready line, which prints
after the site build (about 20 s), the migrations and Miniflare's start:

```sh
until grep -qE 'Brainiac \(standalone\) on|Error|EADDRINUSE' "$RUN_LOG"; do sleep 1; done; tail -5 "$RUN_LOG"
```

Ready is `Brainiac (standalone) on http://localhost:1361`. Every later command needs the same `BRAINIAC_PORT` in
its environment, or it talks to 1341; an agent whose shell resets between tool calls repeats the `export` (and
the paths) in each call. An empty server has no accounts: each `--as <tag>` below creates its own
fixture account on first use and seeds it with the fixture student, Nadia Karim (`fixtures/nadia`), unless
`--empty`. Emails (sign-in codes, notices) print to `$RUN_LOG`.

## Doctor

Run first, and whenever anything looks off:

```sh
BRAINIAC_PORT=1361 vp run doctor --stage standalone
lsof -nP -iTCP:1361 -sTCP:LISTEN          # a workerd you started owns it
```

Healthy is `ok` on: Worker answers, Web app served on a deep link, Database reachable through Hyperdrive, No record
waiting on the previous vault key, /mcp sends a client without a token to sign in. The two `warn` lines about
Clerk and OAuth metadata are expected without Clerk keys. Any `fail`, or a port owned by a process you didn't
start: stop and fix or report it; don't drive.

## Drive

Three surfaces, one record per `--as` tag. Use a fresh tag per run (`verify-<feature>-<n>`), at most 40
characters.

### Site, scripted (the default proof)

`scripts/scenarios/*.ts` are Playwright journeys run by `vp run e2e`. Each gets a fresh account, its seeded record,
the first-visit tour pre-dismissed, and a scripted agent (`account.agent.call(tool, args)`) for the agent's side.

```sh
BRAINIAC_PORT=1361 vp run e2e --stage standalone --scenario seeded-record --evidence "$EVIDENCE"
```

`--scenario` repeats; without it every scenario in `scripts/scenarios/index.ts` runs at once. `--headed` shows the
browser. To prove a new behaviour, add a scenario (default-export a `Scenario`, register it in `index.ts`) using
roles and accessible names, as the existing ones do. A bug fix proves itself with `vp run scenarios:prove
<scenario> --at "<step>" --stage <pr-n|local>` (needs Doppler; it deploys the base commit).

### Site, by hand

```sh
BRAINIAC_PORT=1361 vp run dev:sign-in --stage standalone --as verify-1 --next /review
```

prints a link that signs a browser in as that account. In T3 Code, open it in the preview browser
(`preview_open`, then act through `preview_snapshot` refs); elsewhere use `agent-browser` or `playwright-cli`.
On a new account the overview (`/`) opens a tour dialog, `Welcome. I'm Pip.`: press `Not now` before anything else
there (other routes don't show it); `Hide getting started` then folds the overview's checklist. In the preview
browser, act by role locators such as `role=button[name="Reject"]` or `role=textbox[name=/^title_short/]` when the
snapshot's tree is too long to find a ref. Routes: `/` overview, `/n/<noteId>` a note, `/review`, `/proposals`, `/questions`, `/approvals`,
`/secrets`, `/files/<id>`, `/deleted`, `/emails`, `/account`, `/fill`. The standalone link's token is public; any
other stage's link is a password, never paste it anywhere.

### Agent over /mcp

```sh
BRAINIAC_PORT=1361 .agents/skills/verify-brainiac/call.sh describe '{"sections":["me"]}' --as verify-1
BRAINIAC_PORT=1361 .agents/skills/verify-brainiac/call.sh search '{"text":"IELTS"}' --as verify-1
```

`call.sh` mints the account's `/mcp` token (`vp run dev:token`) and sends one `tools/call`, printing the tool's JSON
or `ERROR: ...` with exit 1. Tool names and arguments are in `packages/base/src/tools.ts`; a wrong argument answers
with the validation error, which names the right one. Every account's agent starts at the floor any MCP client gets:
`propose`, no sensitive notes. Raise it with `--level write`, `--sensitive`, `--hold 0` (what a passkey grants a
real person). No flag grants direct secret reads: every dev token's `describe` shows `"directReads": false`, so
`get {secrets}` withholds values even with `--sensitive`.

### Laptop daemon

```sh
R=$(mktemp -d); mkdir -p "$R/vault"
HOME=$R apps/cli/node_modules/.bin/bun apps/cli/src/main.ts search --offline-model off
BRAINIAC_TOKEN=$(BRAINIAC_PORT=1361 node scripts/dev-auth.ts token --stage standalone --as verify-1 --cli 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).access_token))')
HOME=$R BRAINIAC_TOKEN=$BRAINIAC_TOKEN apps/cli/node_modules/.bin/bun apps/cli/src/main.ts daemon run --vault "$R/vault" --server http://localhost:1361 > "$R/daemon.log" 2>&1 &
```

Its own `HOME` keeps it off your real config; turning the offline model off first skips a 218 MB download. The
vault folder must exist first. Other commands: `bun apps/cli/src/main.ts` with no arguments prints the usage.

### Browser extension

`BRAINIAC_PORT=1361 vp run e2e:extension --stage standalone` builds and loads `apps/extension` in Playwright's
Chromium and fills a portal login after a passkey approval. Not in the feature map yet.

## Evidence

Save proof outside the checkout and outside `/tmp` (macOS clears it; T3 deletes worktrees). In T3 Code use
`~/.t3/evidence/brainiac/<feature>-<date>/` and embed images in the reply as `![alt](/abs/path)`.

- Exercise the real path: the site's buttons, `/mcp` tools, the daemon's folder. Not `/dev/*` routes beyond sign-in,
  token and seed, and never a direct DO or storage write.
- Capture the action and the state after it: `--evidence` saves one screenshot per scenario step; by hand, a
  `preview_snapshot` and a screenshot after each step, or a recording for motion.
- Check side effects from a second surface: a site change read back by the agent (`call.sh get`), an agent's change
  seen on the site, a daemon edit found by `call.sh search`. A save toast alone proves nothing.
- Keep the command and its full output (`vp run e2e` prints `ok`/`FAIL` per step and `N of N scenarios passed.`).
  A failing step prints the page's `#error` text and a full-page screenshot path.
- Standalone search is keyword only and PDFs stay unread (no Workers AI). A proof that needs meaning search or PDF
  text needs a deployed stage; say so instead of passing it on keywords.

## Cleanup

Stop what you started, by the handle you started it with: the background task (Claude Code `TaskStop`), or
`kill <pid>` of the `vp run dev:standalone` you launched; never `pkill workerd` or `pkill node`. Then:

```sh
lsof -nP -iTCP:1361 -sTCP:LISTEN          # must print nothing; a leftover workerd on YOUR port: kill that pid
kill "$DAEMON_PID"; rm -rf "$R"           # each daemon you started, and its scratch HOME
```

Stopping the server deletes every account and record in it; there is nothing else to remove. Keep `$EVIDENCE`.
After any failed attempt, run this cleanup before the next.

## Helpers

- `.agents/skills/verify-brainiac/call.sh <tool> '<json>' [--as tag] [--level read|propose|write] [--sensitive]
  [--hold days]`: one MCP tool call as that account's agent. `BRAINIAC_PORT` picks the server; `STAGE=local` targets
  `vp run dev`.
- `scripts/e2e.ts`, `scripts/dev-auth.ts`, `scripts/doctor.ts`: the repo's own harness, through `vp run e2e`,
  `dev:sign-in`, `dev:token`, `doctor`.

To keep the map honest as the app changes, run `/maintain-verification-skill`.
