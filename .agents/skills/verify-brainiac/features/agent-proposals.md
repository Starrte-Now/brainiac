# Agent proposals

An agent at `propose` level can't change the record directly: its change waits on `/proposals`, the note stays as
it was, and nothing applies it on its own until the person presses `Accept` (or `Reject`). Accepted, the note
carries the new value for her and for the agent.

## Sub-features

- `proposal-wait` an agent `update` answers `status: "proposed"`, `autoApplyAt: null`, and the note's `rev` is
  unchanged.
- `proposal-accept` `Accept` applies it; the field shows the new value on the note and in the agent's `get`.
- `proposal-reject` `Reject` drops it; the note keeps its old value.
- `proposal-conflict` when the note changed meanwhile, the buttons read `Use this version` and `Keep the note as it
  is`.
- `project-progress` an agent saves a project's progress as one `## Progress` section with `update {propose: true}`:
  it waits for her even on a `write` connection with no hold, a retry returns the same proposal, and after a
  `Reject` a corrected save replaces the old next step.

## How to get to it (user POV)

- Her agent proposes a change (any MCP client at the default level).
- She opens `/proposals` and presses `Accept` or `Reject` on the card.

## Driving it with Playwright scenarios and call.sh

Preconditions:

- Baseline from the index, seeded; the agent at the floor (`propose`, no sensitive). Tag `verify-proposal-<n>`.

- **Accept, scripted.** Run `vp run e2e --stage standalone --scenario agent-proposal --evidence "$EVIDENCE"`. Both
  steps print `ok`: the proposal for `title_short` = `Robotics intern` shows on `/proposals` while the role's `rev`
  is unchanged; after `Accept` the role's `title_short` textbox holds `Robotics intern` and the agent reads it.
- **Project progress, scripted.** Run `vp run e2e --stage standalone --scenario project-proposal --evidence
  "$EVIDENCE"`. Its own empty account and a `write`, hold-0 agent; three steps print `ok`: `she checks the GPS
  summary on BusKoi`, `a retry waits once, and a fresh client reads only saved progress`, `rejection keeps the old
  step, then a correction replaces it`.
- **Reject, by hand.** Read the role's rev: `call.sh get '{"ids":["01M6AGSCW0VCVQ4638KZVD05RK"]}' --as
  verify-proposal-1`. Propose: `call.sh update '{"id":"01M6AGSCW0VCVQ4638KZVD05RK","rev":<rev>,"set":{"title_short":"Rejected
  title"}}' --as verify-proposal-1`; it answers `"status": "proposed"`. Sign in with `vp run dev:sign-in --stage
  standalone --as verify-proposal-1 --next /proposals`, open it, press `Reject` (`role=button[name="Reject"]`). The
  page reads `Nothing waits for you.`, and `get` again shows `"title_short": "SWE intern"` at the same `rev`.
- **Proof.** Screenshots of the card before and after the decision, and both `get` outputs.

## Gotchas

- `update` needs the current `rev`; a stale one answers `"status": "conflict"` with the note's rev, not a proposal.
- Sending the same change again returns the same proposal, not a second card.
- Levels differ: `--level write --hold 0` answers `"status": "applied"` with no card; `--level write` alone answers
  `"status": "proposed"` with an `autoApplyAt` three days out (a held change, applied unless she rejects it). Keep
  this recipe's tag at the floor, where `autoApplyAt` is `null`.
- `propose: true` overrides the level: a project progress save waits as a proposal even at `--level write --hold 0`,
  and `autoApplyAt` stays `null`.
