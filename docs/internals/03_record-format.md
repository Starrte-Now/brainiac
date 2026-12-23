# Record format

Each record is an OKF bundle (Open Knowledge Format v0.2): markdown files with typed front-matter, and a manifest that
declares the types. Any agent, Obsidian or `okflint` can read it without Kipi, and that is the promise this page
protects. A change a plain markdown reader can't follow is a format change. Examples use a fictional student, Nadia,
applying to TUM.

## The bundle

```
~/kipi/                                one record = one OKF bundle
├── okf-base.yaml                      the manifest: each type's version, fields, folder, headline and key
├── me.md                              who you are in your own words
├── facts/
│   ├── education/   bsc-northvale.md
│   ├── roles/       acme-intern-2025.md
│   └── tests/       ielts-2025-03.md  ielts-2026-11.md     one note per attempt
├── applications/    tum-msc-informatics-2027/application.md  sop-v3.md  cv-v2.md
├── people/  letters/  documents/  profiles/  links/
├── history/  identity/  health/  finance/                  grown on demand
├── diary/                                                  a note a day, in your own words
├── settings/  questions/
├── inbox/                                                  raw input for the filer
├── unorganized/                                            uploads not filed yet
└── .kipi/           state.db  index.db                    never synced
```

The tree is the record as the site sees it. A local copy leaves out sensitive notes and files unless that device opts
in, and Kipi never writes a vault document to it. In `.kipi/`, `state.db` holds pending changes with their base text
and must be kept. `index.db` is the search index and can be rebuilt.

## Files live beside their sidecars

- **Every file has a sidecar note** (Document or Photo): what it is, who issued it, when it expires, which fields it
  proves. Its `file:` is a path relative to the note, like a relation. The cloud finds the stored file by the resolved
  path. A local copy holds the file at that same path when the [contract](./01_contract.md) lets it (§5). A file first
  saved in the laptop's folder stays where the person saved it, so there the sidecar's `file:` names no file.
- **An upload gets a place and a sidecar in one transaction**, in `unorganized/`
  ([`vault.ts`](../../packages/base/src/vault.ts)). The person's filename can print a secret
  (`Passport_A1234567.pdf`), so it names nothing and no note holds it. It is kept on the file for the person only.
  The sidecar starts sensitive, titled "Uploaded document", with no `kind` until the person says what the file is.
  The same bytes uploaded again make no second sidecar.
- **Filing moves the file with its sidecar**, to where the unchanged `file:` resolves from the new folder. The cloud
  and a local copy therefore agree on what is still unorganized by the note's path alone.
- **Deleting the last sidecar removes its file** from the live record. Restoring the sidecar restores both within the
  [retention window](./01_contract.md). If another note took the original path, the site offers a new name in the
  same folder. If the file was uploaded again and moved meanwhile, the restored note links to its current path.

## A diary note holds what someone wrote

A `Diary` note is one day in the person's own words, a paragraph for each time they wrote
([`day-notes.ts`](../../packages/base/src/day-notes.ts)). Only they write its text, on the site. It is always sensitive,
and a form or a draft never gets it.

- **`took` says an agent went through it**: a list of `{line, note, said}`, with the person's exact words, the note they
  went to and what was recorded there. `[]` means there was nothing to take. No `took` means nobody has read it yet.
- **A day with `took` is closed.** What the person writes after that starts another note for the same day, so an agent
  never misses it and never reads the rest twice.

## Relations are relative paths that follow moves

Relations in front-matter are relative paths: readable, Obsidian-friendly, valid OKF. Every note also has a ULID `id`
for sync, and a relation by id never needs rewriting.

- **A move rewrites every reference in the same run.** When a note moves (by the person, an agent or `organize`), the
  record rewrites every reference to it, in front-matter and body links, and the moved note's own relations to live
  notes. Every copy receives the rewritten notes, and undoing the run moves it back.
- **A move on disk is a move in the record.** A note renamed or moved in Finder or Obsidian keeps its id and history,
  and the daemon follows moves from the record.

## What a type declares

- **Headline.** A template (`"{degree} · {institution} · {end|year}"`) that is the note's line in the overview. A part
  whose value is missing is left out, never guessed.
- **A date is as exact as its source.** `2026-11-02`, `2026-11` or `"2026"` (in quotes, since YAML reads a bare year as
  a number). Agents once had to give a day, so they made one up and a form later stated it as fact. `expires` and
  `deadline` still need a whole date, because reminders count days to them. An import treats dates as equal when they
  agree as far as both go, so a role filed to the day isn't added again from LinkedIn.
- **Key.** The fields that name one item (`[test, date]`). Two notes with equal keys are a conflict if they disagree
  and a duplicate if not. A type without a `key` is checked for neither.
