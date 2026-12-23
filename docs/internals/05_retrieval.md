# Retrieval

One pipeline, from `packages/base`, indexes and searches the record in the cloud and in a laptop's local copy.
Exact lookups are exact by construction, and search ranks only what the caller may already read. Kipi runs no model
to answer: the person's own agent writes the answer, and one call checks its numbers and dates against the record.
The ranking lives in [`search.ts`](../../packages/base/src/search.ts), and the tools that call it in
[`tools.ts`](../../packages/base/src/tools.ts).

## Authorization comes first: one projection for every read

`project(note, principal)` in [`project.ts`](../../packages/base/src/project.ts) alone decides which fields, body and
files a caller may see. `query`, `search`, `get`, `related`, `describe`, history, file URLs, `ask` context and every
cache use it. The index is built so it can't leak:

- **Chunks never mix privacy classes.** A note's chunks (its fields and body together) go in its class's family,
  normal or sensitive, each with its own full-text table and vector set. Search runs only over the families the
  caller may see, before ranking.
- **A note is seen whole or not at all.** One sensitive value hides the whole note from a caller without the scope.
  Classes per field would make every read, the sync feed, proposals and caches handle a partial note, and need chunks
  per field so search can't reveal a cut value. That waits until a real record holds a note that should be half
  visible.
- **Scopes filter before search.** A token's scopes ("Education and Roles only") filter the note list before search.
- **Secrets and vault documents are never indexed.**
- **Restrictions apply at once.** Deleting a note or making it sensitive replaces its chunks and vectors in the same
  transaction (`putChunks`), before any re-index job. A token's scopes apply to every search in SQL and again in
  `project`, so narrowing one takes effect on the next call. Every hit is also checked again against the note's
  current class and the caller's current scopes before ranking. A short gap in results during the re-index is
  accepted. A leak isn't.
- **Canary tests.** Fixture values planted in sensitive fields must never appear in any tool output, snippet,
  embedding neighbor or cache entry for a principal without access.

## Ingest runs after the commit

A mutation commits, then a job in the [jobs outbox](./02_architecture.md) extracts, normalizes, chunks and embeds.
The result installs only if the note's revision still matches, so an old result never lands over a newer edit.

- **Search holds exactly what the checks read.** A file's text is extracted and the vault's checks run over all of it
  before anything is indexed. Every value keeps its page. What a file must pass before its text is searched (PDFs
  that can show more than their text, invisible text layers, photos and scans) is in
  [Security, Files](./07_security.md). A photo or scan is never searched. Its OCR text exists only for the checks,
  and reading a photo is the person's own Claude's job, through `photos`.
- **A failed extraction says so.** A file job retries a few times (`MAX_ATTEMPTS` in
  [`jobs.ts`](../../packages/base/src/jobs.ts)), then the file's page says reading failed and offers to read it
  again. The file stays viewable.
