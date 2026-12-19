# Record overview and notes

The overview (`/`) shows the person's whole record grouped by type, marks superseded and checked facts, and opens
any note at `/n/<id>` with its fields and body. Editing a field there saves it to the record, where her agent reads
the new value.

## Sub-features

- `overview-list` lists the seeded notes, with the older IELTS score marked `superseded`.
- `note-open` opens a note from the overview or the `Your record` file tree, showing its path and sensitivity.
- `field-edit` saves a field change on Enter or when the field loses focus.
- `field-readback` the agent reads the saved value.

## How to get to it (user POV)

- Sign in; the overview is the landing page (`/`).
- Click a note's title on the overview, or its file in the `Your record` tree.
- On a note, type in a field's textbox and press Enter.

## Driving it with Playwright scenarios and call.sh

Preconditions:

- Baseline from the index; account tag `verify-overview-<n>`, seeded.

- **List and open.** Run `vp run e2e --stage standalone --scenario seeded-record --evidence "$EVIDENCE"`. Both steps
  print `ok`: the overview shows `IELTS Academic, November 2026`, `TUM MSc Informatics, Winter 2027` and
  `superseded`; clicking the IELTS title lands on `/n/...` showing `facts/tests/ielts-2026-11.md` and `sensitive`.
- **Edit a field by hand.** `vp run dev:sign-in --stage standalone --as verify-overview-1 --next
  /n/01M6AGSCW0VCVQ4638KZVD05RK` and open the link (no tour on a note page). Fill the textbox whose name starts with
  `title_short` (`role=textbox[name=/^title_short/]`) with `Robotics intern` and press Enter. The textbox keeps
  `Robotics intern` after a reload.
- **Read back.** Run `call.sh get '{"ids":["01M6AGSCW0VCVQ4638KZVD05RK"]}' --as verify-overview-1` before and
  after. Before: `"rev": 1`, `"title_short": "SWE intern"`. After: `"rev": 2`, `"title_short": "Robotics intern"`.
- **Proof.** The scenario's two screenshots, a snapshot and screenshot of the note after reload, and the `get`
  output.

## Gotchas

- The tour dialog covers the overview on a new account; scenarios dismiss it for you, a hand-driven browser presses
  `Not now`.
- Some fields are held types: a person's own edit applies at once, but the same edit from an agent waits as a
  proposal. Don't use an agent `update` to set up this recipe.
- Test scores are sensitive: the floor agent's `get` can't see them, so read back a normal note like the role.