- **Sources.** A Document's `extracted` mapping holds the values it prints. A note's source (`{resource, page,
  fields}`) names which of them it proves. The review checks compare the two field by field.
- **Questions.** A field's `ask` (`"When did your role at {org} end?"`) makes an empty value a question for the
  person. `current: true` says an item has no end yet. `not_applicable: [end]` stops questions about that field on
  that note. Agents' questions are `Question` notes in `questions/` ([questions](../user/questions.md)).
- **Held.** A type with `held: true` is a fact type. A connection's change to its existing values waits out the hold
  window ([`hold.ts`](../../packages/base/src/hold.ts)), and its folder is a held area ([the contract](./01_contract.md),
  §3).

## Names and events

- **Names are kebab-case `<what>-<when>`.** Portal file names (`Karim_Nadia_Transcript.pdf`) apply only when building
  a packet.
- **Paths clash as `pathKey` compares them** ([`paths.ts`](../../packages/core/src/paths.ts)): NFC-normalized and
  case-insensitive. `Résumé.md` in NFC and NFD, or `CV.md` and `cv.md`, are one path, so macOS, Windows and Linux
  copies agree.
- **One note per event.** Two IELTS attempts are two TestScore notes, and the newer one `supersedes` the older.
  "Current score" is a query, and history stays queryable.
- **Drafts are source, PDFs are output.** A `Draft` (a CV, resume, SOP, cover letter or essay) is a note in its
  application's folder, one per version (`cv-v2.md`). Its body is the text, and `claims` holds the value behind each
  number, date and name in it. Its PDF is rendered on demand and never stored. An application's `packet` lists the
  drafts and documents its portal takes. While the application is submitted, at interview or decided, the mutation
  path refuses any change to its drafts until it goes back to preparing.

## Edits keep the person's text

The stored form is the raw markdown. [`patch.ts`](../../packages/core/src/patch.ts) changes only the bytes of the node
it edits, so comments, key order, quoting and blank lines survive every save, including a save from an editor that
would reformat YAML.

- **New values are written in flow style on one line** (`{by: human}`, `[a, b]`). A new key goes at the end of its
  mapping, at that mapping's indentation.
- **An edit inside a flow collection rewrites the whole collection.** Editing `sections: {listening: 8.5}` brings its
  other values back in YAML's canonical form, so `8.0` becomes `8`. Block collections never do.
- **Removing the last key of a nested block mapping writes `{}`** (or `[]` for a list), so the field keeps its kind.
- **A section ends at the next heading of the same or a higher level.** Headings inside code fences don't count.

## Verification

```
# facts/tests/ielts-2026-11.md
---
id: 01JD7QA1...
type: TestScore
title: "IELTS Academic, November 2026"
test: ielts-academic
overall: 8.0
sections: {listening: 8.5, reading: 8.0, writing: 7.0, speaking: 7.5}
date: 2026-11-02
expires: 2028-11-02
supersedes: ielts-2025-03.md
sources:
  - {id: trf, resource: ../../documents/ielts-trf-2026.md, page: 1, fields: [overall, sections, date]}
verified: {by: human, at: 2026-11-03, rev: 2, fields: [overall, sections]}   # void if those values change
---
```

A source is what it says: its `resource`, `page` and `fields`. The `id` above is a label for people. Nothing requires
it or reads it, and two identical sources are the same source twice.

`verified.fields` names the values the person checked. A note with no value fields shows its body on the review card
instead, and Correct records `fields: [], body: true`. Approvals then guard the body byte for byte, as they guard a
checked value ([the contract](./01_contract.md), §4). So moving a note the body links to (which rewrites the link)
needs approval, and so does a laptop editor that only changes line endings.

- **An edit drops the checks it made stale**, once it is approved: the changed values leave `fields`, and a changed
  body drops `body: true`. The other checks stay. A new value is unchecked until the person checks it, so it no longer
  needs approval either. Changing any value of a ProjectClaim drops its whole check. A move keeps every check, since
  it only rewrites links.
- **`body` is a flag of its own**, so a front-matter field named `body` is never taken for it.
- **A checked body stays checked.** It keeps showing on the card after the note gains a value field, and Correct then
  checks both.
- **Empty `fields` without `body: true` checks nothing.**
- **Malformed `fields` covers everything for approvals.** `fields` that isn't a list of names covers every field and
  the body. `get` and `ask` still tell agents the body is checked only for `body: true`.

## Requirements