- **Fields are searchable as text.** Front-matter is flattened into a sentence ("IELTS Academic overall 8.0, writing
  7.0, expires 2028-11-02") before chunking.
- **Chunks follow the note's shape, with no model call.** A short note is one chunk. A long body (`LONG_BODY`) is
  one chunk per H2. A cleared file is one chunk per page. A template header names the note and type ("[TestScore ·
  IELTS Academic, Nov 2026]") or a file's kind and page ("[transcript · page 2]").
- **Embeddings come from the cloud embedding model** (`EMBED_MODEL`), stored as int8 with the model's name. Chunks go
  in as documents and questions as searches, with the model's task prefixes, cut so no script passes the model's
  input window.
- **Why this model.** It was chosen on the retrieval eval against two alternatives. It found the most answers
  through both `search` and `ask`, kept every paraphrase and every Bangla-English question, and cost a seventh of the
  runner-up. A reranker over the fused results lost answers, so there is none until the eval shows a real gain.
- **Re-indexing is lazy.** Changing the model, chunking or extraction (`INDEX_VERSION` in `jobs.ts`) re-indexes the
  record in the background on its next wake. Old chunks carry search meanwhile, by keyword alone after a model
  change until new vectors land. After an extraction change, a file's pages leave search until the new extraction
  judges them again.

### Local copies

- **A copy holds notes, and the pages of the files on that laptop.** It holds the last-synced notes, the text of each
  file the folder has from the record ([sync engine](./04_sync-engine.md#files)), and the laptop's own vectors for both.
  Any other file's pages are found only online. Sensitive chunks and their vectors go only to devices that keep
  sensitive notes, and a file's pages answer only while a note in the copy names the file.
- **Online, the laptop forwards.** `kipi mcp serve` sends calls to the record. Offline, the reads in `OFFLINE_READS`
  ([`tools.ts`](../../packages/base/src/tools.ts)) answer from the copy. If the connection can read sensitive notes
  the device doesn't keep, the offline answer marks them `cloudOnly`.
- **Offline edits become searchable once synced**, by keyword first and by meaning once embedded.
- **The laptop runs its own model**, quantized and pinned by SHA-256 per file in
  [`model.ts`](../../apps/cli/src/model.ts), on ONNX Runtime's WebAssembly with SIMD. Through the compiled CLI it ran
  on macOS ARM64, Linux ARM64 (glibc) and Linux x64. Its threads start from a compiled binary on Windows too, in CI,
  where the model itself is unverified. An emulated x64 runtime without AVX
  couldn't run it, and search stayed keyword-only.
- **The model downloads on first use** into the CLI data folder, and each file is checked against its pinned hash
  before loading. A failed or stalled download is discarded and retried with backoff. `kipi doctor` reports coverage
  and model failures. `kipi search --offline-model off` removes the model and stops downloads.
- **Offline vectors live in `index.db`**, keyed by model, note id and chunk text. The daemon embeds the record's
  version of each note the device keeps, in the background. A synced delete or loss of access removes a note's
  vectors as soon as the index can be written. Sync continues if the index is locked, and the daemon retries the
  purge.
- **Offline ranking needs every note's vectors.** It embeds the question, in a separate worker, only when every note in
  the caller's scope has them, then uses the shared ranking. A document's pages don't count, since one takes the daemon
  about 2 s on one thread: it embeds the notes first, then a few pages at a time, and until then a page is found by its
  words alone. Otherwise, or with no model, it falls back to
  `mode: "keyword"` and says so.

### Languages

- FTS5's `unicode61` cut Bangla and Hindi words at every vowel sign and virama, so `কম` matched inside `কম্পিউটার`.
  The tokenizer keeps combining marks inside words (the FTS migrations in
  [`schema.ts`](../../packages/base/src/schema.ts)).
- Text and questions are folded before FTS5: NFC, then Arabic harakat, tatweel and zero-width joiners removed. A
  vocalized Arabic word matches the plain one, and Bangla র‍্য or a Persian word with a ZWNJ isn't cut at the joiner.
  A trigram index wasn't needed, and wouldn't help Arabic, where the marks sit between letters.
- English is stemmed (FTS5's `porter`): "courses" finds "course". Only English endings are cut, so other scripts stay
  whole. It misses what isn't an ending ("built" for "build"), which meaning covers in the cloud.
- Search reads a note's current text in JS (which section holds the words, where a snippet starts), so
  [`stem.ts`](../../packages/base/src/stem.ts) must cut words exactly as SQLite does. The engine suite compares the
  two word for word, on both engines.

## The agent picks the route

| Route      | Example                                | How                                                             | Model call |
| ---------- | -------------------------------------- | --------------------------------------------------------------- | ---------- |
| **field**  | "my IELTS writing score"               | `query` on fields                                               | none       |
| **list**   | "all my published papers"              | Filter and sort                                                 | none       |
| **graph**  | "what's missing for TUM"               | Requirement checks and edges                                    | none       |
| **search** | "my work on transit apps"              | Keyword and vector rankings fused, plus one hop of linked notes | none       |
| **open**   | "which of my projects fit an NLP PhD?" | Search, then whole notes to the model                           | yours      |

`describe`'s guide (`guideOf` in `tools.ts`) sends questions to `ask`, exact fields to `query`, and an agent looking for a
note to [the map](./06_agent-interface.md#the-map). Kipi runs no
router.

## Search

- **Two rankings, fused.** The keyword ranking, and every visible vector by exact int8 cosine, all scored in the
  record's memory. Each ranking has one row per note or file page, and they fuse by reciprocal rank. Exact cosine
  over every vector stays inside the search target at the bench's 20k-chunk record, so there is no approximate
  index.
- **Visibility is checked in SQL before any ranking**, then again by `project`.
- **Vectors stay in memory between questions.** Any chunk write drops the whole held set, so a record being edited
  reads every vector again on its next search, and one too large to hold streams them (`HELD_BYTES`).
- **Stale chunks only nominate.** A chunk from an older revision only nominates its note. The snippet comes from the
  note's current text, and words that text no longer holds don't count. After a bulk edit most notes wait for their
  re-index, and search reads current text only for as many as fill the result pool.
- **One hop.** Notes a hit links to and notes linking to a hit join, by the edges of
  [the knowledge graph](./03_record-format.md), read from front-matter at query time and each projected.

### The keyword ranking takes any of the words

`search` and `ask` rank alike. An agent types "residence permit visa Germany", a person asks "what was my writing
score", and no note holds every word of either. So notes rank by how much of the question they hold.

- Each word counts by its rarity in the record, so a name outweighs a word every note has. The larger share ranks
  first (all words is `matched: "words"`, part is `"some"`), and BM25 orders notes with the same words.
- `matched` says what a hit holds, whichever ranking found it. `meaning` holds none of the words.
- English filler ("what did I ... in") is dropped, unless the question is nothing else or a note's own prose would
  rank it for every question. A capital marks a word as meant ("grade A", "IT jobs"). Other languages keep filler.
- **A budget bounds the work.** Only the first words of a question are read, and the (word, chunk) pairs scored are
  capped, rarest words first (`MAX_SLOTS`, `MAX_HITS`). A word most chunks hold says least about which note answers,
  so it is the one left unscored. The meaning ranking still gets the whole question.
- **Labels after a cut come from the text.** When a word went unscored, the label comes from the hit's own text, so a
  note holding every word is `words` however little was scored. Order still follows the scored words.

### One scale over both families

FTS5's `bm25` weighs a word by its rarity in its own table, and each family has its own. In a family of a few
sensitive notes every word weighs next to nothing, and scores from two tables can't be compared. So each word is
scored alone, the table's weight is divided out, and the word is weighed by its rarity over what the reader sees:
its families, and under a type scope only those types' chunks. Counted over the whole table, an unseen note's words
would move the ranking, and a reader could probe for them.

Nothing a scoped search does may depend on how many chunks it can't see, so its limits are fixed counts, not shares
of the record. A search narrowed with `type` is scoped the same way.

### Words vote by their share, squared

In the fusion, a note holding every word votes as strongly as the meaning ranking, and one holding part votes with
its share squared. Reciprocal ranks sit close together, so a full vote for one common word lifted a note past the
fifteen nearest in meaning.

### Only what is near, or holds every word, is shown

The meaning ranking orders every note. With no floor, hybrid `search` showed agents 25 notes a call, 5% of them
answers, and agents read the padding as the answer.

- A note is near when its cosine stands far enough above the mean over every note the reader may search (`NEAR_Z`).
  The floor is a spread, not a fixed distance, because a short question's cosines bunch together.
- A note judged far is shown only when it holds every word. One without a vector yet is judged by its words alone.
- A record with too few embedded notes has no spread, so everything counts as near.
- Keyword-only search (a laptop offline before its notes are embedded) has no floor.

The retrieval eval tracks the share of what `search` shows that answers, as an agent sends it.

### A question naming a kind gets all of it

"Every role I've had", "my papers": a question that names a type, or a tag a note carries, in any form of the word,
wants every note of that kind. Search ranks notes one by one, and in past runs `ask` lost a Role to a Person whose
`role:` field held the word.

- A few words name a built-in type too ("jobs" are Roles, by `TYPE_WORDS`), only ones that mean it whatever else the
  question says ("program" also means programming).
- `ask` context lists notes of each named kind first (`namedKinds` in `tools.ts`), search's top ones leading, up to
  30 notes and within the context budget. Telemetry records when kinds were cut.
- `search` answers with `every`: each kind's count and the `query` that lists it whole.

### The glossary rewrites the question

Where the question spells a term of the person's glossary (`settings/glossary.md`) or one of its meanings, search
takes any spelling, both ways, in the cloud and on a laptop. Only glossary notes the caller may see take part.

## Context, citations and verify

`ask` context answers with passages, unless the stage sets `ASK_PASSAGES=off`, which brings back whole notes.

### Context as passages

Whole notes filled a reply with eight of them, so a second source or the last item of a list fell out, and agents
called again to look for it. Passages ([`passages.ts`](../../packages/base/src/passages.ts), `passageContext` in
`tools.ts`) fit the text that answers from many notes in one reply.

- **Cut when asked.** The notes `search` ranks are split into passages of about a paragraph from their current text.
  Nothing extra is indexed or embedded, so the switch needs no re-index and a passage is never out of date.
- **The best-ranked notes always go in** (`SURE_NOTES`), the first few with several passages (`WHOLE_NOTES`). The
  answer is often in a field, or in other words than the question's, where counting words would drop it. Then the
  passages holding most of the question fill `PASSAGE_CHARS`, each further one of a note counting for less.
- **`alsoMentionedIn` names the other notes** that hold the question's rarest words, each with its line, so a fact
  in a misfiled note still shows. `every` lists a named kind's remaining notes as rows of values.
- **`coverage` says what the reply left out:** words too common to trace, notes not listed (with the `search` that
  lists them), and `unmatched` words, which are in no text indexed for this caller. That isn't proof a fact is absent.
- **The same rules as whole notes.** Each note goes through `project`, with its rev, its `unverified` fields and
  `bodyVerified`. Word counts cover only what the caller may see, and stop at a fixed count (`holdersOf` in
  `search.ts`).
- **The reply tells the agent not to `verify` a plain answer.** The passages are the record's own words, and in
  trials checking them added a call, found nothing, and sometimes ended the turn before the answer was given.

### Context as whole notes

- **Context is whole notes**, capped (`CONTEXT_CHARS` in `tools.ts`), `me.md` first.
  - Each value goes by its field. Values nobody verified are named once in `unverified`, and how to cite is said
    once. A cite and flag beside every value were two thirds of what `ask` sent.
  - A long body goes as its lead plus the matched section, naming the rest in `otherSections`.
  - Notes linked to a hit come by name in `linked`, like `search`'s `related`. Whole, they were half of some
    contexts. `draft` still gets whole bodies.
  - Loading a whole small record instead of retrieving must be proved by the evals first.
- **Citations name the exact field**: `<note id>#sections.writing@2`, or `file:<sha256>#p1` for a file page (`CITE`
  in [`answers.ts`](../../packages/base/src/answers.ts)). Answers use the current revision.
- **What `verify` guarantees, exactly.** The agent sends its text and claims, each `{note, field, value}`. Every claim
  must equal that field at the current revision, so "writing 8.5" against `sections.writing` fails when it holds 7.0.
  Numbers and dates no claim covers come back "uncited". A claim covers one mention of its number, so two sections
  both 7.0 take two claims, and it covers that number wherever the text says it. Saying it of the right field is the
  model's job. The rest of the prose ("I was accepted", "a strong background in NLP") is not verified, and Kipi
  doesn't claim it is. The checks confirm claims match the record. They don't certify the record.

## Who writes the answer

- **In the person's Claude** (MCP: Claude Code, claude.ai, T3 Code), on their subscription. `ask` returns context,
  canonical field values and the citation list, not prose. The skill tells the agent to quote values as given and
  cite them, and `ask {mode: "verify"}` returns mismatches to fix.
- **On the site, no model.** The command palette jumps to pages and to notes by title, path or file name. Questions go to the person's own
  Claude through MCP.

The `retrieval` and `answers` evals measure recall, citation precision, exact-field accuracy and refusal
correctness, local and cloud ([quality bar](./10_quality-bar.md)).
