# Retrieval

One pipeline, from one package, runs in the cloud (SQLite in the DO) and on a laptop (SQLite through Bun). Deterministic lookups are exact by construction. Your own model writes answers, and one call checks any answer against the record.

## Authorization comes first: one projection for every read

`project(note, principal)` alone decides which fields, body and files a caller may see. `query`, `search`, `get`, `related`, `describe`, history, MCP resources, file URLs, `ask` context and every cache use it. The index is built so it can't leak:

- **Chunks never mix privacy classes.** A note's chunks (its fields and body together) go in its class's family, normal or sensitive, each with its own FTS table and vector set. Search runs only over the families the caller may see, before ranking.
- **Field scopes** on tokens ("Education and Roles only") filter the note list before search.
- **Secrets and vault documents are never indexed.**
- **Restrictions apply at once.** Deleting a note or making it sensitive replaces its chunks and vectors in the same transaction (`putChunks`), before any re-index job. A token's scopes apply to every search in SQL and again in `project`, so narrowing one takes effect on the next call. Every hit is also re-checked against the note's current class and the caller's current scopes before ranking. A short gap in results during the re-index is accepted. A leak isn't.
- **Canary tests.** Fixture values planted in sensitive fields must never appear in any tool output, snippet, embedding neighbor or cache entry for a principal without access.

## Ingest

`mutation commits` → `job in outbox` → `extract` → `normalize` → `chunk by class` → `embed` → `install if rev matches`

