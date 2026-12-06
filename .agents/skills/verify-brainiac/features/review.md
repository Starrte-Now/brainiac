# Review

Review (`/review`) walks the person through what their Claude filed that nobody has checked yet, one item at a
time. Marking an item Correct checks it; undo brings it back in the same session; checked items show a `Checked`
mark on the overview and don't return to Review.

## Sub-features

- `review-correct` marks the current item Correct and advances (`All N reviewed.` when done).
- `review-undo` `Undo the last one` returns the last item unchecked.
- `review-overview-mark` the overview row shows the `Checked` image.
- `review-empty` with nothing left, Review says `Nothing to review. Everything your Claude filed is checked.`

## How to get to it (user POV)

- Go to `/review` (linked from the overview when items wait).
- Press `Correct` on an item; `Undo the last one` after; `Back to the overview` when done.

## Driving it with Playwright scenarios

Preconditions:

- Baseline from the index, but an empty record (`empty: true`) with one fact her agent filed at `write`, hold 0.
  The scenario sets this up itself.

- **Whole journey.** Run `vp run e2e --stage standalone --scenario review-checked --evidence "$EVIDENCE"`. Three
  steps print `ok`: the agent's `create` of `Grade 8 piano, distinction` appears as a link; `Correct`, undo, and
  `Correct` again end on the overview row's `Checked` image; reopening `/review` shows the empty-state sentence.
- **Other cards.** `--scenario review-unchecked` checks a profile whose outside check is unavailable (the card
  explains why); `--scenario review-body` checks a fact that is all body, then shows her agent can't change that
  checked body without her passkey.
- **Seeded record, by hand.** `vp run dev:sign-in --stage standalone --as verify-review-1 --next /review`. The card
  counter reads `of 9` and the first card is `Bachelor transcript, Northvale University` with its fields, and the
  buttons `Correct`, `Edit`, `Apply the fix`, `Not sure`, `Skip`, `Undo` (keys `y`, `e`, `f`, `?`, `s`, `u`).
- **Proof.** The three step screenshots under `$EVIDENCE/review-checked/`, and the run's output ending
  `1 of 1 scenarios passed.`

## Gotchas

- A seeded account starts with 9 items waiting, so the empty state and `All N reviewed.` counts only come out
  right on an empty record where the agent files known items, as `review-checked` does.
- `Correct` matches by prefix (`/^Correct/`): its accessible name carries more text than the label.
- Undo lasts for the session only; after a reload the check stands.
