# Brainiac verification map

The maintained source for verifying what a person and their agent can do in Brainiac. Read this index, then the
feature file that matches the change, and drive every entry point that file lists. Launch, doctor, evidence and
cleanup are in [the skill](../SKILL.md).

## Baseline preconditions

- A standalone server you started (`BRAINIAC_PORT=<port> vp run dev:standalone`) that passes
  `vp run doctor --stage standalone` with the same `BRAINIAC_PORT`.
- Every command in a recipe runs with that `BRAINIAC_PORT` exported.
- A fresh account per run: `--as verify-<feature>-<n>` (40 characters at most). It is seeded with the fixture
  student, Nadia Karim, from `fixtures/nadia` unless the recipe says `--empty`.
- Fixture ids the recipes use: her role `01M6AGSCW0VCVQ4638KZVD05RK` (`facts/roles/acme-intern-2025.md`, titled
  `Software Engineering Intern, Acme Robotics`); her IELTS scores under `facts/tests/`, stored sensitive, the
  November one (`IELTS Academic, November 2026`) unverified and superseding the older one.

## Driving conventions

- Site steps use Playwright roles and accessible names (`getByRole("button", { name: "Accept" })`), in a scenario
  or through the preview browser's snapshot refs. Never coordinates or CSS position.
- Agent steps use `.agents/skills/verify-brainiac/call.sh <tool> '<json>' --as <tag>`.
- Laptop steps run the daemon with its own `HOME`, as in the skill.
- An account's agent grants stick once set: a recipe that needs `--level write` or `--sensitive` uses its own tag,
  never one a floor-level recipe uses.

## Proof and skip reporting

- Capture the action and the state after it, and read every change back from a second surface (site, agent or
  folder).
- Name the feature file and entry point with each artifact.
- An entry point you could not reach is reported with the command tried and the precondition that was missing,
  never as verified through another path.
- Standalone has keyword search only and leaves PDFs unread. Behaviour that needs either is unverified there.

## Feature entry contract

Each feature file has an H1, one paragraph on what the person sees, then four H2s in order: `Sub-features`, `How
to get to it (user POV)`, `Driving it with <harness>` (starting with `Preconditions:`), and `Gotchas`. Keep
implementation out; name user paths, stable handles, state, commands and observable proof.

## Features

- [Record overview and notes](./record-overview.md): the overview lists her record, a note opens with its fields,
  a field edit saves and reaches her agent.
- [Review](./review.md): checking what her Claude filed, undo, the overview's Checked mark, the empty state.
- [Agent proposals](./agent-proposals.md): a propose-level agent's change waits on `/proposals` until she accepts
  or rejects it, and an agent's saved project progress waits the same way at any level.
- [Agent over MCP](./agent-mcp.md): the Connect an agent page, the tools an agent calls, and the permission floor
  hiding sensitive notes.
- [Laptop sync](./laptop-sync.md): the daemon mirrors her record into a folder, and a file edit there reaches the
  record.

Not mapped yet, each with a scenario in `scripts/scenarios` to start from: questions (`questions-hidden`),
passkey approvals and secrets (`passkey-approval`, `agent-approval`), upload handoff and files (`upload-handoff`),
loosening a sensitive note (`loosen-note`), disconnecting an app (`disconnect-app`), recently deleted, emails, and
the browser extension's fill (`vp run e2e:extension`).