- **Extract.** A `file` job runs `toMarkdown` on a PDF's text layer. Plain text, markdown and CSV are read as they are. The vault's checks run over all of it before anything is indexed, so search holds exactly what the checks read. Every value keeps its page. A laptop's copy indexes notes only, so a file's pages are found online.
  - A page that fails a confidence check (garbled text, a table with no numbers) needs reading, and the checks can't vouch for it, so its file stays unclassified.
  - So does a PDF that can show more than its text layer (an image, an attached file, form fields). Its text is still what its pages print. Once the checks read it whole and found nothing, and the person confirmed its kind, its pages are indexed as sensitive. A CV with a headshot is found by its words, and its picture is never searched.
  - A text layer drawn invisibly (scanning software's OCR under the picture, or words nobody sees) is not the page, and is never indexed.
  - Photos and a PDF's JPEGs (a scan) go through OCR (the `apps/ocr` Worker: Tesseract, after Cloudflare Images decodes and scales the picture), only so the checks find what they print and a passport's MRZ is parsed. OCR can't vouch it saw everything: a tilted, faint or blurred corner beside text it reads leaves no trace. So a photo or scan never clears, and its text never reaches search or an agent. Reading and filing a photo is the person's own Claude's job: once the person lets it, the `photos` tool hands over the image, or a scan's page images.
- **Normalize.** Front-matter is flattened into text ("IELTS Academic overall 8.0, writing 7.0, expires 2028-11-02"), so fields are searchable as text.
- **Chunk.** A short note is one chunk. A body over 2,000 characters (`LONG_BODY`) is one chunk per H2. A cleared file, or one whose text was read beside a picture, is one chunk per page. A template header names the note and type ("[TestScore · IELTS Academic, Nov 2026]") or a file's kind and page ("[transcript · page 2]"), with no model call. A note's chunks take its class's family, a cleared file's its own class's.
- **Embed.** EmbeddingGemma on Workers AI (`EMBED_MODEL`, `embedText` and `EMBED_BYTES` in `packages/base/src/search.ts`), stored as int8 with the model name. Chunks go in as documents and questions as searches, with the model's task prefixes (`embedText`), cut to 7,000 UTF-8 bytes so no script passes its 8,192-token window.
- **Why EmbeddingGemma.** On the retrieval eval's 63 questions, against bge-m3 and Qwen3-Embedding: hybrid `search` found 70 of 74 answers (bge-m3 68), `ask` 73 (bge-m3 71). It kept every paraphrase `ask` gets and every Bangla-English question (Qwen3 missed one), at a seventh of bge-m3's price. A reranker (`bge-reranker-base`) over the fused top 30 lost 17 answers, so there is none until the eval shows a real gain.
- **Re-indexing.** Changing the model, chunking or extraction (`INDEX_VERSION`) re-indexes the record in the background on its next wake. Old chunks carry search meanwhile, by keyword alone after a model change until new vectors land. After an extraction change, a file's pages leave search until the new extraction judges them again. A record from before vectors gets them the same way.

### Local copies

- A copy holds the last-synced notes and the laptop's own vectors. Sensitive chunks and their vectors go only to devices that keep sensitive notes.
- Online, `kipi mcp serve` forwards calls to the record. Offline, the reads in `OFFLINE_READS` (`packages/base/src/tools.ts`) answer from the copy. If the connection can read sensitive notes the device doesn't keep, the offline answer marks them `cloudOnly`.
- Offline edits become searchable once synced: by keyword first, by meaning once embedded.
- **The laptop model** is 4-bit EmbeddingGemma 300M pinned with a SHA-256 per file (`apps/cli/src/model.ts`), run on ONNX Runtime's WebAssembly with SIMD. Through the compiled CLI it ran on macOS ARM64 and Linux ARM64 (glibc). Windows and native x64 are unverified. An emulated x64 runtime without AVX couldn't run it, and search stayed keyword-only.
- **Download.** The daemon fetches the model into the CLI data folder on first use and checks each file's pinned SHA-256 before loading. Each download has its own partial file. A failed or stalled one is discarded and retried with backoff. The daemon checks for missing model files even once every note has vectors. `kipi doctor` reports coverage and model failures. `kipi search --offline-model off` removes the model and stops downloads.
- **Offline vectors** live in `index.db`, keyed by model, note ID and chunk text. The daemon embeds the record's version of each note the device keeps, in the background. A synced delete or loss of access removes a note's vectors as soon as the index can be written. Sync continues if the index is locked, and the daemon retries the purge. A restore queues new vectors. The daemon clears stored vectors when it restarts.
- **Offline ranking** embeds the question, in a separate worker, only when every chunk in the caller's scope has a vector, then uses the shared ranking in `packages/base`. Otherwise, or with no model, it falls back to `mode: "keyword"`. The query worker exits after five idle minutes.

### Languages

- FTS5's `unicode61` cut Bangla and Hindi words at every vowel sign and virama, so `কম` matched inside `কম্পিউটার`. The tokenizer now keeps combining marks inside words (the FTS migrations in `packages/base/src/schema.ts`).
- Text and questions are folded before FTS5: NFC, then Arabic harakat, tatweel and zero-width joiners removed. A vocalized Arabic word matches the plain one, and Bangla র‍্য or a Persian word with a ZWNJ isn't cut at the joiner. A trigram index wasn't needed, and wouldn't help Arabic, where the marks sit between letters.
- English is stemmed (FTS5's `porter`): "courses" finds "course", "mentoring" finds "mentor". Only English endings are cut, so other scripts stay whole. It misses what isn't an ending ("supervisor" for "supervised", "built" for "build"), which meaning covers in the cloud.
- Search reads a note's current text in JS (which section holds the words, where a snippet starts), so `stem.ts` cuts words exactly as SQLite does. The engine suite compares the two word for word, on both engines.

## Retrieve and answer

| Route      | When                                   | How                                                                                          | Model call |
| ---------- | -------------------------------------- | -------------------------------------------------------------------------------------------- | ---------- |
| **field**  | "my IELTS writing score"               | `query` on fields                                                                            | none       |
| **list**   | "all my published papers"              | Filter + sort                                                                                | none       |
| **graph**  | "what's missing for TUM"               | Requirement checks + edges                                                                   | none       |
| **search** | "my work on transit apps"              | FTS5 + exact vector top-k, merged by reciprocal rank fusion, plus one hop of graph neighbors | none       |
| **open**   | "which of my projects fit an NLP PhD?" | search, then whole notes to the model                                                        | yours      |

The agent picks the route: `describe`'s guide (`GUIDE` in `tools.ts`) sends exact fields to `query` and open questions to `ask`. Kipi runs no model and no router.

### Search

- **Two rankings, fused.** The keyword ranking, and every visible vector by exact int8 cosine, all read and scored in the DO's memory. Each has one row per note or file page. The best 100 of each fuse by reciprocal rank (`1 / (60 + rank)`), then the limit (at most 100) cuts. At 20k chunks in workerd a search takes about 45 ms p95 on a laptop, plus the question's embedding.
- **Visibility** is checked in SQL before any ranking, then by `project`.
- **Stale chunks only nominate.** A chunk from an older revision only nominates its note. The snippet comes from the note's current text, and words that text no longer holds don't count. Search reads current text only for as many such notes as fill the pool with ones no worse than the next. After a bulk edit, most notes wait for their re-index, and a note an edit would lift from below that point waits for its own.
- **One hop.** Notes a hit links to and notes linking to a hit join, by the edges of [the knowledge graph](record-format.md), read at query time and each projected.

### The keyword ranking takes any of the words

`search` and `ask` rank alike. An agent types "residence permit visa Germany", a person asks "what was my writing score", and no note holds every word of either. So notes rank by how much of the question they hold.

- Each word counts by its rarity in the record, so a name outweighs a word every note has. The larger share ranks first (all words is `matched: "words"`, part is `"some"`), and BM25 orders notes with the same words.
- `matched` says what a hit holds, whichever ranking found it. `meaning` holds none of the words.
- English filler ("what did I ... in") is dropped, unless the question is nothing else or a note's own prose would rank it for every question. A capital marks a word as meant ("grade A", "IT jobs"). Other languages keep filler. A repeated word, or a glossary term in two spellings, is asked once.
- **Budget.** The first 16 distinct words are read, and at most 24,000 (word, chunk) pairs scored, rarest words first and the rarest whatever it costs. That bounds a question of common words on a large record: a word most chunks hold says least about which note answers, and is the one left unscored. The meaning ranking gets the whole question. A glossary term is searched by its first 4 spellings, the question's own first, and by that one alone when they don't fit the budget.
- **Labels after a cut.** When a word or spelling went unscored, the label comes from the hit's text (a note's chunks, or a cleared file's page). A note holding every word is `words` however little was scored, and no hit holding an asked word is labelled `meaning`. Order still follows the scored words, so a note holding some can outrank one holding all.

### One scale over both families

FTS5's `bm25` weighs a word by its rarity in its own table, and each family has its own. In a family of a few sensitive notes every word weighs next to nothing, and scores from two tables can't be compared. So each word is scored alone, the table's weight is divided out, and the word is weighed by its rarity over what the reader sees: its families, and under a type scope only those types' chunks. Counted over the whole table, an unseen note's words would move the ranking, and a reader could probe for them.

Nothing a scoped search does may depend on how many chunks it can't see, so its limits are numbers, not shares of the record. It reads only a question's first 3 phrases (a word, or one spelling of a glossary term), because each costs a row read per chunk holding it to count the visible ones. The chunks scored are scored whether visible or not. A search narrowed with `type` is scoped the same way. On a 20k-chunk record where every word is everywhere, three keeps it under its 150 ms on a slow machine, about 15 ms over an unscoped search on a laptop. The table's average chunk length, which `bm25` measures a chunk against, still reaches a type-scoped ranking. It says nothing of what a note holds.

### Words vote by their share, squared

In the fusion, a note holding every word votes as strongly as the meaning ranking, and one holding part votes with its share squared. Reciprocal ranks sit close together, so a full vote for one common word lifted a note past the fifteen nearest in meaning.

### Only what is near, or holds every word, is shown

The meaning ranking orders every note. With no floor, hybrid `search` showed agents 25 notes a call, 5% of them answers, and agents read the padding as the answer.

- A note is near when its cosine is at least one standard deviation above the mean over every note the reader may search (`NEAR_Z`). A spread, not a fixed distance, because a short question's cosines bunch together.
- A note judged far is shown only when it holds every word. One without a vector yet is judged by its words alone.
- Under 8 embedded notes there is no spread, so everything counts as near.
- Keyword-only search (a laptop offline before its notes are embedded) is unchanged.

The retrieval eval tracks the share of what `search` shows that answers, as an agent sends it.

### A question naming a kind gets all of it

"Every role I've had", "my papers": a question that names a type, or a tag a note carries, in any form of the word, wants every note of that kind. Search ranks notes one by one, and in past runs `ask` lost a Role to a Person whose `role:` field held the word.

- A few words name a built-in type too ("jobs" are Roles, "applying" Applications; `TYPE_WORDS`), only ones that mean it whatever else the question says ("program" also means programming).
- `ask` context lists every note of each named kind first (`namedKinds` in `tools.ts`, up to `KIND_NOTES`, search's top ones leading, `why: {kind}`).
- `search` answers with `every`: each kind's count and the `query` that lists it whole.

### The glossary rewrites the question

Where the question spells a term of the person's glossary (`settings/glossary.md`, `terms: {NTU: Northvale University, GPA: [CGPA]}`) or one of its meanings, search takes any spelling (`("ntu" OR "northvale university")`), both ways, in the cloud and on a laptop. Only glossary notes the caller may see take part.

### Context, citations and verify

- **Context is whole notes**, capped at `CONTEXT_CHARS` (`tools.ts`), `me.md` first (`describe` has the schema).
  - Each value goes by its field. Values nobody verified are named once in `unverified`, and how to cite is said once. A cite and flag beside every value were two thirds of what `ask` sent.
  - A `LONG_BODY` goes as its lead plus the matched section, naming the rest in `otherSections`.
  - Notes linked to a hit come by name in `linked`, like `search`'s `related`. Whole, they were half of some contexts.
  - On the retrieval eval this cut `ask` from 11k characters a call to 5k, every answer still shown. `draft` still gets whole bodies.
  - Loading a whole small record instead of retrieving must be proved by the evals first.
- **Citations name the exact field**: `<note id>#sections.writing@2`, or `file:<sha256>#p1` for a file page (the forms are `CITE` in `packages/base/src/answers.ts`). Answers use the current revision.
- **What `verify` guarantees, exactly.** The agent sends its text and claims, each `{note, field, value}`. Every claim must equal that field at the **current** revision, so "writing 8.5" against `sections.writing` fails when it holds 7.0. Numbers and dates no claim covers come back "uncited". A claim covers one mention of its number, so two sections both 7.0 take two claims, and it covers that number wherever the text says it. Saying it of the right field is the model's job. The rest of the prose ("I was accepted", "a strong background in NLP") is not verified, and Kipi doesn't claim it is. The checks confirm claims match the record. They don't certify the record.

## Who writes the answer

- **In your Claude** (MCP: Claude Code, claude.ai, T3 Code), your model, on your subscription. `ask` returns context, canonical field values and the citation list, not prose. The skill tells the agent to quote values as given and cite them. `ask {mode: "verify", text, claims}` returns mismatches to fix.
- **On the site**, no model. The command palette jumps to pages and notes by title. Questions go to the person's own Claude through MCP.

The `retrieval` and `answers` evals measure recall@8, citation precision, exact-field accuracy (100% of shown values) and refusal correctness, local and cloud ([Quality bar](../operations/quality-bar.md)).
