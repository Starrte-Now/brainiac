import { fieldsText, nextFence, sectionsOf, splitNote } from "@brainiac/core";

import { meetsRelations } from "./applications.ts";
import { relationResolver } from "./approvals.ts";
import { getNote, listNotes, selectedFiles } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";
import { stem } from "./stem.ts";

/** Chunks never mix privacy classes: each family has its own FTS table. */
export type Family = "normal" | "sensitive";

const FTS = { normal: "chunks_fts_normal", sensitive: "chunks_fts_sensitive" } as const satisfies Record<
  Family,
  string
>;

/** How notes and files are cut into chunks (`chunkNote`, `chunkFile`) and folded for FTS5 (`fold`). Bump it when that changes, to re-index. */
export const CHUNKS = "chunks-2";

/**
 * The embedding model (Workers AI). Every vector is stored with it, so a model change can re-embed. EmbeddingGemma
 * over bge-m3: on the retrieval eval it finds more of what a question means and nothing less, in English and in
 * Bangla, at a seventh of the price and 768 numbers a vector instead of 1,024 (evals/retrieval/README.md).
 */
export const EMBED_MODEL = "@cf/google/embeddinggemma-2";

/**
 * The most UTF-8 bytes of a text `EMBED_MODEL` is given. It refuses more than 8,192 tokens and counts at most a token
 * a byte (a rare character is four), so this fits whatever the script, with room for its prefix. English is cut only
 * past some 7,000 characters, where a long section's start stands for it; its words are all searched by keyword.
 */
const EMBED_BYTES = 7_000;

/**
 * A text as `EMBED_MODEL` takes it: a chunk as a document, a question as a search, with the prefixes the model was
 * trained on, which the two must share.
 */
export function embedText(as: "document" | "query", text: string): string {
  const bytes = new TextEncoder().encode(text);
  // A character the cut splits decodes as one replacement character, which goes.
  const cut =
    bytes.length <= EMBED_BYTES
      ? text
      : new TextDecoder().decode(bytes.subarray(0, EMBED_BYTES)).replace(/\uFFFD$/, "");
  return as === "query" ? `task: search result | query: ${cut}` : `title: none | text: ${cut}`;
}

export interface ChunkInput {
  readonly family: Family;
  readonly header: string;
  readonly text: string;
  /** The H2 heading of a long note's section; none for a short note, or a long one's fields and lead. */
  readonly heading?: string;
  readonly fileSha?: string;
  readonly page?: number;
  /** The chunk's embedding as int8 (`quantize`), made with `putChunks`' model (`EMBED_MODEL` unless named). */
  readonly vector?: Uint8Array;
}

/**
 * Who a chunk or job belongs to: a note's id, or `file:<sha256>` for a cleared file's own pages.
 * shortcut: files own their chunks until every file has a sidecar note (#100); then the note owns them.
 */
export const fileOwner = (sha256: string) => `file:${sha256}`;

/**
 * Replaces every chunk of an owner (a note, or a file's `fileOwner`), in both families, with `chunks` for
 * revision `rev`; the old chunks' vectors go with them. Removing the old ones from both families is what makes a
 * note that turned sensitive leave the normal index at once. Vectors are stored with `model`: a laptop's copy
 * names its own, so they are never compared with the cloud's.
 */
export function putChunks(
  sql: Sql,
  owner: string,
  rev: number,
  chunks: ReadonlyArray<ChunkInput>,
  model: string = EMBED_MODEL,
): void {
  // The only place chunks and vectors are written, so the only place the vectors held in memory go out of date.
  // A new mark each time, never a count: a write that is rolled back takes its mark with it, and a count would
  // come round again for a later write of something else.
  sql.all(
    "INSERT INTO meta (key, value) VALUES ('chunks', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    crypto.randomUUID(),
  );
  sql.all("DELETE FROM vectors WHERE chunkId IN (SELECT id FROM chunks WHERE noteId = ?)", owner);
  for (const table of Object.values(FTS)) {
    sql.all(`DELETE FROM ${table} WHERE rowid IN (SELECT id FROM chunks WHERE noteId = ?)`, owner);
  }
  sql.all("DELETE FROM chunks WHERE noteId = ?", owner);
  for (const chunk of chunks) {
    const [row] = sql.all<{ id: number }>(
      `INSERT INTO chunks (noteId, rev, family, fileSha, page, header, text) VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING id`,
      owner,
      rev,
      chunk.family,
      chunk.fileSha ?? null,
      chunk.page ?? null,
      chunk.header,
      chunk.text,
    );
    if (!row) throw new Error("INSERT ... RETURNING returned no row");
    sql.all(
      `INSERT INTO ${FTS[chunk.family]} (rowid, header, text) VALUES (?, ?, ?)`,
      row.id,
      fold(chunk.header),
      fold(chunk.text),
    );
    if (chunk.vector) {
      sql.all("INSERT INTO vectors (chunkId, model, q) VALUES (?, ?, ?)", row.id, model, chunk.vector);
    }
  }
}

/**
 * Updates a note's chunks synchronously on write while preserving existing vectors for chunks whose family,
 * header and text didn't change. Newly created, edited, moved or organized notes become immediately
 * keyword-searchable (and `organize`'s self-test reads current chunks) without discarding vectors while the
 * async `index` job runs.
 */
export function refreshChunks(sql: Sql, owner: string, rev: number, chunks: ReadonlyArray<ChunkInput>): void {
  const existing = sql.all<{
    family: Family;
    header: string;
    text: string;
    model: string;
    q: ArrayBuffer | Uint8Array;
  }>(
    `SELECT chunks.family AS family, chunks.header AS header, chunks.text AS text,
       vectors.model AS model, vectors.q AS q
     FROM chunks JOIN vectors ON vectors.chunkId = chunks.id
     WHERE chunks.noteId = ?`,
    owner,
  );
  const byKey = new Map<string, { model: string; q: Uint8Array }>();
  for (const row of existing) {
    const key = `${row.family}\0${row.header}\0${row.text}`;
    if (!byKey.has(key)) {
      const bytes = row.q instanceof Uint8Array ? row.q : new Uint8Array(row.q);
      byKey.set(key, { model: row.model, q: new Uint8Array(bytes) });
    }
  }
  sql.all(
    "INSERT INTO meta (key, value) VALUES ('chunks', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    crypto.randomUUID(),
  );
  sql.all("DELETE FROM vectors WHERE chunkId IN (SELECT id FROM chunks WHERE noteId = ?)", owner);
  for (const table of Object.values(FTS)) {
    sql.all(`DELETE FROM ${table} WHERE rowid IN (SELECT id FROM chunks WHERE noteId = ?)`, owner);
  }
  sql.all("DELETE FROM chunks WHERE noteId = ?", owner);
  for (const chunk of chunks) {
    const [row] = sql.all<{ id: number }>(
      `INSERT INTO chunks (noteId, rev, family, fileSha, page, header, text) VALUES (?, ?, ?, ?, ?, ?, ?)
       RETURNING id`,
      owner,
      rev,
      chunk.family,
      chunk.fileSha ?? null,
      chunk.page ?? null,
      chunk.header,
      chunk.text,
    );
    if (!row) throw new Error("INSERT ... RETURNING returned no row");
    sql.all(
      `INSERT INTO ${FTS[chunk.family]} (rowid, header, text) VALUES (?, ?, ?)`,
      row.id,
      fold(chunk.header),
      fold(chunk.text),
    );
    const kept = byKey.get(`${chunk.family}\0${chunk.header}\0${chunk.text}`);
    if (kept) sql.all("INSERT INTO vectors (chunkId, model, q) VALUES (?, ?, ?)", row.id, kept.model, kept.q);
  }
}

/** What search found: a note, or a page of a cleared file. */
type Found = { readonly noteId: string } | { readonly fileSha: string; readonly page: number };

export type Hit = Found & {
  /** Reciprocal rank fusion of the keyword and vector rankings: higher is better. */
  readonly score: number;
  /** Where it matched, cut from the current text: a chunk from an older revision only nominates its note. */
  readonly snippet: string;
  /**
   * What it holds of the question: every word (`words`), only `some` of them, or none, so only its `meaning` is
   * near; `both` is every word and the meaning. It is what the note holds, whichever ranking found it: `some` says
   * nothing of the meaning, and a hit found by meaning alone holds none of the question's words, so an answer must
   * not read it as a match.
   */
  readonly matched: "words" | "some" | "meaning" | "both";
  /** The H2 section of a long note the snippet is from, which is the part of its body `ask` sends; none for the lead. */
  readonly section?: string;
};

/** A note one hop from a hit: a relation on the hit names it (`out`), or a relation on it names the hit (`in`). */
export interface Neighbor {
  readonly noteId: string;
  readonly via: { readonly noteId: string; readonly field: string; readonly direction: "out" | "in" };
}

/**
 * What one search did, as counts rather than times: workerd's clock stands still during CPU work, so a count is what
 * says which stage a slow, long or empty search spent itself in, in the cloud and on a laptop alike. Telemetry and
 * the bench report it; no answer carries it.
 */
export interface Trace {
  /** The question's slots (`slotsOf`): its words and glossary terms, filler dropped. */
  readonly words: number;
  /** The slots the keyword ranking scored. */
  readonly scored: number;
  /** Slots no chunk the reader sees holds: not scored, and not a cut. The rest of `words` were past the budget. */
  readonly absent: number;
  /** The (word, chunk) pairs scored, which bounds the keyword ranking's cost (`MAX_HITS`). */
  readonly pairs: number;
  /** Notes and pages the keyword ranking put in the fusion. */
  readonly keyword: number;
  /** Notes and pages with a vector the meaning's ranking judged; 0 when it took no part. */
  readonly embedded: number;
  /**
   * The chunk vectors compared with the question, which bounds the meaning's ranking's cost: every chunk of every
   * note and page in `embedded`, so a record of long notes compares many more than it has notes.
   */
  readonly compared: number;
  /**
   * Where those vectors came from: `held` in memory, `loaded` into memory for this question (the first after a
   * wake or after an edit re-indexed a note, `heldVectors`), `streamed` from SQLite because the record is too large
   * to hold (`HELD_BYTES`), or `none` when meaning took no part. Every kind but `held` reads every vector.
   */
  readonly vectors: "held" | "loaded" | "streamed" | "none";
  /** Of those, the ones near the question (`NEAR_Z`). */
  readonly near: number;
  /** Fused notes and pages the near floor hid: far in meaning and not holding every word. */
  readonly far: number;
  /**
   * Notes and pages whose text was read to say what they hold (`heldNow`): the slow path, taken for a note an edit
   * left waiting for its re-index, or when the budget left a word unscored.
   */
  readonly reads: number;
}

