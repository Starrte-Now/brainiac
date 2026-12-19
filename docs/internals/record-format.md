# Record format

## Structure: an open knowledge bundle

Each record is an OKF bundle (Open Knowledge Format v0.2): markdown files with typed front-matter, and a manifest that declares the types. Any agent, Obsidian or `okflint` can read it without Kipi. Examples use a fictional student, Nadia, applying to TUM.

```
~/kipi/                                one record = one OKF bundle
├── okf-base.yaml                      manifest: schema_version, types (versioned), relations, headlines
├── me.md                              who you are in your own words; describe puts a summary from the record before it
├── profile.md
├── facts/
│   ├── education/   bsc-northvale.md
│   ├── roles/       acme-intern-2025.md
│   ├── papers/      swahili-ner-2026.md
│   ├── projects/    library-seat-finder.md
│   └── tests/       ielts-2025-03.md  ielts-2026-11.md     one note per attempt
├── applications/    tum-msc-informatics-2027/application.md  sop-v3.md  cv-v2.md
├── people/          dr-okafor.md
├── letters/         okafor-tum.md                          status only in the MVP
├── documents/       transcript-bsc.md   files/transcript-bsc.pdf
├── profiles/        github.md  linkedin.md
├── links/           daad-scholarship-database.md
├── history/  identity/  health/  finance/                  grown on demand
├── decisions/  signals/  settings/
├── inbox/                                                  raw input for the filer
└── .kipi/           state.db  index.db                    never synced: pending changes with their base text (keep) · search index (rebuildable)
```

`index.md` per folder and `log.md` are generated on each machine and never synced, so they can't conflict. The tree is the record as the site sees it. A laptop copy leaves out sensitive folders unless that device opts in, and never holds vault-document files.

### How files are organized

- **Every file has a sidecar note** (Document or Photo): what it is, who issued it, when it expires, which fields it proves. Its `file:` is a path relative to the note, like a relation. The cloud finds the stored file by the resolved path (`files.path`), and a laptop copy keeps the file at that path, so both name one file.
- **Uploads** get a place and a sidecar in one transaction: `unorganized/files/upload-<day>-<id>.<ext>` beside `unorganized/upload-<day>-<id>.md`. The person's filename can print a secret (`Passport_A1234567.pdf`), so it names nothing and no note holds it. It is kept on the file for the person only. The sidecar starts sensitive, titled "Uploaded document", with no `kind` until the person says what the file is. The same bytes uploaded again make no second sidecar. For an unclassified or vault file, a laptop copy writes only the sidecar to disk. Older uploads get a sidecar in `unorganized/` too.
- **Filing moves the file with its sidecar**, to where the unchanged `file:` resolves from the new folder (`files/` beside it). So the cloud and a copy agree on what is still unorganized by the note's path alone.
- **Deleting** the last sidecar removes its file from the live record. Recently deleted restores both for 30 days. If another note took the original path, the site offers a new name in the same folder. If the file was uploaded again and moved meanwhile, the restored note links to its current path.
- **Relations are relative paths** in front-matter: readable, Obsidian-friendly, valid OKF. Every note also has a ULID `id` for sync, and a relation by id never needs rewriting. When a note moves (by you, an agent or `organize`), the DO rewrites every reference to it, in front-matter and body links, and its own relations to live notes, in the same run. Every copy receives the rewritten notes, and undoing the run moves it back. The daemon moves the file to follow. A note renamed or moved on disk (Finder, Obsidian) moves in the record the same way, keeping its id and history.
- **Headlines and keys.** A type's `headline` template (`"{degree} · {institution} · {end|year}"`) is its line in the overview. A part whose value is missing is left out, never guessed. Its `key` (`[test, date]`) names one item: two notes with equal keys are a conflict if they disagree, a duplicate if not. A type without a `key` is checked for neither.
- **Sources.** A Document's `extracted` mapping holds the values it prints. A note's source (`{resource, page, fields}`) names which of them it proves. The detectors compare the two field by field.
- **Questions.** A field spec's `ask` (`"When did your role at {org} end?"`) makes an empty value a question for the person. `current: true` says an item has no end yet. `not_applicable: [end]` stops questions about that field on that note. Agents' questions are `Question` notes in `questions/` ([Questions](../product/features/questions.md)).
- **Held types.** A type with `held: true` in `okf-base.yaml` is a fact type. A connection's change to its existing values waits out the hold window, and its folder is a held area ([the contract](contract.md), §3).
- **Names** are kebab-case `<what>-<when>`. Portal file names (`Karim_Nadia_Transcript.pdf`) apply only when building a packet. Filenames are normalized to Unicode NFC and checked case-insensitively for clashes, so macOS, Windows and Linux copies agree.
- **One note per event.** Two IELTS attempts are two TestScore notes, and the newer one `supersedes` the older. "Current score" is a query, and history stays queryable.
- **Drafts are source, PDFs are output.** A `Draft` (a CV, resume, SOP, cover letter or essay) is a note in its application's folder, one per version (`cv-v2.md`). Its body is the text, and `claims` holds the value behind each number, date and name in it. Its PDF is rendered on demand and never stored. An application's `packet` lists the drafts and documents its portal takes, each `{item, name}`. While the application is submitted, at interview or decided, the mutation path refuses any change to its drafts until it goes back to preparing.

