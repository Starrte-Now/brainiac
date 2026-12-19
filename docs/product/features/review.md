# Overview and review

```
Record health   412 items · 371 checked · 18 look wrong · 9 stale · 3 conflicts · 5 questions
EDUCATION
  ✓  BSc CSE · Northvale · 2022–2026 · CGPA 3.71                proof: transcript p1
  !  HSC · Lakeview College · 2021 · GPA 5.00                 LinkedIn says 2020
TESTS
  ✓  IELTS Academic · 8.0 · 2026-11-02 · expires 2028-11
     IELTS Academic · 7.5 · 2025-03 · superseded
PROJECTS
  ✓  Library Seat Finder · lead dev · 214★ · 2025          used by 3 applications
  ?  Swahili NER toolkit · 2024                             no source for "92% F1"
```

- **Headlines**: one line per item from a per-type template in the schema; marks for checked (✓), looks wrong (!), unchecked or unproven (?), stale, and conflict.
- **Detectors** (deterministic first): note vs its own document's extracted value, note vs another note, note vs an outside profile, impossible values (end before start, score above the maximum), missing proof, duplicates, inconsistent name spellings, an item that expires before an application needs it or soon (flagged on the item and on each open application relying on it), agent changes nobody looked at. Each comes with its evidence and a suggested fix.
- **Review mode**: one item at a time, worst first (flags, then anything an open application uses, then the rest); superseded history is left out, and items already marked checked stay out of the default deck until their mark is no longer checked. Keys for each action (`apps/web/src/components/Review.tsx`); swipe on the phone.
- **"Correct" sets `verified`** for those fields at that revision. A note with no value fields (a `Fact` that is all prose) shows its body instead, as written, and Correct checks the body (`body: true`); from then on a change to that body needs approval, like a change to a checked value. When a body-checked note that later gains a value field is eligible for review, it shows both, and Correct renews both. A note with neither value fields nor a body isn't offered Correct: only its title would be shown, and Correct doesn't check titles. A `verified` block with an empty `fields` list, written before the body was shown, stays unchecked. What a connector last saw (`synced`) isn't shown for Correct: the person can't vouch for another site, and checking it would hold the connector's next read for their passkey. A profile the connector couldn't read keeps that flag after Correct, but its mark is checked: the person checked what the record says. Review runs on one passkey signature (`REVIEW_MS` in `packages/base/src/approvals.ts`, renewed with a tap while you keep reviewing), so each key press is an approval without a new prompt. In Claude, the same card gives an approval link instead.
- **Fix in place**: type-aware editors, the effects shown before saving ("2 drafts go stale; Edinburgh's check still passes"), one undo for all of it.
- **Checks that come to you**: a note checked more than a year ago is flagged stale. Not built yet: a pre-flight before each submission (everything the packet sends must be checked), and a short weekly batch of stale items that an open application uses.

## Competing decisions

Review compares explicit `Decision:` lines in Project summaries and the text of `## Progress` on projects with the same title. Distinct repository IDs keep projects separate. A difference in wording asks for review, without deciding which statement is true. A visible proposal changing saved Progress stays a suggestion until accepted. Only the entire body can be checked. An unverified Settings or Preference note dated over a year ago prompts a freshness question.

Open the other note to compare, Edit to correct, or use Not sure to defer. Review links a matching open question and sends pending changes to Proposals. Keep this one records `supersedes` and the other note's `supersedes_rev` through the signed review session. It preserves the other note as history. Undo removes that decision. A later edit of that historical revision asks for confirmation again, and a new competing note is judged independently. A correction to the current note stands on its own revision.

The site's Review and the agent's Check and Work queries use the visible record. Agent `get` and `ask` context include unresolved evidence with revision citations and identify history with `supersededBy`. Offline, only the permitted local copy is available. Proposals require a connection.
