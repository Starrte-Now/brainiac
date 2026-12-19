# Customization

Types, folders, headlines, views, collections, vocabulary, review cadence and output style are all per person.
They are notes in the record, so they sync, keep history and travel with an export. You or Claude edit them
through the same tools.

```
settings/
├── agents.md        house rules for every agent: names, tone, what never to claim
├── glossary.md      your words: "CGPA = GPA", "NTU = Northvale Technical University"
├── views.md         overview grouping, saved filters, collections, pins
├── review.md        review cadence, which detectors run, question cap
└── outputs.md       CV template, spelling, date style, page limits, photo by country
```

Each is a `Settings` note (a built-in type) whose `kind` names it. `describe` hands all of them to the agent,
which follows them. The glossary's `terms` map a word to what it also means
(`terms: {NTU: Northvale Technical University, GPA: [CGPA]}`), and search reads them both ways
([Retrieval](../../internals/retrieval.md)). The other settings are words for agents. Kipi doesn't run
anything from them yet.

**Settings never grant access.** Settings notes hold preferences only. Agent levels, token scopes and privacy
loosening live in the DO's security tables and change only through approvals.

**`me.md`** is who you are in your own words, a `Me` note Kipi never writes. `describe` puts a summary from
your record before it: each fact type's current items and your open applications, as headlines linking to their
notes. The summary is built when Claude reads it, from what that connection may see, so it can't go stale. A
connection without the sensitive scope never gets your scores there.

## "Claude, organize my record"

Kipi runs no model, so your Claude makes the plan: the types to add or change and the notes to convert or
move. `organize` checks the plan (the catalog, the 3-field rule, the areas, the versions), shows it as one
approval, and applies it as one run. Views, glossary words and collections are settings notes your Claude edits
with `create` and `update`. Fixes come from `query {type: "Check"}`.

```
You: "Get my record ready for backend jobs in Berlin, and organize the projects."
organize { types: [...], notes: [...], dry_run: true }   (views, words and sets: create and update)
→ 1. Views     a "jobs" view, Application kind "job" with pipeline statuses, a German-style resume template
  2. Folders   projects/ → projects/backend (6), projects/mobile (4), projects/ml (4); references rewritten
  3. Fixes     2 duplicates to merge · 3 projects with no source · 1 role with no end date
  4. Words     glossary: "Werkstudent", "Lebenslauf" = resume
  5. Sets      collection "backend evidence" (9 items, ranked)
You: "Do 1, 2, 4, 5. Show me the fixes one by one."
→ approval link (moves 14 notes) → applied as run r_311 → fixes open as a review session
```

- **Undo a run**: `undo r_311` applies the inverse of each change in reverse order, types included, with your
  passkey. A field you edited since then becomes a conflict instead of being overwritten. Your other edits are
  kept.
- **Retrieval stays right**: retrieval keys on ids, types and fields. Moves rewrite references. A renamed field
  re-indexes only that type. Your glossary feeds query rewriting.
- **Self-test after structural changes**: after every `organize`, Kipi asks one question from your record
  for each note the run placed or retyped, up to 20 (`SELF_TEST` in `organize.ts`). The question is the note's type and title, asked the way `ask` asks
  it, and must find its note in the first 8 hits. A miss shows in the run's answer, which offers the undo.