### How edits keep your text

The stored form is the raw markdown. `patch` in `packages/core` changes only the bytes of the node it edits, so comments, key order, quoting and blank lines survive every save.

- Setting a field to the value it already has changes nothing. A changed scalar is rewritten in place.
- New values are written as one line in flow style (`{by: human}`, `[a, b]`). Text with line breaks becomes one double-quoted line. A new key goes at the end of its mapping, at that mapping's indentation.
- An edit inside a flow collection (`sections: {listening: 8.5}`) rewrites the whole collection, so its other values come back in YAML's canonical form (`8.0` becomes `8`). Block collections never do.
- Removing the last key of a nested block mapping writes `{}` (or `[]` for a list), so the field keeps its kind.
- A section is the text under a heading up to the next heading of the same or a higher level. Headings inside code fences don't count.
- Validation errors name the field, the allowed values and an example, from the type in `okf-base.yaml`.

### Example notes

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
trf_number: "26GB001234KARN001A"                # sensitive like the rest of this note
supersedes: ielts-2025-03.md
sources:
  - {id: trf, resource: ../../documents/ielts-trf-2026.md, page: 1, fields: [overall, sections, date]}
verified: {by: human, at: 2026-11-03, rev: 2, fields: [overall, sections]}   # void if those values change
---
```

`verified.fields` names the values the person checked. A note with no value fields shows its body on the review card instead, and Correct records `fields: [], body: true`. Approvals then guard the body byte for byte, as they guard a checked value ([the contract](contract.md), §4). So moving a note the body links to (which rewrites the link) needs approval, and so does a laptop editor that only changes line endings.

- `body` is a flag of its own, so a front-matter field named `body` is never taken for it.
- A checked body keeps showing on the card after the note gains a value field, and Correct then checks both.
- Empty `fields` without `body: true` checks nothing.
- `fields` that isn't a list of names covers every field and the body for approvals. `get` and `ask` still tell agents the body is checked only for `body: true`.

```
# applications/tum-msc-informatics-2027/application.md
---
id: 01JD7Q8M...
type: Application
title: "TUM MSc Informatics, Winter 2027"
kind: university
deadline: 2027-05-31
portal: "https://campus.tum.de"
portal_login: secret:portal.tum
status: preparing
requirements:
  - need: "Bachelor transcript"
    check: {type: Document, kind: transcript}                       # deterministic check
  - need: "IELTS 6.5 or higher, valid on the deadline"
    check: {type: TestScore, test: ielts-academic, field: overall, gte: 6.5, valid_on: deadline}
  - need: "Two recommendation letters"
    check: {type: Letter, for: this, status: received, count_gte: 2}
  - need: "Motivation for the specialization (portal question 4)"
    check: manual                                                   # free text: you tick it
