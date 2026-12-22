# Observability

A deployed stage has four outputs: the stage doctor (what a signed-out visitor sees), Workers Logs (each request's log
lines and exceptions), the daily prod watch (both, filed as issues), and search telemetry (how agents search). Prod's
logs and telemetry hold real people's data, so reading them needs Doppler's `prd` config, which CI and maintainers
with prod access have. Other stages read with `dev`.

## Start here: what to fix first

```sh
vp run diagnose --stage prod               # last 7 days
vp run diagnose --stage prod --since 30d --json
```

[`diagnose.ts`](../../scripts/diagnose.ts) reads every source below and prints one list of problems: what is down, then
what broke, then what people and agents got stuck on, then what was only wasteful. Within each, the problem that hit
most people comes first. Each line says where to look next. A source it couldn't read is listed under "Not seen", so a
short list never means nobody looked. It prints counts and labels, never a note, a search or a message.

## Probe a stage with the doctor

```sh
vp run doctor --stage pr-74     # a preview
vp run doctor --stage prod
vp run doctor --stage local     # vp run dev on localhost:1337
```

[`doctor.ts`](../../scripts/doctor.ts) probes the stage from outside, read-only and signed out: the Worker answers,
the web app serves a deep link, plain HTTP redirects to HTTPS, the database is reachable, sign-in runs on the right
Clerk instance, `/mcp` challenges a client with no token, and MCP clients can find the OAuth metadata. On prod it also
reads the deployed Worker's binding names and fails if dev sign-in is bound.

- Each line is `ok`, `warn` (an optional check) or `FAIL`, with the fix under it. Any `FAIL` exits non-zero.
- A first deploy takes a few seconds to answer on workers.dev, so the doctor waits up to a minute for `/health`
  before it starts.
- The deploy action runs it after every deploy and puts the output in the job summary
  ([`.github/actions/deploy/action.yml`](../../.github/actions/deploy/action.yml)). A `FAIL` fails the job.
- "Stored logs readable" is a `warn` on non-prod stages, because `dev`'s token can tail but can't read stored logs.
- Without `--stage`, `vp run doctor` checks your machine instead ([Development](./00_development.md)).

## Read a stage's logs

```sh
vp run logs --stage prod                  # failed requests in the last hour
vp run logs --stage prod --since 24h
vp run logs --stage prod --ray <ref>      # every line of one request, failed or not
vp run logs --stage pr-74 --tail          # stream live
```

[`logs.ts`](../../scripts/logs.ts) reads Workers Logs and prints one block per request: time, method, path, status,
outcome and ray id, then its log lines and exceptions. A request counts as failed when it logged an error or an
exception, its outcome wasn't `ok`, or it answered 500 or more.

- **A ref on the site is a ray id.** The site shows a "ref" next to an error. Pass it to `--ray` to see that request.
- **`--all`** prints every request, not only failed ones.
- **Use `--tail` on non-prod stages.** It needs only Workers Tail access, which `dev`'s token has. Stored logs need
  Workers Observability Read, which only prod's read-only token (`CLOUDFLARE_LOGS_TOKEN` in `prd`) carries. A 403
  names the missing permission.
- **Prod's logs hold real people's data.** Quote only the lines that prove a cause, with emails, names and tokens
  replaced by placeholders, and never paste them into an issue or PR.

## The daily prod watch

[`prod-watch.yml`](../../.github/workflows/prod-watch.yml) runs [`prod-watch.ts`](../../scripts/prod-watch.ts) once a
day on `main` with the `prd` token. It runs the prod doctor and reads the last 24 hours of failed requests, then files
each new problem as an issue labelled `prod-watch` and `type:bug`.

- **One issue per problem.** A failing doctor check is one problem. Failed requests group by method, masked path,
  status and outcome. A client hanging up (an MCP stream closed, a tab gone) with nothing logged is not a problem.
- **Issues carry no log text.** The repo is public, and agents act on these issues. An issue holds the check name, the
  method, the path with every segment outside a known route word shown as `:x`, status, outcome, counts and the
  latest ray refs. Never a log line, and nothing a requester typed.
- **A new route shows as `:x`** until its words are added to `ROUTE_WORDS` in `prod-watch.ts`. The ray refs still
  find the request.
- **Closing an issue tells the watch what to do.** An open issue, or one closed as not planned, is never filed again.
  Close as not planned when a failure is expected. One closed as completed is filed again if the problem comes back,
  since the fix didn't hold.
- **At most ten new issues a run.** The rest wait for the next day.
- **Each issue is a brief.** It says where to start (`vp run doctor --stage prod`, then `vp run logs --stage prod
  --ray <ref>`) and when it is done.

Try it without filing. It reads prod's secrets from Doppler `prd` itself, and lists existing issues with `gh`:

```sh
vp run prod-watch --dry-run
```

Rerun it on demand from the workflow's **Run workflow** button in GitHub Actions.

## Read search telemetry

```sh
vp run search-stats --stage prod                    # last 7 days
vp run search-stats --stage pr-74 --since 2d --json
```

[`search-stats.ts`](../../scripts/search-stats.ts) prints one row per tool, script and client, what agents call right
after a search, and findings. A finding is a number past its bar, with where in the code to start. A group needs 20
searches before it reports anything. The bars are set in `findings` in the same file. The output holds no record
content, so it can go in an issue. What the points hold is in [Search telemetry](../internals/09_search-telemetry.md).

```sh
vp run search-samples --stage prod --missed         # searches an agent had to look past
vp run search-samples --stage prod --costly         # the most expensive answers first
vp run search-samples --stage prod --again          # searches asked again within ten minutes, as chains
```