```
# applications/tum-msc-informatics-2027/application.md
---
id: 01JD7Q8M...
type: Application
title: "TUM MSc Informatics, Winter 2027"
deadline: 2027-05-31
portal_login: secret:portal.tum
status: preparing
requirements:
  - need: "IELTS 6.5 or higher, valid on the deadline"
    check: {type: TestScore, test: ielts-academic, field: overall, gte: 6.5, valid_on: deadline}
  - need: "Two recommendation letters"
    check: {type: Letter, for: this, status: received, count_gte: 2}
  - need: "Motivation for the specialization (portal question 4)"
    check: manual                                                   # free text: you tick it
---
```

A requirement is "met" only when its check passes on the current notes, or when you tick a manual one with
`done: true`. Thresholds, counts and validity dates are evaluated, never guessed from text. `need` is words for the
person. An untyped check (`check: "IELTS 6.5"`) is refused when the note is saved.

A check passes when at least `count_gte` notes match. A note matches when:

- it is of the check's `type`, and the check's other keys equal the note's (`test`, `kind`, `status`);
- its `field` is within the check's bounds (`gte`, `lte`, `gt`, `lt`);
- it is not expired on the application's `valid_on` date, or today without one;
- its `for` names the application, when the check says `for: this`;
- nothing supersedes it.

An application without the date its check names meets nothing rather than guess one. Its status runs
`researching → preparing → submitted → interview → decision`, and at `decision` nothing relies on its items any more.
A Letter's status runs `to-ask → requested → sent → received`. `sent` is the referee's word and `received` the
portal's, so only `received` meets a letters check like the one above.

`query` and `get` hand an application's checks to agents, and the site judges them in the browser over its synced
copy. Both run `requirementsOf` ([`review.ts`](../../packages/core/src/review.ts)) over the same rules. A
connection that can't see every note a check needs gets `unsure` for it where the site, seeing everything, may show
it met ([`applications.ts`](../../packages/base/src/applications.ts)).

## The knowledge graph

Notes are nodes. Edges come from:

- front-matter relations: any value that is a relative `.md` path or a note id, whatever its field's kind (`proves`,
  `for`, `supersedes`, `referee`, a source's `resource`);
- body links (`[text](path.md)`);
- `meets`, which exists only while a requirement check passes.

Edges are read from the note when a query follows them, so they are always the current revision's. A relative path
resolves the way approvals resolve `supersedes`.

![Knowledge graph example: the TUM application in the center links to the transcript document, the IELTS score, a letter (status) written by Dr Okafor, the SOP draft, and a missing APS certificate. The transcript proves the BSc education fact, and the SOP cites a project and a paper.](./images/knowledge-graph.svg)

- "What's still missing for TUM?" Requirements whose check fails: the APS certificate and a second letter.
- "Which applications break if my IELTS expires?" Checks with `valid_on` after the expiry date.
- "What proves my CGPA?" The source with `fields: [cgpa]`, its document and page.

## Grades

Grades are sensitive wherever they sit ([the contract](./01_contract.md), §5). What a note holds decides, whatever
its folder (`holdsGrades` in [`growth.ts`](../../packages/core/src/growth.ts)). A note holds grades when it:

- is an Education note, where a CGPA, its scale and course marks live, in fields or the body;
- is a TestScore;
- sets a field in `GRADE_FIELDS` anywhere in its fields, like a Course with a grade;
- carries a grade's value under the field it names: a Draft claim citing `cgpa`, a Question's `was`, `suggested` or
  `answer` for one, or a transcript's `extracted: {cgpa: 3.82}`.

A field only _named_ holds nothing: a source's `fields: [cgpa]`, or a question still asking. A glossary term mapped to
words holds nothing either: `CGPA: GPA` is a word, `CGPA: 3.82` a grade. A question with no field whose answer is a
grade can't be told from its fields, so the asker marks it sensitive. A note is seen whole or not at all, so a default
connection sees no degree either.

The record applies this on every write:

- **A note holding grades is created sensitive**, whatever the writer asked, and so is any note created in a
  sensitive area such as `facts/tests/` (`startsSensitive`).
- **A note that gains grades turns sensitive in the same transaction.** That covers a normal note that gains grades,
  is restored holding them (`put` on a tombstone, or undo), or is deleted in the batch that gave it them. It gets
  class-change revisions of its own, which make it and the questions about it sensitive. Undoing the edit takes the
  grade away without a passkey and keeps those classes.
- **Only the person loosens a class**, with `classify` and a passkey. No undo loosens a note holding grades, or the
  questions about it.
- **A batch and `organize` check once every edit has landed.** A note made sensitive early would refuse a later edit
  of a question about it, or a move's rewrite of its links.
- **A held change that gives a note grades and then conflicts is sensitive itself.** It shows the grade, which never
  landed.
- **A loosened note stays loosened until a new grade arrives.** A live note that already held grades keeps its class
  through edits that add no new grade field or quoted grade.
