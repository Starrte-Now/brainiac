# Agent over MCP

A person connects their own Claude (or Codex) to `<origin>/mcp` and it works on their record through Brainiac's
tools. The site's Connect an agent page gives the URL and client commands; once an agent has used the record it
appears there with a Disconnect button. Every new connection starts at the floor: it can read and propose, and it
can't see sensitive notes.

## Sub-features

- `connect-page` the page shows `Remote MCP URL` = `<origin>/mcp` and the Claude Code and Codex commands.
- `connect-listed` an agent that called a tool is listed, with `Disconnect`.
- `tools` `describe`, `search`, `query`, `get`, `create`, `update` and the rest answer as `packages/base/src/tools.ts`
  defines them.
- `floor` a floor connection's `describe` reports `level: propose`, `sensitive: false`, and its `search` finds no
  test score.

## How to get to it (user POV)

- On the overview, `Hide getting started`, then the `Connect an agent` link.
- In a terminal, `claude mcp add --transport http brainiac <origin>/mcp` (the page's command), then ask Claude.

## Driving it with Playwright scenarios and call.sh

Preconditions:

- Baseline from the index, seeded. Two tags: `verify-mcp-<n>` at the floor, `verify-mcp-<n>-s` with `--sensitive`.

- **Connect page.** Run `vp run e2e --stage standalone --scenario connect-agent --evidence "$EVIDENCE"`. Every step
  prints `ok`: the URL and commands carry this server's origin, copy works and falls back to selecting the URL, and
  the scripted agent is listed after its `describe`.
- **Floor.** `call.sh describe '{"sections":["me"]}' --as verify-mcp-1` shows `"level": "propose"`,
  `"sensitive": false`. `call.sh search '{"text":"IELTS"}' --as verify-mcp-1` answers no hit under `facts/tests/`.
- **Sensitive grant.** `call.sh search '{"text":"IELTS"}' --as verify-mcp-1-s --sensitive` answers hits with
  paths under `facts/tests/`.
- **Proof.** The scenario's screenshots, and the three `call.sh` outputs side by side.

## Gotchas

- Grants stick to the account: once a tag was minted `--sensitive`, later calls without the flag still see
  sensitive notes. Never reuse a granted tag for a floor check.
- Sensitive access no longer includes secret values. A `--sensitive` tag's `describe` reports `"directReads": false`,
  and no dev flag turns it on. A proof that an agent receives a secret's value is unverified here, so say so rather
  than passing it on the secret's name.
- Standalone search is keyword only (`"mode": "keyword"`): a miss on a paraphrase proves nothing about meaning
  search.
- OAuth sign-in for a real MCP client needs Clerk (`doppler run -- vp run dev:standalone`); without it, only the
  dev token reaches `/mcp`.