[`search-samples.ts`](../../scripts/search-samples.ts) prints one block per sampled search: a line per hit with fused
rank, standings and cost, what the answer spent by part, the search's work, and each note opened after it that it
left out, with its fate. Samples are redacted, but they hold questions and normal notes' titles, so keep this output
out of public issues.

```
2026-12-09T10:00 b1aaaa/c0nn ask/hybrid claude.ai "every job I had" 4.1k chars (asked 12s after the last search, straight after it)
  #1 TestScore meaning f1 w- m1:z1.04 1.9k
  spent: hits 1.9k (meaning-only 1.9k), kinds 1.4k, me 300, linked 2 notes 300, fixed 200
  work: words 3/3 scored, 0 absent, 40 pairs, 0 reads; 6 near of 50, 9 hidden as far; 140 chunk vectors compared, held
  missed (opened by get) Role "Research assistant": far f23 w4:0.33[1] m31:z0.60
```

`w4:0.33[1]` is keyword rank 4, holding 0.33 of the question by its second word. `m2:z1.10` is meaning rank 2 at z
1.10. Each sample names its connection by a short hash. Your own searches on `vp run dev` are kept on your database
branch, so `--stage dev_$USER` reads them back.

## Measure what an agent waits for

`vp run latency --stage <pr-12|standalone>` times calls from outside, as an agent does, against a new test account with
made-up notes ([`latency.ts`](../../scripts/latency.ts)). It writes notes, so it refuses prod.

- **Where each wait starts and ends.** From sending a request until its whole answer has arrived. A new chat's first
  useful answer is `initialize` and then `ask`. A save and its read start before the save is
  sent, and end when another client, with its own token, has the note. A read without the note counts as failed.
- **The record's time is what the server says**, in the `server-timing` header of a `/mcp` answer: one number, from the
  Worker asking the record until its answer. That includes embedding a question and the hop between the two. It
  includes waking a record that slept too, unless checking the token woke it first. The rest is all the time outside that: the caller's network and TLS, the Worker's token check, writing
  the answer down, and this script between two requests. When the server doesn't say, the
  table says it isn't known. It says so only when a request has `kipi-timing: 1`, because that answer waits for the tool
  to end. Everyone else's is sent as it comes.
- **A wait counts only if the answer has the note it should**, and one that failed is counted, not dropped. A p95 needs
  20 measurements. What a model takes to write is in none.
- **Searches by meaning and by keyword are separate rows**, since only the first uses the notes' embeddings. A new
  account's notes take some seconds to embed, so the rounds start once they are, or after 40 seconds.
- **To compare two versions**, run both from the same machine and network, one after the other. If the record's time
  moved, look at the record, where it runs, search or embedding (`vp run bench`, `vp run search-stats`). If only the rest moved, look at
  the network or the size of the answers. How long an edit takes to reach a laptop's folder is `vp run e2e:sync`.

## Where people and agents get stuck

```sh
vp run struggles --stage prod                       # last 7 days, ranked by how many people hit each problem
vp run struggles --stage prod --since 30d --emails  # name people by email
vp run struggles --stage prod --user <email>        # one person's events in order
vp run struggles --stage prod --json
```

[`struggles.ts`](../../scripts/struggles.ts) reads "Help improve Kipi" events ([contract](../internals/01_contract.md),
§5) from the stage's shared database. It prints how many people finished each setup step, what went wrong on the site,
which agent calls failed and why, what each laptop's latest report says isn't syncing, what agents' work costs (below), what agents said with `report`, messages from "Something off?", and who hit the most
problems. A line like `3 people, 11x  form left: form.move at input.path on /n/:id` names the control by its markup,
so search the web app for the class or the `data-usage` name.

For agents it prints the calls and tokens a task takes, by app, which tools the tokens go to, the paths that cost most
(`describe > search > get x2`), what filling a form takes (`draft form`), and the calls that got them nowhere: the same
call again, nothing found, another search right after one, or an answer too long for the client to show its model ([`agent-work.ts`](../../scripts/agent-work.ts)). A task is one connection's calls with no pause
over five minutes. Tokens are characters over four, for Kipi's calls and answers only. The tool list every session
loads (`evals/context-budget.json`) and the agent's own thinking aren't in it.

`--user` also takes the start of a record's id, which is how people are named without `--emails`. A failed request in a
timeline holds its `ref`, for `vp run logs --ray <ref>`. The output holds people's messages and may hold their email,
so keep it out of public issues.

## When someone reports that search gave garbage

1. Find the pattern. Run `vp run search-stats --stage <stage> --json`. Check whether it is everyone, one script, one
   client or one tool, and which fate the misses have.
2. Find the searches. Run `vp run search-samples --stage <stage> --missed` (or `--costly`) for each hit's why and each
   miss's fate.
3. Reproduce one. Under `doppler run`, run `vp run search-explain "<the question>" --hybrid --why <path>` on the
   retrieval eval's record. It prints every note the fusion held, the words that lifted it, each ranking's place, its
   fate and cost, and what `ask` left out and why. Change `packages/base/src/search.ts` and rerun.
4. Check the agent's side. Run `vp run eval:agent-search` ([README](../../evals/agent-search/README.md)). Each failed
   item is `unseen` (no tool answer held it, so search's fault) or `dropped` (the agent read it and left it out, so
   the tool description's or the skill's fault).
5. Fix it with a failing case. Turn the miss into a [retrieval eval](../../evals/retrieval/README.md) case, fix it,
   and run `vp run bench`. The bench prints each search case's work beside its p95, so a fix that buys answers with
   time shows which stage grew.
