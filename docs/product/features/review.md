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

- **Headlines**: one line per item from a per-type template in the schema. Marks show checked (✓), looks wrong
  (!), unchecked or unproven (?), stale, and conflict.
- **Detectors**, deterministic first, flag these, each with its evidence and a suggested fix:
  - a note against its own document's extracted value, another note, or an outside profile
  - impossible values (end before start, score above the maximum)
  - missing proof, duplicates, and inconsistent name spellings
  - an item that expires before an application needs it, or within 60 days
    ([documents and expiry](applications.md))
  - agent changes nobody looked at
- **Review mode** shows one item at a time, worst first: flags, then anything an open application uses, then the
  rest. Superseded history is left out. Items already marked checked stay out of the default deck until their mark
  is no longer checked. Keys: `y` correct, `e` edit, `f` apply the fix, `?` not sure, `s` skip, `u` undo. On the
  phone, swipe.
- **Fix in place**: type-aware editors show the effects before saving ("2 drafts go stale; Edinburgh's check
  still passes"), with one undo for all of it.
- **Checks that come to you**: a note checked more than a year ago is flagged stale. Not built yet: a pre-flight
  before each submission (everything the packet sends must be checked), and a short weekly batch of stale items
  that an open application uses.

## What Correct checks

Correct sets `verified` for the shown fields at that revision.

- **Prose notes**: a note with no value fields (a `Fact` that is all prose) shows its body, and Correct checks
  the body (`body: true`). From then on a change to that body needs approval, like a change to a
  checked value.
- **Both**: when a body-checked note later gains a value field and is up for review, it shows both, and Correct
  renews both.
- **Neither**: a note with no value fields and no body isn't offered Correct. Only its title would show, and
  Correct doesn't check titles.
- **Old marks**: a `verified` block with an empty `fields` list, written before the body was shown, stays
  unchecked.
- **Connector data**: what a connector last saw (`synced`) isn't shown for Correct. The person can't vouch for
  another site, and checking it would hold the connector's next read for their passkey.
- **Unreadable profiles**: a profile the connector couldn't read keeps that flag after Correct, but its mark is
  checked, since the person checked what the record says.
- **One signature**: review runs on one passkey signature (10 minutes, renewed with a tap while you keep
  reviewing), so each key press is an approval without a new prompt. In Claude, the same card gives an approval
  link instead.

## Competing decisions

Review compares explicit `Decision:` lines in Project summaries, and the text of `## Progress`, across projects
with the same title. Distinct repository IDs keep projects separate. A difference in wording asks for review
without deciding which statement is true. A visible proposal changing saved Progress stays a suggestion until
accepted. Only the entire body can be checked. An unverified Settings or Preference note dated over a year ago
prompts a freshness question.

Open the other note to compare, Edit to correct, or use Not sure to defer. Review links a matching open question
and sends pending changes to Proposals. Keep this one records `supersedes` and the other note's `supersedes_rev`
through the signed review session, and keeps the other note as history. Undo removes that decision. A later edit
of that historical revision asks for confirmation again, and a new competing note is judged on its own. A
correction to the current note stands on its own revision.

The site's Review and the agent's Check and Work queries use the visible record. Agent `get` and `ask` context
include unresolved evidence with revision citations and mark history with `supersededBy`. Offline, only the
permitted local copy is available. Proposals need a connection.