/** Where one ranking put a note or page: its place from 1, and why. */
export interface Standing {
  readonly rank: number;
  /** The keyword ranking: the share of the question its best chunk holds (each word by rarity), and if it holds all. */
  readonly share?: number;
  readonly every?: boolean;
  /** Which of the question's slots that chunk holds, by their place in it (`questionSlots`): which word lifted it. */
  readonly holds?: ReadonlyArray<number>;
  /** The meaning's ranking: how many deviations its cosine stood above the mean (`NEAR_Z`); none with too few notes. */
  readonly z?: number;
}

/**
 * Why a note or page stood where it did in one search, as numbers, never its text: its place after fusion, where
 * each ranking put it, and its fate, `shown`, or kept out by the near floor (`far`), by the limit (`limit`), or because
 * it was gone or out of sight by the time its snippet was cut (`gone`). So a
 * wrong hit says which ranking lifted it, and a note the agent had to find another way says what kept it out.
 */
export type Why = Found & {
  readonly rank: number;
  readonly words?: Standing;
  readonly meaning?: Standing;
  readonly fate: "shown" | "far" | "limit" | "gone";
};

export interface Results {
  /** `keyword` when no vector took part (offline, or nothing embedded yet), so an answer can say it is keyword-only. */
  readonly mode: "hybrid" | "keyword";
  readonly hits: ReadonlyArray<Hit>;
  /** How many hits passed the nearness floor before `limit` cut them; `totalHits > hits.length` means more exist. */
  readonly totalHits: number;
  readonly neighbors: ReadonlyArray<Neighbor>;
  readonly trace: Trace;
  /** Every note and page the fusion held, best first (`Why`); telemetry and the explainer read it, no answer does. */
  readonly whys: ReadonlyArray<Why>;
  /** Where the meaning's ranking put every note and page with a vector, by `keyOf`, fused or not. */
  readonly meaning: ReadonlyMap<string, Standing>;
}

export interface Query {
  /** Narrow candidate hits to one note type without hiding the caller's glossary or cross-type graph neighbors. */
  readonly type?: string;
  /** The question's embedding; without one, search is keyword-only. */
  readonly vector?: ReadonlyArray<number>;
  /** The model `vector` was made with, and the only one whose stored vectors it is compared with (`EMBED_MODEL`). */
  readonly model?: string;
  /**
   * Rank by meaning only if every chunk the principal may search has a vector of `model`, else keyword-only: a
   * laptop still embedding its notes (offline.ts) says so rather than miss the ones it hasn't reached. Only what the
   * principal sees counts, so a note it can't see never changes its answer.
   */
  readonly whole?: boolean;
  /** At most this many hits (20 by default, never more than 100), and as many neighbors. */
  readonly limit?: number;
  /** The time `meets` edges are judged at, since a check can depend on the day; without it they're left out. */
  readonly now?: number;
}

/** A chunk the principal may see, as a ranking found it. */
interface Candidate {
  readonly chunkId: number;
  readonly owner: string;
  readonly fileSha: string | null;
  readonly page: number | null;
  /** The note's class, or a cleared file's; the SQL matched it to the chunk's family. */
  readonly class: Family;
  readonly type: string | null;
  /** 1 when the chunk is from an older revision of its note, which it only nominates; 0 when current. */
  readonly stale: number;
}

/** Reciprocal rank fusion's constant: a ranking adds 1 / (RRF_K + rank) to each hit's score. */
const RRF_K = 60;
/** How many notes or pages each ranking puts into the fusion, and so the most a search returns: a limit only cuts. */
const POOL = 100;
/**
 * When meaning takes part, how near a note must be to be shown, unless it holds every word of the question: its
 * cosine at least this many standard deviations above the mean over every note the caller may search. The meaning's
 * ranking orders every note in the record, so without a floor each search filled its limit with the nearest of the
 * rest, and agents read that as the answer. A spread, not a fixed distance, because a short question's cosines
 * bunch together. Measured on the retrieval eval's record with EmbeddingGemma: answering notes stood a median 2.8
 * deviations above the mean (5th percentile 1.0), the rest a median 0.1 below (90th percentile 1.1).
 */
const NEAR_Z = 1;
/** Below this many notes with vectors there is no spread to judge nearness by, so every one counts as near. */
const SPREAD_NOTES = 8;

/**
 * The chunks of `family` a principal may see, joined on `id`. The class and the type scope are checked here, in
 * SQL, before any ranking or limit, and every hit again by `project`, so a leak needs two bugs, not one. A file's
 * class is the vault's (`viewFile`): only a cleared file is in a family, and a file has no type, so a type-scoped
 * principal sees none. Takes the family and the type scope twice as parameters.
 */
// Resolve the connection once per ranking. Never reuse this list across calls or grant revisions.
function selectedOwners(sql: Sql, reader: Principal) {
  if (!reader.selection) return undefined;
  const ids = sql
    .all<Pick<NoteRow, "id" | "class" | "type" | "path">>(
      "SELECT id,class,type,path FROM notes WHERE deletedAt IS NULL",
    )
    .filter((n) => project(n, reader))
    .map((n) => n.id);
  if (!reader.types) for (const sha of selectedFiles(sql, reader)) ids.push(fileOwner(sha));
  return new Set(ids);
}

const visible = (id: string) => `
  JOIN chunks ON chunks.id = ${id}
  LEFT JOIN notes ON notes.id = chunks.noteId AND notes.deletedAt IS NULL
  LEFT JOIN files ON files.sha256 = chunks.fileSha AND chunks.noteId = 'file:' || chunks.fileSha
  WHERE chunks.family = ? AND coalesce(notes.class, ${FILE_CLASS}) = chunks.family
    AND (? IS NULL OR notes.type IN (SELECT value FROM json_each(?)))`;

/**
 * The class a file's pages are searched at: vault.ts `textClass` in SQL. A cleared file's own; sensitive for one
 * that stays unclassified because it shows more than its text, once the checks read that text whole and the person
 * confirmed its kind; otherwise a class no family is, so its chunks, if any were left, match nothing.
 */
const FILE_CLASS = `CASE WHEN files.deletedBy IS NOT NULL THEN NULL
  WHEN files.class = 'unclassified' AND files.textRead = 2 THEN 'sensitive' ELSE files.class END`;

const CANDIDATE = `chunks.id AS chunkId, chunks.noteId AS owner, chunks.fileSha AS fileSha, chunks.page AS page,
  coalesce(notes.class, ${FILE_CLASS}) AS class, notes.type AS type, coalesce(chunks.rev < notes.rev, 0) AS stale`;

/**
 * Search over the families `principal` may see, best first: notes and the pages of cleared files, by keyword
 * (`keywordRanking`: the ones holding every word, then the ones holding some) and, given the question's vector, by
 * exact cosine over every stored int8 vector, merged by reciprocal rank fusion, keeping only the notes near the
 * question (`NEAR_Z`) or holding every word of it; then one hop of graph neighbors. The
 * DO and a laptop's local copy run it alike, each with its own model's vectors (`query.model`); without a vector
 * search is keyword-only, and `mode` says so.
 */