---
```

A requirement is "met" only when its check passes on the current notes, or when you tick a manual one with `done: true`. Thresholds, counts and validity dates are evaluated, never guessed from text. `need` is words for you. An untyped check (`check: "IELTS 6.5"`) is refused when the note is saved.

A check passes when at least `count_gte` notes match. A note matches when:

- it is of the check's `type`, and the check's other keys equal the note's (`test`, `kind`, `status`);
- its `field` is within the check's bounds (`gte`, `lte`, `gt`, `lt`);
- it is not expired on the application's `valid_on` date, or today without one;
- its `for` names the application, when the check says `for: this`;
- nothing supersedes it.

An application without the date its check names meets nothing rather than guess one. Its status runs `researching → preparing → submitted → interview → decision`. At `decision`, nothing relies on its items any more.

A `Letter` names its `referee` (a `Person` note) and the application it is `for`. Its `status` runs `to-ask → requested → sent → received`. `sent` is the referee's word and `received` the portal's, so only `received` meets a letters check like the one above.

`query` and `get` hand an application's checks to agents. The site's note pane judges them in the browser over its synced copy, and you tick manual ones there. Both run `requirementsOf` (`packages/core/src/review.ts`), so they never disagree.

### The knowledge graph

Notes are nodes. Edges come from:

- front-matter relations: any value that is a relative `.md` path or a note id, whatever its field's kind (`proves`, `for`, `supersedes`, `referee`, a source's `resource`);
- body links (`[text](path.md)`);
- `meets`, which exists only while a requirement check passes.

Edges are read from the note when a query follows them, so they are always the current revision's. A relative path resolves the way approvals resolve `supersedes`.

![Knowledge graph example: the TUM application in the center links to the transcript document, the IELTS score, a letter (status) written by Dr Okafor, the SOP draft, and a missing APS certificate. The transcript proves the BSc education fact; the SOP cites a project and a paper.](../assets/knowledge-graph.svg)

- "What's still missing for TUM?" Requirements whose check fails: the APS certificate and a second letter.
- "Which applications break if my IELTS expires?" Checks with `valid_on` after the expiry date.
- "What proves my CGPA?" The source with `fields: [cgpa]`, its document and page.

## Structure that grows: new kinds of info get the right place

When something worth keeping fits no type (travel history for a visa, a patent, a driving license, music grade exams), Kipi picks or designs the right type and folder, shows the plan, and creates it once you approve.

| Area                             | Holds                                                                           | Default class                     |
| -------------------------------- | ------------------------------------------------------------------------------- | --------------------------------- |
| `facts/`                         | Things you did: Role, Paper, Project, Award, Volunteering, Talk, Patent, Course | normal                            |
| `facts/tests/`                   | Scored exams, one note per attempt                                              | sensitive                         |
| `history/`                       | What forms ask about: Trip, Address, Gap                                        | sensitive                         |
| `identity/` `health/` `finance/` | IdDocument, License, Visa, Vaccination, FundsProof                              | sensitive (+ secrets for numbers) |
| `people/` `letters/`             | Person (referee, advisor, family for visa forms), Letter (status only)          | sensitive                         |

### Grades

Grades are sensitive wherever they sit ([the contract](contract.md), §5). What a note holds decides, not its folder (core `holdsGrades`). A note holds grades when it:

- is an Education note, where a CGPA, its scale and course marks live, in fields or the body;
- sets `cgpa`, `gpa`, `grade`, `grades`, `marks`, `class_rank` or `score` anywhere in its fields, like a Course with a grade;
- carries a grade's value under the field it names: a Draft claim citing `cgpa` or `extracted.cgpa`, a Question's `was`, `suggested` or `answer` for one, or a transcript's `extracted: {cgpa: 3.82}`.

A field only _named_ holds nothing: a source's `fields: [cgpa]`, or a question still asking. A glossary term mapped to words (Settings `kind: glossary`) holds nothing either: `CGPA: GPA` is a word, `CGPA: 3.82` a grade. A question with no field whose answer is a grade can't be told from its fields, so the asker marks it sensitive. A note is seen whole or not at all, so a default connection sees no degree either.

The record applies this on every write:

- A note holding grades is created sensitive, whatever the writer asked.
- A normal note that gains grades, is restored holding them (`put` on a tombstone, or undo), or is deleted in the batch that gave it them, gets class-change revisions of its own in the same transaction. They make it, and the questions about it, sensitive. Undoing the edit takes the grade away without a passkey and keeps those classes.
- Only the person loosens a class, with `classify` and their passkey. No undo loosens a note holding grades, or the questions about it.
- A batch and `organize` check once every edit has landed. A note made sensitive early would refuse a later edit of a question about it, or a move's rewrite of its links.
- A held change that gives a note grades and then conflicts is sensitive itself: it shows the grade, which never landed.
- A live note that already held grades keeps its class through edits that add no new grade field or quoted grade. A note the person loosened stays loosened until a new grade arrives.
- A draft quoting a grade must be sensitive (`draft` checks it). A sent draft can still be made sensitive, since that changes no word the portal has.

The `classifyGrades` migration reclassified older records through the mutation path. It ran one `classify` per note that holds or ever held grades (undo and conflicts show a reader its history), questions first, tombstones included (keeping the upload their restore follows). Open held changes on those notes moved to the new rev with all their later steps, since only the class changed. One that would give a note grades was replanned to set the classes its release sets, the questions' included, so it still lists for the right connections and lands.

On a laptop, the index migrates its schema only (`migrate(sql, { data: false })`). The offline copy reads a cached normal note holding grades, and the questions about it, as sensitive, and leaves them out where the laptop keeps no sensitive notes. That is stricter than the record for a note the person loosened. The `kipi hook` keeps Claude Code's file reads out of `facts/education` and the sensitive areas. On a laptop that keeps sensitive notes, a graded note in another folder is as readable on disk as any note the person classified.

### Choosing a type

Every record starts with three catalog types, Education, Role and TestScore (`STARTER_TYPES` in `packages/core/src/schema.ts`): what a LinkedIn export, a CV and a first conversation are made of. Their notes are checked from the first write, and unlike other built-in types the person can change them with `organize`, from version 1. A note of a type the record doesn't have is checked against nothing. It is kept while the record has no manifest (a vault with its own types) and stays editable after. Once there is a manifest, no write makes another, and new types come through `organize`.

1. **Fits an existing type?** Use it.
1. **A variant?** Add a `kind` value or one optional field, not a new type.
1. **In the shared catalog?** Reuse it (`catalog: trip@2`), with its vetted fields, relations and headline (`CATALOG` in `packages/core/src/growth.ts`). An entry changes only by adding the next version.
1. **Truly new?** Only with 3+ fields of its own (title, tags, sources and the like don't count), or its own dates and a status, and a folder outside Kipi's own (`inbox/`, `questions/`, `unorganized/`, `settings/`). Otherwise it stays a built-in `Fact` with tags. A name the catalog has must come from the catalog.
1. **Place it** in the matching area with that area's class. A note `organize` places in a sensitive area becomes sensitive in the same run.

```
"For the Schengen visa I need my travel history: Japan, March 2024 for ACL; Thailand, Dec 2023."
New type   Trip (catalog trip@2)  →  history/travel/
Fields     country, city?, purpose [study, work, conference, tourism, family, transit], start, end
Relations  for → Talk | Application,  proved_by → Document
Notes      jp-2024-03-acl.md, th-2023-12.md;  convert 2 Facts that look like trips? [yes / pick / no]
Unlocks    Schengen requirement "travel history, last 10 years" now checks
```

- **Versioned schemas.** Every type has a version. Every manifest change is a new `schema` row in the run that made it (`packages/base/src/organize.ts`), only through `organize`, signed by the person whole with the notes it moves or converts. Comments in `okf-base.yaml` survive, though the YAML library may move one onto its own line.
- **Concurrent changes merge or stop.** A change names the version it was made from. Made from an older one, it merges with what changed since, setting by setting and field by field (`mergeType`), so two agents adding different fields both land. When both changed the same field or setting (same name, another kind or other values), nothing merges: the agent reads the schema again and replans. Never a silent union.
- **A change can't break notes.** One that would make a note stop meeting its type is refused, naming the notes the caller can see. Only what the change breaks counts. A note of a type the record never declared (a vault's own Decision or Signal, from before the record had types) has no schema before or after, and a field that already failed isn't the change's doing, so neither blocks an unrelated type. Undoing the run that added a type is refused while notes of that type exist: they would lose a schema, not lack one they never had.
- **Undo per run.** `undo` takes back an organize run's notes, then its types, with the person's signature. A type changed again since blocks the whole undo.
- **Self-test.** After each organize, a question from a placed note's type and title, asked as `ask` asks it, must find that note in its first 8 hits, as the caller, over what it may see. A miss is in the answer with the run's undo.
- **What follows on its own.** Site forms, search fields and `describe` output. Every open socket hears `manifest` (that it changed, never its text). An open tab reads `/api/schema` again, and a daemon says hello again for the welcome that carries it, so a new type reaches forms and the offline copy without a reload. A tab that was offline reads it again when it comes back.
- **Tidy on request.** Folder splits, merges and misfile fixes are suggestions inside `organize`, not a background job.