- **A draft quoting a grade must be sensitive** (`draft` checks it). A sent draft can still be made sensitive, since
  that changes no word the portal has.

On a laptop, the offline copy reads a cached normal note holding grades, and the questions about it, as sensitive,
and leaves them out where the laptop keeps no sensitive notes. That is stricter than the record for a note the person
loosened. The `kipi hook` keeps Claude Code's file reads out of `facts/education` and the sensitive areas. On a laptop
that keeps sensitive notes, a graded note in another folder is as readable on disk as any note the person classified.

## Structure that grows

When something worth keeping fits no type (travel history for a visa, a patent, a driving license), Kipi picks or
designs the right type and folder, shows the plan, and creates it once the person approves.

| Area                             | Holds                                                                    | Default class                       |
| -------------------------------- | ------------------------------------------------------------------------ | ----------------------------------- |
| `facts/`                         | Things the person did: Role, Paper, Project, Award, Talk, Patent, Course | normal                              |
| `facts/tests/`                   | Scored exams, one note per attempt                                       | sensitive                           |
| `history/`                       | What forms ask about: Trip, Address, Gap                                 | sensitive                           |
| `identity/` `health/` `finance/` | IdDocument, License, Visa, Vaccination, FundsProof                       | sensitive, plus secrets for numbers |
| `people/` `letters/`             | Person (referee, advisor, family for visa forms), Letter (status only)   | sensitive                           |

### Choosing a type

Every record starts with the catalog types in `STARTER_TYPES` ([`schema.ts`](../../packages/core/src/schema.ts)). A
note of a type the record doesn't have is checked against nothing. It is kept while the record has no manifest (a
vault with its own types) and stays editable after. Once there is a manifest, no write makes another, and new types
come through `organize`.

1. **Fits an existing type?** Use it.
1. **A variant?** Add a `kind` value or one optional field, not a new type.
1. **In the shared catalog?** Reuse it (`catalog: trip@2`), with its vetted fields, relations and headline (`CATALOG`
   in `growth.ts`). An entry changes only by adding the next version.
1. **Truly new?** Only when `newTypeIssues` finds none: enough fields of its own, a folder outside what Kipi keeps, and
   a name the catalog doesn't have. Otherwise it stays a built-in `Fact` with tags.
1. **Place it** in the matching area with that area's class. A note `organize` places in a sensitive area becomes
   sensitive in the same run.

### Versioned schemas

- **Every manifest change is a new version, made only through `organize`**
  ([`organize.ts`](../../packages/base/src/organize.ts)). The person signs the whole run, with the notes it moves or
  converts. Comments in `okf-base.yaml` survive, though the YAML library may move one onto its own line.
- **Concurrent changes merge or stop, never union.** A change names the version it was made from. Made from an older
  one, it merges with what changed since, setting by setting and field by field (`mergeType`), so two agents adding
  different fields both land. When both changed the same field or setting, nothing merges: the agent reads the schema
  again and replans.
- **A change can't break notes.** One that would make a note stop meeting its type is refused, naming the notes the
  caller can see. Only what the change breaks counts. A note of a type the record never declared has no schema before
  or after, and a field that already failed isn't the change's doing, so neither blocks an unrelated type. Undoing the
  run that added a type is refused while notes of that type exist.
- **Undo is per run.** `undo` takes back an organize run's notes, then its types, with the person's signature. A type
  changed again since blocks the whole undo.
- **Each run tests itself.** After an organize, a question built from a placed note's type and title, asked the way
  `ask` asks it, must find that note among the first hits, as the caller and over what it may see (`selfTest`). It
  asks about up to 20 notes the run placed or whose type changed. A miss is in the answer with the
  run's undo, and `missedBefore` says how many it already missed before the run.
- **New types reach every surface without a reload.** Site forms, search fields and `describe` output follow the
  manifest. Every open socket except a selected connection's hears that the manifest changed, never its text. An open tab reads `/api/schema` again,
  and a daemon says hello again for the welcome that carries it. A tab that was offline reads it again when it comes
  back.
- **Tidying is on request, and Kipi says when.** Folder splits, merges and misfile fixes are suggestions inside
  `organize`, not a background job.
  - The `misfiled` check flags a Fact that sits in another type's folder or holds the fields that make one
    (`betterType` in [`filing.ts`](../../packages/core/src/filing.ts)), since a query for that type leaves it out.
    `create` says the same as a `hint` when it saves one. No model runs.
  - The weekly email counts misfiled and duplicate notes once there are five (`TIDY_FROM`), naming none.
  - The "Tidy my record" prompt plans the fixes from those checks as one `organize` the person approves.

See the [glossary](./00_glossary.md) for shared terms.