export function search(sql: Sql, principal: Principal, text: string, query: Query = {}): Results {
  const { vector, model = EMBED_MODEL } = query;
  // A whole number from 0 to POOL, whatever a caller passes.
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 20) || 0, 0), POOL);
  const slots = slotsOf(sql, principal, text);
  if (slots.length === 0)
    return {
      mode: "keyword",
      hits: [],
      totalHits: 0,
      neighbors: [],
      trace: {
        words: 0,
        scored: 0,
        absent: 0,
        pairs: 0,
        keyword: 0,
        embedded: 0,
        compared: 0,
        vectors: "none",
        near: 0,
        far: 0,
        reads: 0,
      },
      whys: [],
      meaning: new Map(),
    };
  const families: ReadonlyArray<Family> = principal.sensitive ? ["normal", "sensitive"] : ["normal"];
  // `query.type` narrows candidate hits while keeping `principal` intact for glossary lookup and graph neighbors.
  const searchTypes =
    query.type === undefined
      ? principal.types
      : principal.types
        ? principal.types.filter((t) => t === query.type)
        : [query.type];
  const searchPrincipal: Principal =
    searchTypes === undefined ? principal : { ...principal, types: searchTypes };
  const types = searchTypes ? JSON.stringify(searchTypes) : null;
  const keyword = keywordRanking(sql, searchPrincipal, families, types, slots);
  const meaningRanking =
    vector && (!query.whole || completeVectors(sql, searchPrincipal, model))
      ? nearestChunks(sql, searchPrincipal, families, types, vector, model)
      : undefined;
  const nearest = meaningRanking?.near ?? [];

  const fused = new Map<string, Fused>();
  const vote = (candidate: Candidate, rank: number, weight: number) => {
    const key = keyOf(candidate);
    const seen = fused.get(key);
    fused.set(key, {
      // The chunk from the ranking that put the note higher stands for it.
      candidate: seen && seen.best <= rank ? seen.candidate : candidate,
      score: (seen?.score ?? 0) + weight / (RRF_K + rank),
      best: Math.min(seen?.best ?? rank, rank),
    });
  };
  // A note holding part of the question votes with the square of its share: every word is as strong as the
  // meaning's ranking, one common word too weak to lift a note over the notes nearest in meaning.
  keyword.pool.forEach(({ candidate, share }, i) => vote(candidate, i + 1, share * share));
  // Whether each note or page with a vector is near the question, by its nearest chunk; the pool's vote.
  const near = new Map<string, boolean>();
  for (const { candidate, near: close } of nearest) {
    near.set(keyOf(candidate), close);
    if (near.size <= POOL) vote(candidate, near.size, 1);
  }
  // What the meaning's ranking judged far is shown only when it holds every word. A note it never saw has no vector
  // yet (just written, waiting for its job), so its words alone decide. Nearness first: asking what a note holds can
  // read its text, and a near note is shown whatever it holds.
  const shown = ([key, { candidate }]: [string, Fused]) =>
    near.get(key) !== false || keyword.held(candidate) === "every";
  const ordered = [...fused.entries()].toSorted(
    ([ka, a], [kb, b]) => b.score - a.score || a.best - b.best || (ka < kb ? -1 : 1),
  );
  const kept = ordered.filter(shown);
  const sent = new Set<string>();
  const gone = new Set<string>();
  const hits = kept.slice(0, limit).flatMap(([key, { candidate, score }]): Array<Hit> => {
    // What it holds, even when only the meaning's ranking had room for it.
    const holds = keyword.held(candidate);
    const cut = snippetOf(sql, principal, candidate, holds ? keyword.words : []);
    const matched = holds === "every" ? (near.get(key) ? "both" : "words") : (holds ?? "meaning");
    (cut === undefined ? gone : sent).add(key);
    return cut === undefined
      ? []
      : [
          {
            ...found(candidate),
            score,
            snippet: cut.snippet,
            matched,
            ...(cut.section !== undefined && { section: cut.section }),
          },
        ];
  });
  const noteHits = hits.flatMap((hit) => ("noteId" in hit ? [hit.noteId] : []));
  // Built when first read, so a search nobody observes (offline, the bench, a test) never pays for them.
  let meaning: Map<string, Standing> | undefined;
  const meaningOf = () =>
    (meaning ??= new Map(
      nearest.map((one, i): [string, Standing] => [
        keyOf(one.candidate),
        { rank: i + 1, ...(one.z !== undefined && { z: round2(one.z) }) },
      ]),
    ));
  let whys: Array<Why> | undefined;
  const whysOf = () => {
    if (whys) return whys;
    const words = new Map(
      keyword.pool.map((ranked, i): [string, Standing] => [
        keyOf(ranked.candidate),
        { rank: i + 1, share: round2(ranked.share), every: ranked.every, holds: ranked.holds },
      ]),
    );
    const keptKeys = new Set(kept.map(([key]) => key));
    whys = ordered.map(([key, { candidate }], i): Why => {
      const byWords = words.get(key);
      const byMeaning = meaningOf().get(key);
      return {
        ...found(candidate),
        rank: i + 1,
        ...(byWords && { words: byWords }),
        ...(byMeaning && { meaning: byMeaning }),
        fate: sent.has(key) ? "shown" : gone.has(key) ? "gone" : keptKeys.has(key) ? "limit" : "far",
      };
    });
    return whys;
  };
  return {
    mode: nearest.length > 0 ? "hybrid" : "keyword",
    hits,
    totalHits: kept.length - gone.size,
    neighbors: neighbors(sql, principal, noteHits, limit, query.now),
    trace: {
      words: slots.length,
      scored: keyword.scored,
      absent: keyword.absent,
      pairs: keyword.pairs,
      keyword: keyword.pool.length,
      embedded: nearest.length,
      compared: meaningRanking?.compared ?? 0,
      vectors: meaningRanking?.vectors ?? "none",
      near: nearest.filter((n) => n.near).length,
      far: fused.size - kept.length,
      reads: keyword.reads(),
    },
    get whys() {
      return whysOf();
    },
    get meaning() {
      return meaningOf();
    },
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * What kept a note an agent opened after a search out of that search's answer:
 * - `far`: the near floor hid it, far in meaning and holding only some of the words;
 * - `limit`: it ranked past the limit;
 * - `gone`: deleted, or out of the caller's sight, by the time search cut its snippet;
 * - `budget`: search ranked it in, or the question named its kind, but `ask` had no room left for it
 *   (`CONTEXT_CHARS`);
 * - `kinds`: the question named its kind, and the kind had more notes than `ask` lists (`KIND_NOTES`);
 * - `unranked`: neither ranking put it in the fusion, though it has a vector (`meaning` says where it stood; past the
 *   places held-search.ts keeps, it may have had none);
 * - `novector`: no word found it and the meaning's ranking never saw it: not embedded yet, or out of the search's
 *   scope; in a keyword-only search, `unranked`.
 */
export type Missed =
  | {
      readonly fate: "far" | "limit" | "gone";
      readonly rank: number;
      readonly words?: Standing;
      readonly meaning?: Standing;
    }
  | {
      readonly fate: "budget";
      readonly rank?: number;
      readonly words?: Standing;
      readonly meaning?: Standing;
    }
  | { readonly fate: "kinds" }
  | { readonly fate: "unranked"; readonly meaning?: Standing }
  | { readonly fate: "novector" };

/** What `whyMissed` reads of a search: what is kept after it, so no snippets. */
export type Ranking = Pick<Results, "mode" | "whys" | "meaning">;

/**
 * Why `results` didn't show the note or page `key` names (`whyKey`). A search that showed it handed it to `ask`,
 * which then had no room for it: `budget`.
 */
export function whyMissed(results: Ranking, key: string): Missed {
  const why = results.whys.find((each) => whyKey(each) === key);
  if (why) {
    const { fate, rank, words, meaning } = why;
    const standing = { rank, ...(words && { words }), ...(meaning && { meaning }) };
    return fate === "shown" ? { fate: "budget", ...standing } : { fate, ...standing };
  }
  const meaning = results.meaning.get(key);
  if (meaning) return { fate: "unranked", meaning };
  return results.mode === "hybrid" ? { fate: "novector" } : { fate: "unranked" };
}

/** The key a result goes by in `Results.meaning` and a search's `Spent`: a note's id, or a page as `<sha256>#p<n>`. */
export const whyKey = (found: Found): string =>
  "noteId" in found ? found.noteId : `${found.fileSha}#p${found.page}`;

/** A note or page in the fusion: its score so far and its best rank in a ranking. */
interface Fused {
  readonly candidate: Candidate;
  readonly score: number;
  readonly best: number;
}

/**
 * English words a question is built from ("what did I ... in"), which say nothing about which note answers it. They
 * are left out of the words a note must hold, so a note's own prose ("What I did") doesn't rank it for every question.
 * shortcut: English only, so a question in another language keeps its filler words, as BM25 alone weighs them;
 * add a language's list when its questions rank badly offline.
 */
const FILLER = new Set(
  `a about all also am an and any are as at be been being but by can could d did do does done for from had has
   have having he her here hers him his how i if in into is it its ll m me mine my no not of on or our ours re s
   shall she should so some than that the their theirs them then there these they this those to too ve was we
   were what when where which who whom whose why will with would you your yours`.split(/\s+/),
);

// A word in capitals is meant, not filler: "IT jobs", "a BE in computing", "grade A". One capital alone counts
// after the first word, where a sentence doesn't put one; "I" is always the pronoun.
const CAPITALS = /^\P{L}*\p{Lu}{2,}\P{L}*$/u;
const CAPITAL = /^\P{L}*(?!I\P{L}*$)\p{Lu}\P{L}*$/u;

/** Spellings FTS5 reads alike ("SOP?" typed, "SOP" in the glossary) are one phrase; one of only punctuation, none. */
function readApart(phrases: ReadonlyArray<string>): Array<string> {
  const alike = new Map<string, string>();
  for (const phrase of phrases) {
    const key = tokens(phrase).join(" ");
    if (key && !alike.has(key)) alike.set(key, phrase);
  }
  return [...alike.values()];
}

/**
 * The question as slots (`rewrite`): each a word, or a glossary phrase with everything it also means, once each.
 * Filler words are dropped unless the question is nothing else, and so is a word of punctuation alone, which FTS5
 * ignores.
 */
function slotsOf(sql: Sql, principal: Principal, text: string): Array<Array<string>> {
  // FTS5 reads a NUL as the end of the query.
  const words = fold(text).replaceAll("\0", " ").split(/\s+/).filter(Boolean);
  // A question shouted in capitals marks nothing: several words with a capital, and none with a small letter.
  const cased =
    words.some((word) => word !== word.toUpperCase()) ||
    words.filter((word) => word !== word.toLowerCase()).length === 1;
  const meant = (word: string, at: number) =>
    cased && (CAPITALS.test(word) || (at > 0 && CAPITAL.test(word)));
  const slots = rewrite(words, glossary(sql, principal))
    .map((slot, at) => {
      const [word = "", ...means] = slot;
      return {
        phrases: readApart(slot),
        // A glossary slot is the person's own term, never filler.
        filler: means.length === 0 && !meant(word, at) && plain(word).every((each) => FILLER.has(each)),
      };
    })
    .filter((slot) => slot.phrases.length > 0);
  const telling = slots.some((slot) => !slot.filler) ? slots.filter((slot) => !slot.filler) : slots;
  // A word said twice is asked once, and so is a glossary term said in two of its spellings: one slot, the
  // spellings the question used first, since only the first few are searched.
  const distinct = new Map<string, { used: Array<string>; means: ReadonlyArray<string> }>();
  for (const { phrases } of telling) {
    const key = phrases
      .map((phrase) => tokens(phrase).join(" "))
      .toSorted()
      .join("\0");
    const [used = "", ...means] = phrases;
    const slot = distinct.get(key) ?? { used: [], means };
    slot.used.push(used);
    distinct.set(key, slot);
  }
  return [...distinct.values()].map(({ used, means }) =>
    readApart([...used, ...means]).slice(0, MAX_SPELLINGS),
  );
}

/**
 * The slots search reads a question as (a word, or a glossary term's spellings), in the order `Standing.holds`
 * counts them: for the explainer to name the words that lifted a note. Never in a result, which would echo the
 * question back.
 */
export const questionSlots = (
  sql: Sql,
  principal: Principal,
  text: string,
): ReadonlyArray<ReadonlyArray<string>> => slotsOf(sql, principal, text);

/** What a hit is said to hold of the question: `every` slot asked, `some`, or nothing. */
const label = (holds: { readonly every: boolean } | undefined) => holds && (holds.every ? "every" : "some");

/** A note or page the question's words found, by its best chunk. */
interface Ranked {
  readonly candidate: Candidate;
  /**
   * How much of the question its best chunk holds, from 0 to 1: each slot counts by how rare it is in the record, so
   * a name weighs more than a word every note has.
   */
  readonly share: number;
  /** Whether that chunk holds every slot of the question, with none left unread or unscored. */
  readonly every: boolean;
  /** Which of the question's slots it holds, by their place in the question (`questionSlots`). */
  readonly holds: ReadonlyArray<number>;
  /** BM25 of the slots it holds. */
  readonly score: number;
}

/** The most distinct words of a question the keyword ranking reads, first come: the meaning's ranking has it all. */
const MAX_SLOTS = 16;

/**
 * The most phrases read under a type scope (a glossary term's spellings are one each), the question's first. There
 * each costs a row read for every chunk holding it, to count the ones the reader sees, and the chunks scored are
 * scored seen or not: three is what keeps a search of a 20k-chunk record under its 150 ms. A number, not a share of the
 * record: how many chunks a reader can't see must never decide which of its words are read.
 */
const MAX_SCOPED_PHRASES = 3;

/** The most spellings of a glossary term that are searched, the question's own first: each is matched and scored. */
const MAX_SPELLINGS = 4;

/**
 * The most (word, chunk) pairs one question scores. Each costs a row and a `bm25` call, so this is what bounds a
 * question of common words on a large record: one pass over the quality bar's 20k chunks and a little more, which
 * is what a search has to spare of its 150 ms on a slow machine. The rarest words are scored first, and they say
 * most; a word in most chunks says next to nothing, and is the one left out.
 */
const MAX_HITS = 24_000;

/**
 * The keyword ranking of the notes and pages holding any of the question's `slots`:
 * - `pool`: the best `POOL` of them. The ones holding the larger share of the question come first (every slot, then
 *   the rarer words), then the higher BM25, then by note and page, not by when a chunk was written, so a laptop's
 *   copy, indexed in its own order, ranks as the record. A note's best chunk stands for it.
 * - `held`: whether a candidate holds `every` word asked or `some`, in the pool or not (the meaning's ranking has
 *   its own); `undefined` for none.
 * - `words`: the words that were scored, for a snippet to start at.
 *
 * Each family has its own FTS5 table, and FTS5's `bm25` weighs a word by how rare it is in that table alone: in a
 * family of a few notes every word counts for almost nothing, and two tables' scores aren't one scale. So each
 * phrase is scored on its own, its score divided by the weight its table gave it (`ownIdf`), and weighed again by
 * how rare the phrase is over what the reader sees: its families, and under a type scope only its types' chunks, or
 * a word in a note it can't see would move its ranking. (`bm25` still measures a chunk's length against its
 * table's average, as it did.) Visibility is checked in SQL (`visible`) before any ranking, and each row again by
 * `project`.
 */
function keywordRanking(
  sql: Sql,
  principal: Principal,
  families: ReadonlyArray<Family>,
  types: string | null,
  asked: ReadonlyArray<ReadonlyArray<string>>,
) {
  // A type scope hides chunks of the reader's own families; without one, a family's table is what it sees.
  const owners = selectedOwners(sql, principal);
  const selected = JSON.stringify([...(owners ?? [])]);
  const scoped = types !== null || !!owners;
  /**
   * How many chunks of a family hold a query, or how many it has: of the whole table, which FTS5 counts without
   * reading a row, or of what a type scope `sees`, which takes a row read for each chunk. A file has no type, so a
   * scope sees none.
   */
  const count = (family: Family, match: string | undefined, sees: boolean) =>
    owners
      ? (sql.all<{ n: number }>(
          `SELECT count(*) AS n FROM chunks
    ${match === undefined ? "" : `JOIN ${FTS[family]} ON ${FTS[family]}.rowid=chunks.id`}
    LEFT JOIN notes ON notes.id=chunks.noteId
    LEFT JOIN files ON files.sha256=chunks.fileSha AND 'file:'||chunks.fileSha=chunks.noteId
    WHERE chunks.family=? AND chunks.noteId IN (SELECT value FROM json_each(?))
    AND coalesce(notes.class,${FILE_CLASS})=chunks.family AND (notes.rev IS NULL OR notes.rev=chunks.rev)
    ${match === undefined ? "" : `AND ${FTS[family]} MATCH ?`}`,
          family,
          selected,
          ...(match === undefined ? [] : [match]),
        )[0]?.n ?? 0)
      : (sql.all<{ n: number }>(
          !sees
            ? `SELECT count(*) AS n FROM ${FTS[family]}${match === undefined ? "" : ` WHERE ${FTS[family]} MATCH ?`}`
            : match === undefined
              ? `SELECT count(*) AS n FROM notes JOIN chunks ON chunks.noteId = notes.id
             WHERE chunks.family = ? AND notes.deletedAt IS NULL AND notes.class = ?
               AND notes.type IN (SELECT value FROM json_each(?))`
              : // Counted a note at a time: a row to look up for each note, not for each of its chunks.
                `SELECT coalesce(sum(held.n), 0) AS n
             FROM (SELECT chunks.noteId AS owner, count(*) AS n
                   FROM ${FTS[family]} JOIN chunks ON chunks.id = ${FTS[family]}.rowid
                   WHERE ${FTS[family]} MATCH ? AND chunks.family = ? GROUP BY chunks.noteId) AS held
             JOIN notes ON notes.id = held.owner AND notes.deletedAt IS NULL
             WHERE notes.class = ? AND notes.type IN (SELECT value FROM json_each(?))`,
          ...(match === undefined ? [] : [match]),
          ...(sees ? [family, family, types] : []),
        )[0]?.n ?? 0);
  const tables = families.map((family) => ({ family, size: count(family, undefined, false) }));
  const size =
    scoped && !owners
      ? families.reduce((sum, family) => sum + count(family, undefined, true), 0)
      : tables.reduce((sum, table) => sum + table.size, 0);
  /**
   * A query's holders: per table, as FTS5's own `bm25` counted them, and over what the reader sees, with the
   * weight that makes it there: BM25's IDF, never negative.
   */
  const weigh = (match: string) => {
    const own = families.map((family) => count(family, match, false));
    const seen =
      scoped && !owners
        ? families.reduce((sum, family) => sum + count(family, match, true), 0)
        : own.reduce((sum, n) => sum + n, 0);
    return { match, own, seen, idf: Math.log(1 + (size - seen + 0.5) / (seen + 0.5)) };
  };
  // The slots read: the first sixteen, or under a type scope as many as `MAX_SCOPED_PHRASES` covers, a glossary
  // term by as many of its spellings as are left.
  let left = scoped && !owners ? MAX_SCOPED_PHRASES : Number.POSITIVE_INFINITY;
  const read = asked.slice(0, MAX_SLOTS).flatMap((slot) => {
    const spellings = slot.slice(0, left);
    left -= spellings.length;
    return spellings.length > 0 ? [spellings] : [];
  });
  const weighed = read.map((slot) => {
    const phrases = slot.map((phrase) => weigh(quote(phrase)));
    // A glossary slot is held by a chunk holding any of its spellings.
    const [only] = phrases;
    const whole = phrases.length === 1 && only ? only : weigh(slot.map(quote).join(" OR "));
    return { slot, phrases, weight: whole.idf, seen: whole.seen };
  });
  // The rarest slots first, as many as the budget scores: a long question's commonest words are left unscored, and
  // then no note is said to hold every word. One no chunk holds has nothing to score. What a slot costs is a row
  // for each chunk the reader sees holding each of its phrases, so a glossary term that doesn't fit is scored by
  // the question's own spelling alone, and a slot that still doesn't fit is passed over for the ones after it.
  // (Under a type scope the chunks it can't see are scored too and dropped after: at most `MAX_SCOPED_PHRASES`
  // phrases' worth, which no budget drawn from them may cut.)
  const slots: typeof weighed = [];
  let cost = 0;
  // Whether every slot asked was scored whole: then the index alone says what a note holds.
  let complete = asked.every((slot, at) => slot.length === read[at]?.length);
  for (const slot of weighed.toSorted((a, b) => a.seen - b.seen)) {
    if (slot.seen === 0) continue;
    const costOf = (phrases: typeof slot.phrases) => phrases.reduce((sum, phrase) => sum + phrase.seen, 0);
    const phrases = cost + costOf(slot.phrases) > MAX_HITS ? slot.phrases.slice(0, 1) : slot.phrases;
    // The rarest is scored whatever it costs, by one spelling at least: one pass over a table at most, and a word
    // every chunk holds still finds them.
    const fits = slots.length === 0 || cost + costOf(phrases) <= MAX_HITS;
    complete &&= fits && phrases === slot.phrases;
    if (!fits) continue;
    slots.push({ ...slot, phrases });
    cost += costOf(phrases);
  }
  const whole = weighed.reduce((sum, slot) => sum + slot.weight, 0);
  const placeOf = new Map(weighed.map((slot, at) => [slot.slot, at]));
  /**
   * What a chunk is said to hold: its share by the scored slots it holds, and `every` when it holds as many slots
   * as were asked. Summed here in one order, so two chunks holding the same slots have the same share to the last
   * bit, and the score orders them.
   */
  const holding = (scored: ReadonlyArray<(typeof weighed)[number]>, holds = scored.length) => ({
    share: scored.reduce((sum, slot) => sum + slot.weight, 0) / whole,
    every: holds === asked.length,
    holds: scored.map((slot) => placeOf.get(slot.slot) ?? -1),
  });
  // A chunk holding two spellings of a glossary slot holds the slot once, by its better spelling.
  const bySlot = slots.some((slot) => slot.phrases.length > 1)
    ? "(SELECT id, slot, max(weight) AS weight, max(part) AS part FROM hits GROUP BY id, slot)"
    : "hits";
  const all = tables.flatMap(({ family, size: tableSize }, f) => {
    // Each phrase with its slot, the slot's weight, and what turns FTS5's bm25 (negative, in this table's own
    // weight) into the phrase's score over what the reader sees.
    const terms = slots.flatMap((slot, at) =>
      slot.phrases.map((phrase) => [
        at,
        phrase.match,
        slot.weight,
        -phrase.idf / ownIdf(tableSize, phrase.own[f] ?? 0),
      ]),
    );
    return sql
      .all<Candidate & { readonly slots: number; readonly score: number }>(
        // Each part is cut to nine places (by a cast: `round` cost a fifth of the search): dividing out the table's
        // own weight leaves a last-place residue that turns on its counts, hidden chunks' included, and would order
        // two equal hits. Two parts either side of a ninth place can still differ: rare, not impossible.
        // Both materialized: the terms so each is read from the JSON once, the hits so SQLite doesn't fold `bm25`
        // into the aggregates, where FTS5 can't run it. A chunk's slots count once each, as a bit each (there are
        // at most `MAX_SLOTS`). Then one row per note or page, from its best chunk (SQLite takes the other columns
        // from the row `max` picks): the one holding the most by weight, and of those the best score. `BEST` makes
        // the two one number.
        `WITH terms AS MATERIALIZED (
           SELECT value ->> 0 AS slot, value ->> 1 AS phrase, value ->> 2 AS weight, value ->> 3 AS scale
           FROM json_each(?)),
         hits AS MATERIALIZED (
           SELECT ${FTS[family]}.rowid AS id, terms.slot AS slot, terms.weight AS weight,
             ${owners ? "terms.weight" : `CAST(bm25(${FTS[family]}) * terms.scale * 1e9 AS INTEGER) / 1e9`} AS part
           FROM terms JOIN ${FTS[family]} ON ${FTS[family]} MATCH terms.phrase
           ${
             owners
               ? `JOIN chunks AS chosen ON chosen.id=${FTS[family]}.rowid LEFT JOIN notes AS live ON live.id=chosen.noteId
             WHERE chosen.noteId IN (SELECT value FROM json_each(?)) AND (live.rev IS NULL OR live.rev=chosen.rev)`
               : ""
           }),
         scored AS (${
           // One phrase names a chunk once, and grouping them costs a quarter of the statement.
           terms.length === 1
             ? "SELECT id, 1 << slot AS slots, weight AS held, part AS score FROM hits"
             : `SELECT id, sum(1 << slot) AS slots, sum(weight) AS held, sum(part) AS score FROM ${bySlot} GROUP BY id`
         }),
         best AS MATERIALIZED (
           SELECT chunks.id AS chunkId, chunks.noteId AS owner, chunks.fileSha AS fileSha, chunks.page AS page,
             chunks.rev AS rev, scored.slots AS slots, scored.score AS score, max(${BEST}) AS best
           FROM scored JOIN chunks ON chunks.id = scored.id WHERE chunks.family = ?
           GROUP BY chunks.noteId, chunks.page)
         SELECT best.chunkId AS chunkId, best.owner AS owner, best.fileSha AS fileSha, best.page AS page,
           coalesce(notes.class, ${FILE_CLASS}) AS class, notes.type AS type,
           coalesce(best.rev < notes.rev, 0) AS stale, best.slots AS slots, best.score AS score
         FROM best
         LEFT JOIN notes ON notes.id = best.owner AND notes.deletedAt IS NULL
         LEFT JOIN files ON files.sha256 = best.fileSha AND best.owner = 'file:' || best.fileSha
         WHERE coalesce(notes.class, ${FILE_CLASS}) = ? AND (? IS NULL OR notes.type IN (SELECT value FROM json_each(?)))
         ORDER BY best.best DESC`,
        JSON.stringify(terms),
        ...(owners ? [selected] : []),
        family,
        family,
        types,
        types,
      )
      .flatMap(({ slots: bits, score, ...candidate }): Array<Ranked> =>
        (owners ? owners.has(candidate.owner) : project(candidate, principal))
          ? [{ candidate, ...holding(slots.filter((_, at) => bits & (1 << at))), score }]
          : [],
      );
  });
  // An older revision's words only nominate its note: what counts is what its current text holds, of every slot
  // asked. Judged when asked for, since each takes reading the note: after a bulk edit most notes wait for their
  // re-index. `held` is `undefined` for a note holding nothing.
  const stems = new Map<string, string>();
  const judged = new Map<string, (Ranked & { readonly held: number }) | undefined>();
  const judge = (candidate: Candidate, score: number) => {
    const key = keyOf(candidate);
    if (!judged.has(key)) {
      const [best] = heldNow(sql, candidate, asked, stems)
        .map((held) => ({
          held: held.length,
          // Its text is credited with the slots a current note would be: the scored ones, and the ones no chunk
          // in the index holds yet.
          ...holding(
            weighed.filter(
              (slot, at) => held.includes(at) && (slot.seen === 0 || slots.some((s) => s.slot === slot.slot)),
            ),
            held.length,
          ),
        }))
        .toSorted((a, b) => b.share - a.share || b.held - a.held);
      judged.set(key, best && best.held > 0 ? { candidate, ...best, score } : undefined);
    }
    return judged.get(key);
  };
  // By what the index holds, each judged in turn. It stops once the pool is full of notes no worse than the next
  // one's index entry: a stale note judged down must not keep out a current one that ranks above it now. One an
  // edit would move up past that point waits for its re-index.
  const pool: Array<Ranked> = [];
  for (const note of all.toSorted(byRank)) {
    const worst = pool[POOL - 1];
    if (worst && byRank(worst, note) <= 0) break;
    const kept = note.candidate.stale ? judge(note.candidate, note.score) : note;
    // In its place by what it was judged to hold: most are where the index put them, at the end.
    if (kept && kept.share > 0)
      pool.splice(pool.findLastIndex((above) => byRank(above, kept) <= 0) + 1, 0, kept);
  }
  const byKey = new Map(all.map((note) => [keyOf(note.candidate), note]));
  /** The share of a chunk holding every scored slot, and whether each of those was scored by all its spellings. */
  const { share: scored } = holding(slots);
  const exact = slots.every((slot) => slot.phrases.length === asked[read.indexOf(slot.slot)]?.length);
  return {
    pool: pool.slice(0, POOL),
    held: (candidate: Candidate): "every" | "some" | undefined => {
      if (candidate.stale) return label(judge(candidate, 0));
      // For a current note the index is the authority on the slots it scored: its own tokenizer read them. When
      // every slot asked was scored whole, that is all there is to say.
      const indexed = byKey.get(keyOf(candidate));
      if (complete) return label(indexed);
      // Otherwise a slot or a spelling went unscored or unread, which any hit may hold, and its text says. Not
      // read for a note whose best chunk lacks a slot that was scored by all its spellings: none of its chunks
      // holds every one, so it is `some`. (By a spelling left out, a chunk may hold a slot the index says it lacks.)
      if (exact && indexed && indexed.share < scored) return "some";
      return label(judge(candidate, 0)) ?? label(indexed && { every: false });
    },
    words: slots.flatMap((slot) => slot.slot),
    scored: slots.length,
    absent: weighed.filter((slot) => slot.seen === 0).length,
    pairs: cost,
    /** How many notes and pages had their text read so far (`judge`): asked after every hit is labelled. */
    reads: () => judged.size,
  };
}

/**
 * A chunk's place among its note's chunks as one number for `max`: the weight it holds, then its score. Two sets of
 * slots differ in weight by far more than a billionth of any score, so the score orders chunks holding the same; if
 * two ever came closer, either would stand for the note as well.
 */
const BEST = "scored.held * 1e9 + scored.score";

/** The larger share of the question first, then the higher score, then by note and page. */
const byRank = (a: Ranked, b: Ranked) =>
  b.share - a.share ||
  b.score - a.score ||
  (a.candidate.owner < b.candidate.owner ? -1 : a.candidate.owner > b.candidate.owner ? 1 : 0) ||
  (a.candidate.page ?? 0) - (b.candidate.page ?? 0);

/** The weight FTS5's `bm25` gives a phrase held by `holders` of a table's `rows` (its IDF, floored as FTS5 floors it). */
function ownIdf(rows: number, holders: number): number {
  const idf = Math.log((rows - holders + 0.5) / (holders + 0.5));
  return idf > 0 ? idf : 1e-6;
}

/**
 * The visible chunks with a vector of `model`, nearest the question first, by exact cosine over every one: the
 * best chunk of each note or page, each judged near or not (`bestOfEach`).
 *
 * The vectors are held in memory between questions (`heldVectors`), which is most of what a question used to cost:
 * reading 20k of them from SQLite with their joins took longer than comparing them. Who may see what is still
 * asked of SQLite for every question, per note and file rather than per chunk, so nothing about privacy is held.
 */
function nearestChunks(
  sql: Sql,
  principal: Principal,
  families: ReadonlyArray<Family>,
  types: string | null,
  vector: ReadonlyArray<number>,
  model: string,
): Nearest & { readonly vectors: Trace["vectors"] } {
  // The shared vector cache covers the whole record. A selected search uses only current chunks.
  if (principal.selection)
    return { ...nearestStreamed(sql, principal, families, types, vector, model), vectors: "streamed" };
  const had = HELD.get(sql);
  const held = heldVectors(sql, model);
  return held
    ? {
        ...nearestHeld(sql, principal, families, types, vector, model, held),
        vectors: held === had ? "held" : "loaded",
      }
    : { ...nearestStreamed(sql, principal, families, types, vector, model), vectors: "streamed" };
}

/** Whether every chunk this principal may search has a vector from this model. */
export function completeVectors(sql: Sql, principal: Principal, model: string): boolean {
  const types = principal.types ? JSON.stringify(principal.types) : null;
  const families: ReadonlyArray<Family> = principal.sensitive ? ["normal", "sensitive"] : ["normal"];
  const owners = selectedOwners(sql, principal);
  if (owners) {
    const rows = families.flatMap((family) =>
      sql.all<{ present: number }>(
        `SELECT EXISTS (SELECT 1 FROM vectors WHERE vectors.chunkId=chunks.id AND vectors.model=?) AS present FROM chunks AS embedded ${visible("embedded.id")} AND chunks.noteId IN (SELECT value FROM json_each(?)) AND (notes.rev IS NULL OR notes.rev=chunks.rev)`,
        model,
        family,
        types,
        types,
        JSON.stringify([...owners]),
      ),
    );
    return rows.length > 0 && rows.every((row) => row.present);
  }
  return (
    !families.some((family) => unembedded(sql, family, types, model)) &&
    families.some(
      (family) =>
        sql.all(`SELECT 1 FROM chunks AS embedded ${visible("embedded.id")} LIMIT 1`, family, types, types)
          .length > 0,
    )
  );
}

/** Whether any chunk of `family` the type scope lets through has no vector of `model`. */
const unembedded = (sql: Sql, family: Family, types: string | null, model: string) =>
  sql.all(
    `SELECT 1 FROM chunks AS embedded ${visible("embedded.id")}
       AND NOT EXISTS (SELECT 1 FROM vectors WHERE vectors.chunkId = chunks.id AND vectors.model = ?) LIMIT 1`,
    family,
    types,
    types,
    model,
  ).length > 0;

/** A chunk the meaning's ranking found, and its cosine to the question. */
interface Cosine {
  readonly candidate: Candidate;
  readonly similarity: number;
}

/** The nearest chunk of a note or page, and whether it stands out from the rest (`NEAR_Z`), by how much (`z`). */
interface Near extends Cosine {
  readonly near: boolean;
  /** Deviations above the mean; none when there were too few notes to judge by. */
  readonly z?: number;
}

/** The meaning's ranking: the best chunk of each note or page (`bestOfEach`), and how many chunks it compared. */
interface Nearest {
  readonly near: Array<Near>;
  readonly compared: number;
}

/**
 * The best chunk of each note or page among `ranked`, best first, each judged near or not against all of them. Every
 * one, not a ranking's pool: what lies past the pool is far too, and a note missing from it has no vector yet.
 */
function bestOfEach(ranked: ReadonlyArray<Cosine>): Array<Near> {
  const seen = new Set<string>();
  const best: Array<Cosine> = [];
  for (const one of ranked.toSorted(
    (a, b) => b.similarity - a.similarity || a.candidate.chunkId - b.candidate.chunkId,
  )) {
    const key = keyOf(one.candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    best.push(one);
  }
  const mean = best.reduce((sum, { similarity }) => sum + similarity, 0) / best.length;
  const spread = Math.sqrt(
    best.reduce((sum, { similarity }) => sum + (similarity - mean) ** 2, 0) / best.length,
  );
  const judged = best.length >= SPREAD_NOTES && spread > 0;
  return best.map((one) => {
    if (!judged) return { ...one, near: true };
    const z = (one.similarity - mean) / spread;
    return { ...one, near: z >= NEAR_Z, z };
  });
}

/**
 * Every vector read from SQLite for this one question: what a record too large to hold in memory falls back to, and
 * what `nearestHeld` must agree with to the last bit (search-cases.ts).
 */
export function nearestStreamed(
  sql: Sql,
  principal: Principal,
  families: ReadonlyArray<Family>,
  types: string | null,
  vector: ReadonlyArray<number>,
  model: string = EMBED_MODEL,
): Nearest {
  const owners = selectedOwners(sql, principal);
  const compared = families
    .flatMap((family) =>
      sql.all<Candidate & { readonly q: ArrayBuffer | Uint8Array }>(
        `SELECT ${CANDIDATE}, vectors.q AS q FROM vectors ${visible("vectors.chunkId")} AND vectors.model = ?
          ${owners ? "AND chunks.noteId IN (SELECT value FROM json_each(?)) AND (notes.rev IS NULL OR notes.rev=chunks.rev)" : ""}`,
        family,
        types,
        types,
        model,
        ...(owners ? [JSON.stringify([...owners])] : []),
      ),
    )
    .filter((row) => (owners ? owners.has(row.owner) && !row.stale : project(row, principal)))
    .flatMap(({ q, ...candidate }) => {
      const similarity = cosine(vector, dequantize(q));
      return similarity === undefined ? [] : [{ candidate, similarity }];
    });
  return { near: bestOfEach(compared), compared: compared.length };
}

/** One stored vector in memory: whose chunk it is, and where its numbers are. */
interface Slot {
  readonly chunkId: number;
  readonly family: Family;
  readonly fileSha: string | null;
  readonly page: number | null;
  readonly rev: number;
  /** Where its components start in `Held.numbers`, and how many there are. */
  readonly at: number;
  readonly size: number;
  /** Its length as a vector, worked out the first time it is compared (-1 until then). */
  norm: number;
}

interface Held {
  /** The `chunks` mark in `meta` when these were read: `putChunks` writes a new one. */
  readonly version: string;
  /** The model whose vectors these are. */
  readonly model: string;
  /** Every vector's components, one after another; absent for a record too large to hold. */
  readonly numbers?: Int8Array;
  readonly byOwner: ReadonlyMap<string, ReadonlyArray<Slot>>;
}

/**
 * The most vector bytes held per record: about 65k chunks of 768 numbers, a third of a Durable Object's 128 MB. A
 * larger record reads its vectors for each question, as every record once did.
 */
const HELD_BYTES = 48 * 1024 * 1024;

/** A record's vectors, by its database handle: gone with the handle, and never shared between records. */
const HELD = new WeakMap<Sql, Held>();

/**
 * The record's vectors in memory, read again only after `putChunks` wrote; `undefined` for a record too large to
 * hold. A chunk's vector never changes (re-indexing a note makes new chunks), and a chunk whose note is gone is
 * never asked for, so the mark `putChunks` leaves is the only thing that can make these stale.
 */
function heldVectors(sql: Sql, model: string): Held | undefined {
  const version = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'chunks'")[0]?.value ?? "";
  const have = HELD.get(sql);
  if (have?.version === version && have.model === model) return have.numbers ? have : undefined;
  const [{ bytes } = { bytes: 0 }] = sql.all<{ bytes: number }>(
    "SELECT coalesce(sum(length(q)), 0) AS bytes FROM vectors WHERE model = ?",
    model,
  );
  if (bytes > HELD_BYTES) {
    HELD.set(sql, { version, model, byOwner: new Map() });
    return undefined;
  }
  const numbers = new Int8Array(bytes);
  const byOwner = new Map<string, Array<Slot>>();
  let at = 0;
  for (const row of sql.all<
    Omit<Slot, "at" | "size" | "norm"> & { owner: string; q: ArrayBuffer | Uint8Array }
  >(
    `SELECT vectors.chunkId AS chunkId, chunks.noteId AS owner, chunks.family AS family, chunks.fileSha AS fileSha,
       chunks.page AS page, chunks.rev AS rev, vectors.q AS q
     FROM vectors JOIN chunks ON chunks.id = vectors.chunkId WHERE vectors.model = ?`,
    model,
  )) {
    const stored = dequantize(row.q);
    const size = stored.length;
    numbers.set(stored, at);
    const slot = {
      chunkId: row.chunkId,
      family: row.family,
      fileSha: row.fileSha,
      page: row.page,
      rev: row.rev,
      at,
      size,
      norm: -1,
    };
    const slots = byOwner.get(row.owner);
    if (slots) slots.push(slot);
    else byOwner.set(row.owner, [slot]);
    at += size;
  }
  const held = { version, model, numbers, byOwner };
  HELD.set(sql, held);
  return held;
}

/**
 * `nearestStreamed` from the vectors in memory. Each note and file the principal may see is read from SQLite now
 * (its class, type and revision: the same checks, per owner), and only its chunks are compared.
 */
export function nearestHeld(
  sql: Sql,
  principal: Principal,
  families: ReadonlyArray<Family>,
  types: string | null,
  vector: ReadonlyArray<number>,
  model: string = EMBED_MODEL,
  held: Held | undefined = heldVectors(sql, model),
): Nearest {
  if (principal.selection) return nearestStreamed(sql, principal, families, types, vector, model);
  const numbers = held?.numbers;
  if (!held || !numbers) return nearestStreamed(sql, principal, families, types, vector, model);
  const question = Float64Array.from(vector);
  const size = question.length;
  const ranked: Array<Cosine> = [];
  let compared = 0;
  for (const family of families) {
    // A file has no type, so a type-scoped principal sees none, as in `visible`.
    const owners = sql.all<{ owner: string; class: Family; type: string | null; rev: number | null }>(
      `SELECT id AS owner, class, type, rev FROM notes
       WHERE deletedAt IS NULL AND class = ? AND (? IS NULL OR type IN (SELECT value FROM json_each(?)))
       UNION ALL
       SELECT 'file:' || sha256, ${FILE_CLASS}, NULL, NULL FROM files WHERE ${FILE_CLASS} = ? AND ? IS NULL`,
      family,
      types,
      types,
      family,
      types,
    );
    for (const seen of owners) {
      if (!project(seen, principal)) continue;
      const { owner, rev } = seen;
      const slots = held.byOwner.get(owner);
      if (!slots) continue;
      const files = rev === null;
      // The best chunk of each note or page is all the fusion takes, so only that one is kept as it goes: one for
      // a note, one a page for a file.
      let lead: Slot | undefined;
      let leadBy = 0;
      const pages = files ? new Map<number, { slot: Slot; similarity: number }>() : undefined;
      for (const slot of slots) {
        if (slot.family !== family || slot.size !== size) continue;
        // A file's own chunks are the ones named for its bytes; a note's are any it owns.
        if (files && (slot.fileSha === null || owner !== fileOwner(slot.fileSha))) continue;
        if (slot.norm < 0) {
          let squares = 0;
          for (let n = slot.at; n < slot.at + size; n++) squares += (numbers[n] ?? 0) * (numbers[n] ?? 0);
          slot.norm = Math.sqrt(squares);
        }
        if (slot.norm === 0) continue;
        compared++;
        // Added up in the order `cosine` adds them, so the two ways agree to the last bit; four to a turn of the
        // loop, which is all the speed that order leaves.
        let dot = 0;
        let i = 0;
        for (const from = slot.at; i + 3 < size; i += 4) {
          dot += (numbers[from + i] ?? 0) * (question[i] ?? 0);
          dot += (numbers[from + i + 1] ?? 0) * (question[i + 1] ?? 0);
          dot += (numbers[from + i + 2] ?? 0) * (question[i + 2] ?? 0);
          dot += (numbers[from + i + 3] ?? 0) * (question[i + 3] ?? 0);
        }
        for (; i < size; i++) dot += (numbers[slot.at + i] ?? 0) * (question[i] ?? 0);
        const similarity = dot / slot.norm;
        if (pages) {
          const page = slot.page ?? 1;
          const leads = pages.get(page);
          if (
            !leads ||
            similarity > leads.similarity ||
            (similarity === leads.similarity && slot.chunkId < leads.slot.chunkId)
          )
            pages.set(page, { slot, similarity });
        } else if (!lead || similarity > leadBy || (similarity === leadBy && slot.chunkId < lead.chunkId)) {
          lead = slot;
          leadBy = similarity;
        }
      }
      const bests = pages ? [...pages.values()] : lead ? [{ slot: lead, similarity: leadBy }] : [];
      for (const { slot, similarity } of bests)
        ranked.push({
          similarity,
          candidate: {
            chunkId: slot.chunkId,
            owner,
            fileSha: slot.fileSha,
            page: slot.page,
            class: seen.class,
            type: seen.type,
            stale: rev !== null && slot.rev < rev ? 1 : 0,
          },
        });
    }
  }
  return { near: bestOfEach(ranked), compared };
}

/** Cosine similarity, up to the question's own length, which is the same for every vector; undefined if the sizes differ. */
function cosine(question: ReadonlyArray<number>, stored: Int8Array): number | undefined {
  if (stored.length !== question.length) return undefined;
  let dot = 0;
  let norm = 0;
  for (let i = 0; i < stored.length; i++) {
    const x = stored[i] ?? 0;
    dot += x * (question[i] ?? 0);
    norm += x * x;
  }
  return norm === 0 ? undefined : dot / Math.sqrt(norm);
}

const isFilePage = (candidate: Candidate): candidate is Candidate & { readonly fileSha: string } =>
  candidate.fileSha !== null && candidate.owner === fileOwner(candidate.fileSha);

const found = (candidate: Candidate): Found =>
  isFilePage(candidate)
    ? { fileSha: candidate.fileSha, page: candidate.page ?? 1 }
    : { noteId: candidate.owner };

const keyOf = (candidate: Candidate) =>
  isFilePage(candidate) ? `${candidate.fileSha}#p${candidate.page ?? 1}` : candidate.owner;

/**
 * A hit's snippet. A note's chunk can be from an older revision until the note is re-indexed, so its snippet is cut
 * from the note's current text, never the chunk's: from the same section, or after a retitle (a header names the
 * title) from the first section that holds a word. A file's pages are its bytes' text, which never changes.
 * `undefined` when the note is gone or no longer visible. `words` is empty for a hit found by meaning alone.
 */
function snippetOf(
  sql: Sql,
  principal: Principal,
  candidate: Candidate,
  words: ReadonlyArray<string>,
): { readonly snippet: string; readonly section?: string } | undefined {
  const [chunk] = sql.all<{ header: string; text: string }>(
    "SELECT header, text FROM chunks WHERE id = ?",
    candidate.chunkId,
  );
  if (!chunk) return undefined;
  if (isFilePage(candidate)) return { snippet: excerpt(chunk.text, words) };
  const note = project(getNote(sql, candidate.owner), principal);
  if (!note || note.deletedAt !== null) return undefined;
  const sections = chunkNote(note);
  const same = sections.find((s) => s.header === chunk.header);
  const holds = (s: ChunkInput | undefined) => s !== undefined && locate(`${s.header} ${s.text}`, words) >= 0;
  const section = (words.length > 0 ? [same, ...sections].find(holds) : undefined) ?? same ?? sections[0];
  return {
    snippet: excerpt(section?.text ?? "", words),
    ...(section?.heading !== undefined && { section: section.heading }),
  };
}

/**
 * The slots of the question each section of a candidate's text holds, as FTS5 matches a chunk: a slot holds when
 * one of its words or phrases does, each word whole, and one that cuts into several (`transit-apps`) as those words
 * in a row. The text is the note's own when its chunks are from an older revision, and otherwise its chunks', which
 * is all a cleared file's page has.
 */
function heldNow(
  sql: Sql,
  candidate: Candidate,
  slots: ReadonlyArray<ReadonlyArray<string>>,
  stems: Map<string, string>,
): Array<Array<number>> {
  const note = candidate.stale ? getNote(sql, candidate.owner) : undefined;
  const sections = candidate.stale
    ? note
      ? chunkNote(note)
      : []
    : sql.all<{ header: string; text: string }>(
        "SELECT header, text FROM chunks WHERE noteId = ? AND page IS ?",
        candidate.owner,
        candidate.page,
      );
  const phrases = slots.map((slot) => slot.map((phrase) => tokens(phrase, stems)));
  const held: Array<Array<number>> = [];
  for (const s of sections) {
    // A phrase stays inside one column, header or text, as in FTS5.
    const columns = [tokens(s.header, stems), tokens(s.text, stems)];
    const holds = phrases.flatMap((slot, at) =>
      slot.some((phrase) => columns.some((have) => phraseAt(have, phrase) >= 0)) ? [at] : [],
    );
    held.push(holds);
    // One section holding every slot settles it: a long note's other sections needn't be read.
    if (holds.length === slots.length) break;
  }
  return held;
}

/** A phrase as FTS5 reads text: its own syntax in it is just text, and a NUL, which would end the query, a space. */
const quote = (phrase: string) => `"${phrase.replaceAll('"', '""').replaceAll("\0", " ")}"`;

/**
 * The glossary's groups (docs/product/features/customization.md): a term and what it also means, from each
 * `settings/` glossary note the reader may see (`terms: {CGPA: GPA, NTU: Northvale Technical University}`).
 */
function glossary(sql: Sql, principal: Principal): Array<Array<string>> {
  return listNotes(sql, { type: "Settings" })
    .filter((note) => note.kind === "glossary" && project(note, principal))
    .flatMap((note) => {
      const terms: unknown = JSON.parse(note.fm)["terms"];
      if (typeof terms !== "object" || terms === null || Array.isArray(terms)) return [];
      return Object.entries(terms).map(([term, means]) => [
        term,
        ...[means].flat().filter((m): m is string => typeof m === "string"),
      ]);
    });
}

/**
 * The question's words as slots: a word on its own, or where words spell a glossary term or one of its meanings,
 * those words with every other spelling of it, so "my NTU grades" also finds "Northvale Technical University".
 * Both ways, longest phrase first; words are matched as FTS5 matches them (`tokens`).
 */
function rewrite(
  words: ReadonlyArray<string>,
  groups: ReadonlyArray<ReadonlyArray<string>>,
): Array<Array<string>> {
  const phrases = groups
    .flatMap((group) => group.map((phrase) => ({ tokens: tokens(phrase), group })))
    .filter((phrase) => phrase.tokens.length > 0)
    .toSorted((a, b) => b.tokens.length - a.tokens.length);
  const slots: Array<Array<string>> = [];
  for (let i = 0; i < words.length;) {
    const spelled = phrases
      .map(({ tokens: phrase, group }) => ({ n: spans(words, i, phrase), group }))
      .find(({ n }) => n > 0);
    if (!spelled) {
      slots.push([words[i] ?? ""]);
      i++;
      continue;
    }
    slots.push([...new Set([words.slice(i, i + spelled.n).join(" "), ...spelled.group.map(fold)])]);
    i += spelled.n;
  }
  return slots;
}

/** How many of `words`, from `i`, spell exactly `phrase` (as tokens), or 0. */
function spans(words: ReadonlyArray<string>, i: number, phrase: ReadonlyArray<string>): number {
  const have: Array<string> = [];
  for (let n = 1; i + n <= words.length; n++) {
    have.push(...tokens(words[i + n - 1] ?? ""));
    if (have.length >= phrase.length)
      return have.length === phrase.length && have.every((token, k) => token === phrase[k]) ? n : 0;
  }
  return 0;
}

/** Where `phrase` starts in `have`, its words in a row, or -1. */
const phraseAt = (have: ReadonlyArray<string>, phrase: ReadonlyArray<string>) =>
  have.findIndex((_, i) => phrase.every((token, k) => have[i + k] === token));

// A word as unicode61 cuts one with marks as word characters (schema.ts); the joiners `fold` drops stay inside it.
const WORD = /[\p{L}\p{N}\p{M}\p{Co}\u200C\u200D]+/gu;

/**
 * The words of `text` as FTS5 compares them (`loose`, then its stemmer), each with where it starts in `text`. `stems`
 * remembers the words cut so far, for a caller that reads many notes in one search: a note repeats its words. It
 * lives no longer than that search, so one reader's words are never kept for the next.
 */
const wordsAt = (text: string, stems?: Map<string, string>) =>
  Array.from(text.matchAll(WORD), ({ 0: word, index }) => {
    const cut = stems?.get(word) ?? stem(loose(word));
    stems?.set(word, cut);
    return { word: cut, index };
  }).filter((w) => w.word);

/** The words of `text` as FTS5 compares them. */
const tokens = (text: string, stems?: Map<string, string>) => wordsAt(text, stems).map((w) => w.word);

/** The words of `text` as written, without case or diacritics: what a list of words is checked against. */
const plain = (text: string) => Array.from(text.matchAll(WORD), ([word]) => loose(word)).filter(Boolean);

/** About this many characters of text around a hit's first matching word. */
const SNIPPET = 240;

function excerpt(text: string, words: ReadonlyArray<string>): string {
  const flat = text.replaceAll(/\s+/g, " ").trim().normalize("NFC");
  const place = locate(flat, words);
  const at = place < 0 ? flat.length : place;
  let start = at === flat.length ? 0 : Math.max(0, at - SNIPPET / 3);
  if (start > 0) start = flat.lastIndexOf(" ", start) + 1;
  let end = Math.min(flat.length, start + SNIPPET);
  if (end < flat.length && flat.lastIndexOf(" ", end) > at) end = flat.lastIndexOf(" ", end);
  // Never half of a character outside the Basic Multilingual Plane.
  const cut = flat.slice(start, end).replaceAll(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
  return `${start > 0 ? "…" : ""}${cut}${end < flat.length ? "…" : ""}`;
}

/**
 * Where in `text` the first of the question's `words` starts, matched as FTS5 matches it (whole words, and a word
 * that cuts into several as those words in a row), or -1.
 */
function locate(text: string, words: ReadonlyArray<string>): number {
  const have = wordsAt(text);
  const cut = have.map((w) => w.word);
  // A word of punctuation alone is no phrase, as FTS5 ignores it.
  const starts = words
    .map((phrase) => tokens(phrase))
    .filter((phrase) => phrase.length > 0)
    .map((phrase) => have[phraseAt(cut, phrase)]?.index)
    .filter((index) => index !== undefined);
  return starts.length > 0 ? Math.min(...starts) : -1;
}

// The combining marks unicode61's `remove_diacritics` drops, wherever they stand (SQLite's
// sqlite3Fts5UnicodeIsdiacritic). Any other mark stays in its word, as the tokenizer's categories keep it.
const DROPPED = /[\u0300-\u0304\u0306-\u030C\u030F\u0311\u031B\u0323-\u0328\u032D\u032E\u0330\u0331]/g;
const FORMS: Readonly<Record<string, string>> = {
  ς: "σ",
  µ: "μ",
  ſ: "s",
  ẛ: "s",
  ϐ: "β",
  ϑ: "θ",
  ϕ: "φ",
  ϖ: "π",
  ϰ: "κ",
  ϱ: "ρ",
  ϵ: "ε",
};
// Latin letters it leaves whole, though each is a letter and one of those marks.
const WHOLE = new Set("ǡǣǯǽǿ");

/**
 * Text as FTS5 compares it, to find a word in it: folded (`fold`), without case, and without the diacritics
 * `remove_diacritics` drops: those marks anywhere, and from a Latin letter that carries one built in. Checked against
 * SQLite over every letter of the Basic Multilingual Plane; what differs is the case of letters Unicode gained after
 * SQLite's tables (Cherokee, Georgian capitals), which SQLite doesn't fold. So for a current chunk the index's own
 * word for it stands (`held`), and this reads only what the index wasn't asked.
 */
const loose = (text: string) =>
  fold(text)
    .toLowerCase()
    .replaceAll(/(?![\0-\u007F])\p{Script=Latin}/gu, (letter) =>
      WHOLE.has(letter) ? letter : letter.normalize("NFD").replaceAll(DROPPED, "").normalize("NFC"),
    )
    .replaceAll(DROPPED, "")
    // unicode61 folds a word-final sigma to the plain one, and these letter forms to their letters; JS keeps them.
    .replaceAll(/[ςµſẛϐϑϕϖϰϱϵ]/g, (form) => FORMS[form] ?? form);

// Every text value in a live note's front-matter that could be a relation: a relative `.md` path or a note id,
// with the top-level field it sits in (`supersedes`, `proves`, a source's `resource`). Body links come after.
const RELATIONS = `SELECT notes.id AS id, notes.path AS path, top.key AS field, j.value AS value
  FROM notes, json_each(notes.fm) AS top, json_tree(notes.fm, top.fullkey) AS j
  WHERE notes.deletedAt IS NULL AND top.key != 'id' AND j.type = 'text'
    AND (j.value LIKE '%.md' OR length(j.value) = 26)
  ORDER BY notes.path, j.fullkey`;

/**
 * A body link to a note: `[text](../people/dr-okafor.md)`, `[text](<Rôles/Stage 2024.md>)`, with optional
 * `#heading` and optional link title `"Title"`. Case-insensitive on `.md`.
 */
const LINK =
  /\]\((?:<([^<>#\r\n]+?\.md)(?:#[^<>#\r\n]*)?>|([^()<>\s#]+?\.md)(?:#[^()<>\s]*)?)(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\)))?\)/gi;

/** Removes fenced code blocks and inline code spans so code examples don't produce phantom graph edges. */
function proseOnly(body: string): string {
  const out: Array<string> = [];
  let fence: { char: string; length: number } | undefined;
  for (const line of body.split("\n")) {
    const next = nextFence(line, fence);
    if (next !== fence) {
      fence = next;
      continue;
    }
    if (!fence) out.push(stripInlineCode(line));
  }
  return out.join("\n");
}

function stripInlineCode(line: string): string {
  let out = "";
  for (let i = 0; i < line.length;) {
    if (line[i] !== "`") {
      out += line[i++];
      continue;
    }
    let ticks = 0;
    while (line[i + ticks] === "`") ticks++;
    const close = line.indexOf("`".repeat(ticks), i + ticks);
    if (close < 0) {
      out += line.slice(i, i + ticks);
      i += ticks;
    } else {
      i = close + ticks;
    }
  }
  return out;
}

/** Every body link in the live notes, as a relation in a field named `body`. */
function bodyLinks(sql: Sql) {
  return sql
    .all<{ id: string; path: string; raw: string }>(
      "SELECT id, path, raw FROM notes WHERE deletedAt IS NULL AND lower(raw) LIKE '%](%.md%' ORDER BY path",
    )
    .flatMap(({ id, path, raw }) =>
      Array.from(proseOnly(splitNote(raw).body).matchAll(LINK), (match) => ({
        id,
        path,
        field: "body",
        value: decodeLink(match[1] ?? match[2] ?? ""),
      })),
    );
}

/** A link's path with `%20` and the like decoded, as Obsidian writes a space; one that doesn't decode, as it is. */
function decodeLink(link: string): string {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

/** A path's file name as `pathKey` compares it. */
const fileName = (path: string) => path.normalize("NFC").toLowerCase().split("/").at(-1) ?? "";

/**
 * One hop of the graph from the note hits, best hit first: the notes a hit's relations and body links name, and
 * the notes whose relations or body links name a hit, and, given `now`, the `meets` edges from a note to an
 * application whose requirement it meets then. Edges are read from the notes at query time and resolved as
 * approvals resolve relations (`relationResolver`), so they are always the current revision's. Every neighbor
 * passes `project`.
 */
export function neighbors(
  sql: Sql,
  principal: Principal,
  hits: ReadonlyArray<string>,
  limit: number,
  now: number | undefined,
): Array<Neighbor> {
  if (hits.length === 0) return [];
  const resolve = relationResolver(sql);
  const isHit = new Set(hits);
  // A relative relation ends with its target's file name, so only those, or a hit's id, can name a hit.
  const names = new Set(
    sql
      .all<{ path: string }>(
        "SELECT path FROM notes WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify(hits),
      )
      .map((note) => fileName(note.path)),
  );
  const near = new Map<string, Array<Neighbor>>(hits.map((id) => [id, []]));
  // `meets` first: a neighbor is listed once, under its first edge, and a letter `for` an application it meets is
  // better read as meeting it.
  const edges = [
    ...(now === undefined ? [] : meetsRelations(sql, principal, now)),
    ...sql.all<{ id: string; path: string; field: string; value: string }>(RELATIONS),
    ...bodyLinks(sql),
  ];
  for (const edge of edges) {
    const fromHit = isHit.has(edge.id);
    if (!fromHit && !isHit.has(edge.value) && !names.has(fileName(edge.value))) continue;
    const to = resolve(edge, edge.value);
    if (to === undefined) continue;
    const { field } = edge;
    if (fromHit) near.get(edge.id)?.push({ noteId: to, via: { noteId: edge.id, field, direction: "out" } });
    if (isHit.has(to)) near.get(to)?.push({ noteId: edge.id, via: { noteId: to, field, direction: "in" } });
  }
  const taken = new Set(hits);
  const result: Array<Neighbor> = [];
  for (const neighbor of hits.flatMap((id) => near.get(id) ?? [])) {
    if (result.length >= limit) break;
    if (taken.has(neighbor.noteId) || !project(getNote(sql, neighbor.noteId), principal)) continue;
    taken.add(neighbor.noteId);
    result.push(neighbor);
  }
  return result;
}

/**
 * Text as FTS5 holds and matches it: NFC, so a word typed in either Unicode form matches; without the Arabic
 * script's combining marks (harakat) or tatweel, so a vocalized word matches the plain one; and without zero-width
 * joiners, which unicode61 reads as spaces, so Bangla র‍্য and Persian or Urdu words with a ZWNJ stay whole. The
 * tokenizer (schema.ts) keeps other combining marks inside words, so Bangla and Hindi words stay whole.
 */
const fold = (text: string) =>
  text.normalize("NFC").replaceAll(/\u0640|\u200C|\u200D|[\p{Script_Extensions=Arabic}&&\p{Mn}]/gv, "");

/** A body up to this long is one chunk with the fields; a longer one is cut at its H2 headings. */
export const LONG_BODY = 2_000;

/**
 * The chunks an `index` job installs for a note, all in the family of its class: one chunk for a short note
 * (its fields as text, then its body), or for a long one the fields and any text before the first H2, then one
 * chunk per H2 section. Each starts with a template header naming the type and title, with no model call:
 * `[TestScore · IELTS Academic, November 2026]`, and `› <heading>` for a section.
 */
export function chunkNote(
  note: Pick<NoteRow, "raw" | "class" | "type" | "title" | "path">,
): Array<ChunkInput> {
  const header = `[${note.type ?? "Note"} · ${note.title ?? note.path}]`;
  const { yaml, body } = splitNote(note.raw);
  const fields = fieldsText(yaml);
  const chunk = (text: string, heading?: string): ChunkInput => ({
    family: note.class,
    header: heading === undefined ? header : `${header.slice(0, -1)} › ${heading}]`,
    text,
    ...(heading !== undefined && { heading }),
  });
  if (body.length <= LONG_BODY) return [chunk([fields, body.trim()].filter(Boolean).join("\n\n"))];
  const { lead, sections } = sectionsOf(body);
  return [
    chunk([fields, lead].filter(Boolean).join("\n\n")),
    ...sections.map((s) => chunk(s.text, s.heading)),
  ].filter((c) => c.text.length > 0 || c.header !== header);
}

/**
 * The chunks a cleared file installs, before the record gives them its class's family: one per page with text,
 * under a header naming the file's kind and page (`[transcript · page 2]`). The jobs consumer embeds the same
 * list, so its vectors pair with these by position.
 */
export function chunkFile(
  file: { readonly sha256: string; readonly kind: string | null },
  pages: ReadonlyArray<string>,
): Array<Omit<ChunkInput, "family">> {
  return pages.flatMap((page, i) =>
    page.trim()
      ? [
          {
            header: `[${file.kind ?? "document"} · page ${i + 1}]`,
            text: page.trim(),
            fileSha: file.sha256,
            page: i + 1,
          },
        ]
      : [],
  );
}

/**
 * An embedding as int8, scaled so its largest component is ±127. Cosine similarity ignores scale, so the scale
 * isn't kept; unit vectors keep a cosine above 0.999 against the original.
 */
export function quantize(vector: ReadonlyArray<number>): Uint8Array {
  const max = Math.max(...vector.map(Math.abs)) || 1;
  return new Uint8Array(Int8Array.from(vector, (x) => Math.round((x / max) * 127)).buffer);
}

/** A stored vector's components (a BLOB comes back as an ArrayBuffer from the DO, a Uint8Array from Bun). */
export const dequantize = (q: ArrayBuffer | Uint8Array): Int8Array => new Int8Array(new Uint8Array(q).buffer);
