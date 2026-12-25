import { createHash } from "node:crypto";

import { fieldsText, isFields, sectionsOf, splitNote } from "@kipi/core";

import { meetsRelations } from "./applications.ts";
import { relationResolver } from "./approvals.ts";
import { STRIPPED_DIACRITICS } from "./filter.ts";
import { markdownLinksIn } from "./markdown-links.ts";
import { fieldsOf, getNote, listNotes, namedFiles } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";
import { stem } from "./stem.ts";

export type Family = "normal" | "sensitive";

const FTS = { normal: "chunks_fts_normal", sensitive: "chunks_fts_sensitive" } as const satisfies Record<
  Family,
  string
>;

export const CHUNKS = "chunks-3";

export const EMBED_MODEL = "@cf/google/embeddinggemma-2";

/**
 * The most UTF-8 bytes of a text `EMBED_MODEL` is given. It refuses more than 8,192 tokens and counts at most a token
 * a byte (a rare character is four), so this fits whatever the script, with room for its prefix.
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
  readonly heading?: string;
  readonly fileSha?: string;
  readonly page?: number;
  readonly vector?: Uint8Array;
}

export type FileOwner = `file:${string}`;

export const fileOwner = (sha256: string): FileOwner => `file:${sha256}`;

export const isFileOwner = (owner: string): owner is FileOwner => owner.startsWith("file:");

const CHUNKS_CACHE_KEY = "chunks";

export function invalidateVectorCache(sql: Sql): void {
  sql.all(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    CHUNKS_CACHE_KEY,
    crypto.randomUUID(),
  );
}

export function putChunks(
  sql: Sql,
  owner: string,
  rev: number,
  chunks: ReadonlyArray<ChunkInput>,
  model: string = EMBED_MODEL,
): void {
  invalidateVectorCache(sql);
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

/** A file's text in the record, with a digest of it: a file can be read again and say something else. */
export function putFileChunks(
  sql: Sql,
  sha256: string,
  rev: number,
  chunks: ReadonlyArray<ChunkInput>,
): void {
  putChunks(sql, fileOwner(sha256), rev, chunks);
  const said = JSON.stringify(chunks.map(({ page, text }) => [page, text]));
  const reading = chunks.length === 0 ? null : createHash("sha256").update(said).digest("base64url");
  sql.all("UPDATE files SET reading = ? WHERE sha256 = ? AND reading IS NOT ?", reading, sha256, reading);
}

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
  invalidateVectorCache(sql);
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

type Found = { readonly noteId: string } | { readonly fileSha: string; readonly page: number };

export type Hit = Found & {
  readonly score: number;
  readonly snippet: string;
  readonly matched: "words" | "some" | "meaning" | "both";
  readonly section?: string;
};

export interface Neighbor {
  readonly noteId: string;
  readonly via: { readonly noteId: string; readonly field: string; readonly direction: "out" | "in" };
}

/**
 * What one search did, as counts rather than times: workerd's clock stands still during CPU work, so a count is what
 * says which stage a slow, long or empty search spent itself in, in the cloud and on a laptop alike.
 */
export interface Trace {
  readonly words: number;
  readonly scored: number;
  readonly absent: number;
  readonly pairs: number;
  readonly keyword: number;
  readonly embedded: number;
  readonly compared: number;
  readonly vectors: "held" | "loaded" | "streamed" | "none";
  readonly near: number;
  readonly far: number;
  readonly reads: number;
}

export interface Standing {
  readonly rank: number;
  readonly share?: number;
  readonly every?: boolean;
  readonly holds?: ReadonlyArray<number>;
  readonly z?: number;
}

export type Why = Found & {
  readonly rank: number;
  readonly words?: Standing;
  readonly meaning?: Standing;
  readonly fate: "shown" | "far" | "limit" | "gone";
};

export interface Results {
  readonly mode: "hybrid" | "keyword";
  readonly hits: ReadonlyArray<Hit>;
  readonly totalHits: number;
  readonly neighbors: ReadonlyArray<Neighbor>;
  readonly trace: Trace;
  readonly whys: ReadonlyArray<Why>;
  readonly meaning: ReadonlyMap<string, Standing>;
}

export interface Query {
  readonly type?: string;
  readonly vector?: ReadonlyArray<number>;
  readonly model?: string;
  readonly whole?: boolean;
  readonly limit?: number;
  readonly now?: number;
}

interface Candidate {
  readonly chunkId: number;
  readonly owner: string;
  readonly fileSha: string | null;
  readonly page: number | null;
  readonly class: Family;
  readonly type: string | null;
  readonly stale: number;
}

const RRF_K = 60;
const POOL = 100;
const MIN_SIMILARITY_Z_SCORE = 1;
const SPREAD_NOTES = 8;

function selectedOwners(sql: Sql, reader: Principal) {
  if (!reader.selection) return undefined;
  const ids = sql
    .all<Pick<NoteRow, "id" | "class" | "type" | "path">>(
      "SELECT id,class,type,path FROM notes WHERE deletedAt IS NULL",
    )
    .filter((n) => project(n, reader))
    .map((n) => n.id);
  if (!reader.types) for (const sha of namedFiles(sql, reader)) ids.push(fileOwner(sha));
  return new Set(ids);
}

const visible = (id: string) => `
  JOIN chunks ON chunks.id = ${id}
  LEFT JOIN notes ON notes.id = chunks.noteId AND notes.deletedAt IS NULL
  LEFT JOIN files ON files.sha256 = chunks.fileSha AND chunks.noteId = 'file:' || chunks.fileSha
  WHERE chunks.family = ? AND coalesce(notes.class, ${FILE_CLASS}) = chunks.family
    AND (? IS NULL OR notes.type IN (SELECT value FROM json_each(?)))`;

export const FILE_CLASS = `CASE WHEN files.deletedBy IS NOT NULL THEN NULL
  WHEN files.class = 'unclassified' AND files.textRead = 2 THEN 'sensitive' ELSE files.class END`;

const CANDIDATE = `chunks.id AS chunkId, chunks.noteId AS owner, chunks.fileSha AS fileSha, chunks.page AS page,
  coalesce(notes.class, ${FILE_CLASS}) AS class, notes.type AS type, coalesce(chunks.rev < notes.rev, 0) AS stale`;

export function search(sql: Sql, principal: Principal, text: string, query: Query = {}): Results {
  const { vector, model = EMBED_MODEL } = query;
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
      candidate: seen && seen.best <= rank ? seen.candidate : candidate,
      score: (seen?.score ?? 0) + weight / (RRF_K + rank),
      best: Math.min(seen?.best ?? rank, rank),
    });
  };
  keyword.pool.forEach(({ candidate, share }, i) => vote(candidate, i + 1, share * share));
  const near = new Map<string, boolean>();
  for (const { candidate, near: close } of nearest) {
    near.set(keyOf(candidate), close);
    if (near.size <= POOL) vote(candidate, near.size, 1);
  }
  const shown = ([key, { candidate }]: [string, Fused]) =>
    near.get(key) !== false || keyword.held(candidate) === "every";
  const ordered = [...fused.entries()].toSorted(
    ([ka, a], [kb, b]) => b.score - a.score || a.best - b.best || (ka < kb ? -1 : 1),
  );
  const kept = ordered.filter(shown);
  const sent = new Set<string>();
  const gone = new Set<string>();
  const stems = new Map<string, string>();
  const hits = kept.slice(0, limit).flatMap(([key, { candidate, score }]): Array<Hit> => {
    const holds = keyword.held(candidate);
    const cut = snippetOf(sql, principal, candidate, holds ? keyword.words : [], stems);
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
  let meaning: Map<string, Standing> | undefined;
  const meaningOf = () =>
    (meaning ??= new Map(
      nearest.map((one, i): [string, Standing] => [
        keyOf(one.candidate),
        { rank: i + 1, ...(one.z !== undefined && { z: round2(one.z) }) },
      ]),
    ));
  let linked: Array<Neighbor> | undefined;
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
    // Worked out when asked for: finding them reads every note's fields, and `draft` searches four times without them.
    get neighbors() {
      return (linked ??= neighbors(sql, principal, noteHits, limit, query.now));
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

export type Ranking = Pick<Results, "mode" | "whys" | "meaning">;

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

export const whyKey = (found: Found): string =>
  "noteId" in found ? found.noteId : `${found.fileSha}#p${found.page}`;

interface Fused {
  readonly candidate: Candidate;
  readonly score: number;
  readonly best: number;
}

const ENGLISH_STOP_WORDS = new Set(
  `a about all also am an and any are as at be been being but by can could d did do does done for from had has
   have having he her here hers him his how i if in into is it its ll m me mine my no not of on or our ours re s
   shall she should so some than that the their theirs them then there these they this those to too ve was we
   were what when where which who whom whose why will with would you your yours`.split(/\s+/),
);

const CAPITALS = /^\P{L}*\p{Lu}{2,}\P{L}*$/u;
const CAPITAL = /^\P{L}*(?!I\P{L}*$)\p{Lu}\P{L}*$/u;

function readApart(phrases: ReadonlyArray<string>): Array<string> {
  const alike = new Map<string, string>();
  for (const phrase of phrases) {
    const key = tokens(phrase).join(" ");
    if (key && !alike.has(key)) alike.set(key, phrase);
  }
  return [...alike.values()];
}

function slotsOf(sql: Sql, principal: Principal, text: string): Array<Array<string>> {
  // FTS5 reads a NUL as the end of the query.
  const words = fold(text).replaceAll("\0", " ").split(/\s+/).filter(Boolean);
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
        filler:
          means.length === 0 && !meant(word, at) && plain(word).every((each) => ENGLISH_STOP_WORDS.has(each)),
      };
    })
    .filter((slot) => slot.phrases.length > 0);
  const telling = slots.some((slot) => !slot.filler) ? slots.filter((slot) => !slot.filler) : slots;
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

export const questionSlots = (
  sql: Sql,
  principal: Principal,
  text: string,
): ReadonlyArray<ReadonlyArray<string>> => slotsOf(sql, principal, text);

const label = (holds: { readonly every: boolean } | undefined) => holds && (holds.every ? "every" : "some");

interface Ranked {
  readonly candidate: Candidate;
  readonly share: number;
  readonly every: boolean;
  readonly holds: ReadonlyArray<number>;
  readonly score: number;
}

const MAX_SLOTS = 16;

const MAX_SCOPED_PHRASE_LOOKUPS = 3;

const MAX_SPELLINGS = 4;

const MAX_PHRASE_CHUNK_PAIRS = 24_000;

const BM25_TRUNCATION_SCALE = "1e9";
const PACKED_WEIGHT_SCALE = "1e9";
const truncateBm25Sql = (table: string) =>
  `CAST(bm25(${table}) * terms.scale * ${BM25_TRUNCATION_SCALE} AS INTEGER) / ${BM25_TRUNCATION_SCALE}`;
const PACKED_BEST_RANK_SQL = `scored.held * ${PACKED_WEIGHT_SCALE} + scored.score`;

/**
 * Each family has its own FTS5 table, and FTS5's `bm25` weighs a word by how rare it is in that table alone: in a
 * family of a few notes every word counts for almost nothing, and two tables' scores aren't one scale.
 */
function keywordRanking(
  sql: Sql,
  principal: Principal,
  families: ReadonlyArray<Family>,
  types: string | null,
  asked: ReadonlyArray<ReadonlyArray<string>>,
) {
  const owners = selectedOwners(sql, principal);
  const selected = JSON.stringify([...(owners ?? [])]);
  const scoped = types !== null || !!owners;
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
              : `SELECT coalesce(sum(held.n), 0) AS n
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
  const weigh = (match: string) => {
    const own = families.map((family) => count(family, match, false));
    const seen =
      scoped && !owners
        ? families.reduce((sum, family) => sum + count(family, match, true), 0)
        : own.reduce((sum, n) => sum + n, 0);
    return { match, own, seen, idf: Math.log(1 + (size - seen + 0.5) / (seen + 0.5)) };
  };
  let left = scoped && !owners ? MAX_SCOPED_PHRASE_LOOKUPS : Number.POSITIVE_INFINITY;
  const read = asked.slice(0, MAX_SLOTS).flatMap((slot) => {
    const spellings = slot.slice(0, left);
    left -= spellings.length;
    return spellings.length > 0 ? [spellings] : [];
  });
  const weighed = read.map((slot) => {
    const phrases = slot.map((phrase) => weigh(quote(phrase)));
    const [only] = phrases;
    const whole = phrases.length === 1 && only ? only : weigh(slot.map(quote).join(" OR "));
    return { slot, phrases, weight: whole.idf, seen: whole.seen };
  });
  const slots: typeof weighed = [];
  let cost = 0;
  let complete = asked.every((slot, at) => slot.length === read[at]?.length);
  for (const slot of weighed.toSorted((a, b) => a.seen - b.seen)) {
    if (slot.seen === 0) continue;
    const costOf = (phrases: typeof slot.phrases) => phrases.reduce((sum, phrase) => sum + phrase.seen, 0);
    const phrases =
      cost + costOf(slot.phrases) > MAX_PHRASE_CHUNK_PAIRS ? slot.phrases.slice(0, 1) : slot.phrases;
    const fits = slots.length === 0 || cost + costOf(phrases) <= MAX_PHRASE_CHUNK_PAIRS;
    complete &&= fits && phrases === slot.phrases;
    if (!fits) continue;
    slots.push({ ...slot, phrases });
    cost += costOf(phrases);
  }
  const whole = weighed.reduce((sum, slot) => sum + slot.weight, 0);
  const placeOf = new Map(weighed.map((slot, at) => [slot.slot, at]));
  const holding = (scored: ReadonlyArray<(typeof weighed)[number]>, holds = scored.length) => ({
    share: scored.reduce((sum, slot) => sum + slot.weight, 0) / whole,
    every: holds === asked.length,
    holds: scored.map((slot) => placeOf.get(slot.slot) ?? -1),
  });
  const bySlot = slots.some((slot) => slot.phrases.length > 1)
    ? "(SELECT id, slot, max(weight) AS weight, max(part) AS part FROM hits GROUP BY id, slot)"
    : "hits";
  const all = tables.flatMap(({ family, size: tableSize }, f) => {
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
             ${owners ? "terms.weight" : truncateBm25Sql(FTS[family])} AS part
           FROM terms JOIN ${FTS[family]} ON ${FTS[family]} MATCH terms.phrase
           ${
             owners
               ? `JOIN chunks AS chosen ON chosen.id=${FTS[family]}.rowid LEFT JOIN notes AS live ON live.id=chosen.noteId
             WHERE chosen.noteId IN (SELECT value FROM json_each(?)) AND (live.rev IS NULL OR live.rev=chosen.rev)`
               : ""
           }),
         scored AS (${
           terms.length === 1
             ? "SELECT id, 1 << slot AS slots, weight AS held, part AS score FROM hits"
             : `SELECT id, sum(1 << slot) AS slots, sum(weight) AS held, sum(part) AS score FROM ${bySlot} GROUP BY id`
         }),
         best AS MATERIALIZED (
           SELECT chunks.id AS chunkId, chunks.noteId AS owner, chunks.fileSha AS fileSha, chunks.page AS page,
             chunks.rev AS rev, scored.slots AS slots, scored.score AS score, max(${PACKED_BEST_RANK_SQL}) AS best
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
  const stems = new Map<string, string>();
  const judged = new Map<string, (Ranked & { readonly held: number }) | undefined>();
  const judge = (candidate: Candidate, score: number) => {
    const key = keyOf(candidate);
    if (!judged.has(key)) {
      const [best] = heldNow(sql, candidate, asked, stems)
        .map((held) => ({
          held: held.length,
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
  const pool: Array<Ranked> = [];
  for (const note of all.toSorted(byRank)) {
    const worst = pool[POOL - 1];
    if (worst && byRank(worst, note) <= 0) break;
    const kept = note.candidate.stale ? judge(note.candidate, note.score) : note;
    if (kept && kept.share > 0)
      pool.splice(pool.findLastIndex((above) => byRank(above, kept) <= 0) + 1, 0, kept);
  }
  const byKey = new Map(all.map((note) => [keyOf(note.candidate), note]));
  const { share: scored } = holding(slots);
  const exact = slots.every((slot) => slot.phrases.length === asked[read.indexOf(slot.slot)]?.length);
  return {
    pool: pool.slice(0, POOL),
    held: (candidate: Candidate): "every" | "some" | undefined => {
      if (candidate.stale) return label(judge(candidate, 0));
      const indexed = byKey.get(keyOf(candidate));
      if (complete) return label(indexed);
      if (exact && indexed && indexed.share < scored) return "some";
      return label(judge(candidate, 0)) ?? label(indexed && { every: false });
    },
    words: slots.flatMap((slot) => slot.slot),
    scored: slots.length,
    absent: weighed.filter((slot) => slot.seen === 0).length,
    pairs: cost,
    reads: () => judged.size,
  };
}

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

function nearestChunks(
  sql: Sql,
  principal: Principal,
  families: ReadonlyArray<Family>,
  types: string | null,
  vector: ReadonlyArray<number>,
  model: string,
): Nearest & { readonly vectors: Trace["vectors"] } {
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

/**
 * Whether meaning can rank every note this caller may search. A document's pages don't count: a laptop takes seconds to
 * embed each, and until then they are found by their words, without costing the notes their meaning.
 */
export function completeVectors(sql: Sql, principal: Principal, model: string): boolean {
  const types = principal.types ? JSON.stringify(principal.types) : null;
  const families: ReadonlyArray<Family> = principal.sensitive ? ["normal", "sensitive"] : ["normal"];
  const owners = selectedOwners(sql, principal);
  if (owners) {
    const rows = families.flatMap((family) =>
      sql.all<{ present: number }>(
        `SELECT EXISTS (SELECT 1 FROM vectors WHERE vectors.chunkId=chunks.id AND vectors.model=?) AS present FROM chunks AS embedded ${visible("embedded.id")} AND chunks.noteId IN (SELECT value FROM json_each(?)) AND chunks.fileSha IS NULL AND (notes.rev IS NULL OR notes.rev=chunks.rev)`,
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

const unembedded = (sql: Sql, family: Family, types: string | null, model: string) =>
  sql.all(
    `SELECT 1 FROM chunks AS embedded ${visible("embedded.id")} AND chunks.fileSha IS NULL
       AND NOT EXISTS (SELECT 1 FROM vectors WHERE vectors.chunkId = chunks.id AND vectors.model = ?) LIMIT 1`,
    family,
    types,
    types,
    model,
  ).length > 0;

interface Cosine {
  readonly candidate: Candidate;
  readonly similarity: number;
}

interface Near extends Cosine {
  readonly near: boolean;
  readonly z?: number;
}

interface Nearest {
  readonly near: Array<Near>;
  readonly compared: number;
}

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
    return { ...one, near: z >= MIN_SIMILARITY_Z_SCORE, z };
  });
}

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

interface Slot {
  readonly chunkId: number;
  readonly family: Family;
  readonly fileSha: string | null;
  readonly page: number | null;
  readonly rev: number;
  readonly at: number;
  readonly size: number;
  norm: number;
}

interface Held {
  readonly version: string;
  readonly model: string;
  readonly numbers?: Int8Array;
  readonly byOwner: ReadonlyMap<string, ReadonlyArray<Slot>>;
}

/**
 * The most vector bytes held per record: about 65k chunks of 768 numbers, a third of a Durable Object's 128 MB. A
 * larger record reads its vectors for each question, as every record once did.
 */
const HELD_BYTES = 48 * 1024 * 1024;

const HELD = new WeakMap<Sql, Held>();

function heldVectors(sql: Sql, model: string): Held | undefined {
  const version =
    sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", CHUNKS_CACHE_KEY)[0]?.value ?? "";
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

function dot(numbers: Int8Array, at: number, question: ArrayLike<number>): number {
  const size = question.length;
  let sum = 0;
  let i = 0;
  for (; i + 3 < size; i += 4) {
    sum += (numbers[at + i] ?? 0) * (question[i] ?? 0);
    sum += (numbers[at + i + 1] ?? 0) * (question[i + 1] ?? 0);
    sum += (numbers[at + i + 2] ?? 0) * (question[i + 2] ?? 0);
    sum += (numbers[at + i + 3] ?? 0) * (question[i + 3] ?? 0);
  }
  for (; i < size; i++) sum += (numbers[at + i] ?? 0) * (question[i] ?? 0);
  return sum;
}

function normOf(numbers: Int8Array, slot: Slot, size: number): number {
  if (slot.norm < 0) {
    let squares = 0;
    for (let n = slot.at; n < slot.at + size; n++) squares += (numbers[n] ?? 0) * (numbers[n] ?? 0);
    slot.norm = Math.sqrt(squares);
  }
  return slot.norm;
}

function scoreHeldOwner(
  numbers: Int8Array,
  question: Float64Array,
  slots: ReadonlyArray<Slot>,
  owner: string,
  family: Family,
): {
  readonly bests: ReadonlyArray<{ readonly slot: Slot; readonly similarity: number }>;
  readonly compared: number;
} {
  const size = question.length;
  let compared = 0;
  let lead: Slot | undefined;
  let leadBy = 0;
  const files = isFileOwner(owner);
  const pages = files ? new Map<number, { slot: Slot; similarity: number }>() : undefined;
  for (const slot of slots) {
    if (slot.family !== family || slot.size !== size) continue;
    if (files && (slot.fileSha === null || owner !== fileOwner(slot.fileSha))) continue;
    const norm = normOf(numbers, slot, size);
    if (norm === 0) continue;
    compared++;
    const similarity = dot(numbers, slot.at, question) / norm;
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
  return { bests, compared };
}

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
  const ranked: Array<Cosine> = [];
  let compared = 0;
  for (const family of families) {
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
      const scored = scoreHeldOwner(numbers, question, slots, owner, family);
      compared += scored.compared;
      for (const { slot, similarity } of scored.bests)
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

function cosine(question: ReadonlyArray<number>, stored: Int8Array): number | undefined {
  if (stored.length !== question.length) return undefined;
  let norm = 0;
  for (let i = 0; i < stored.length; i++) {
    const x = stored[i] ?? 0;
    norm += x * x;
  }
  return norm === 0 ? undefined : dot(stored, 0, question) / Math.sqrt(norm);
}

type Place = Pick<Candidate, "owner" | "fileSha" | "page">;

const isFilePage = <P extends Place>(candidate: P): candidate is P & { readonly fileSha: string } =>
  candidate.fileSha !== null && candidate.owner === fileOwner(candidate.fileSha);

const found = (candidate: Place): Found =>
  isFilePage(candidate)
    ? { fileSha: candidate.fileSha, page: candidate.page ?? 1 }
    : { noteId: candidate.owner };

const keyOf = (candidate: Candidate) =>
  isFilePage(candidate) ? `${candidate.fileSha}#p${candidate.page ?? 1}` : candidate.owner;

function snippetOf(
  sql: Sql,
  principal: Principal,
  candidate: Candidate,
  words: ReadonlyArray<string>,
  stems: Map<string, string>,
): { readonly snippet: string; readonly section?: string } | undefined {
  const [chunk] = sql.all<{ header: string; text: string }>(
    "SELECT header, text FROM chunks WHERE id = ?",
    candidate.chunkId,
  );
  if (!chunk) return undefined;
  if (isFilePage(candidate)) return { snippet: excerpt(chunk.text, words, stems) };
  const note = project(getNote(sql, candidate.owner), principal);
  if (!note || note.deletedAt !== null) return undefined;
  const sections = chunkNote(note);
  const same = sections.find((s) => s.header === chunk.header);
  const holds = (s: ChunkInput | undefined) =>
    s !== undefined && locate(`${s.header} ${s.text}`, words, stems) >= 0;
  const section = (words.length > 0 ? [same, ...sections].find(holds) : undefined) ?? same ?? sections[0];
  return {
    snippet: excerpt(section?.text ?? "", words, stems),
    ...(section?.heading !== undefined && { section: section.heading }),
  };
}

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
    const columns = [tokens(s.header, stems), tokens(s.text, stems)];
    const holds = phrases.flatMap((slot, at) =>
      slot.some((phrase) => columns.some((have) => phraseAt(have, phrase) >= 0)) ? [at] : [],
    );
    held.push(holds);
    if (holds.length === slots.length) break;
  }
  return held;
}

const quote = (phrase: string) => `"${phrase.replaceAll('"', '""').replaceAll("\0", " ")}"`;

function glossary(sql: Sql, principal: Principal): Array<Array<string>> {
  return listNotes(sql, { type: "Settings" })
    .filter((note) => note.kind === "glossary" && project(note, principal))
    .flatMap((note) => {
      const terms = fieldsOf(note)["terms"];
      if (!isFields(terms)) return [];
      return Object.entries(terms).map(([term, means]) => [
        term,
        ...[means].flat().filter((m): m is string => typeof m === "string"),
      ]);
    });
}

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

function spans(words: ReadonlyArray<string>, i: number, phrase: ReadonlyArray<string>): number {
  const have: Array<string> = [];
  for (let n = 1; i + n <= words.length; n++) {
    have.push(...tokens(words[i + n - 1] ?? ""));
    if (have.length >= phrase.length)
      return have.length === phrase.length && have.every((token, k) => token === phrase[k]) ? n : 0;
  }
  return 0;
}

export type Holds = (text: string) => (phrase: string) => boolean;

/**
 * Whether a text holds a phrase as search matches one: folded, stemmed, in order. One matcher serves one question, so
 * a word its texts share is cut once.
 */
export function phraseMatcher(): Holds {
  const stems = new Map<string, string>();
  const wanted = new Map<string, ReadonlyArray<string>>();
  return (text) => {
    const have = tokens(text, stems);
    return (phrase) => {
      const cut = wanted.get(phrase) ?? tokens(phrase, stems);
      wanted.set(phrase, cut);
      return cut.length > 0 && phraseAt(have, cut) >= 0;
    };
  };
}

/**
 * The notes and file pages the caller may see that hold any of `spellings`, at most `limit`. Each is cut off by a
 * fixed count of what the caller sees, so nothing here depends on what it can't.
 */
export function holdersOf(
  sql: Sql,
  principal: Principal,
): (spellings: ReadonlyArray<string>, limit: number) => Array<Found> {
  const owners = selectedOwners(sql, principal);
  const types = principal.types ? JSON.stringify(principal.types) : null;
  const families: ReadonlyArray<Family> = principal.sensitive ? ["normal", "sensitive"] : ["normal"];
  return (spellings, limit) =>
    families
      .flatMap((family) =>
        sql.all<Omit<Candidate, "chunkId" | "stale">>(
          // DISTINCT hands over each row as it is found, so the limit stops the read; GROUP BY would read every match.
          `SELECT DISTINCT chunks.noteId AS owner, chunks.fileSha AS fileSha, chunks.page AS page,
           coalesce(notes.class, ${FILE_CLASS}) AS class, notes.type AS type
         FROM ${FTS[family]} ${visible(`${FTS[family]}.rowid`)}
           AND ${FTS[family]} MATCH ? AND (notes.rev IS NULL OR notes.rev = chunks.rev)
           ${owners ? "AND chunks.noteId IN (SELECT value FROM json_each(?))" : ""}
         LIMIT ?`,
          family,
          types,
          types,
          spellings.map(quote).join(" OR "),
          ...(owners ? [JSON.stringify([...owners])] : []),
          limit,
        ),
      )
      .filter((candidate) => (owners ? owners.has(candidate.owner) : project(candidate, principal)))
      .slice(0, limit)
      .map(found);
}

const phraseAt = (have: ReadonlyArray<string>, phrase: ReadonlyArray<string>) =>
  have.findIndex((_, i) => phrase.every((token, k) => have[i + k] === token));

// A word as unicode61 cuts one with marks as word characters (schema.ts); the joiners `fold` drops stay inside it.
const WORD = /[\p{L}\p{N}\p{M}\p{Co}\u200C\u200D]+/gu;

function stemOf(word: string, stems: Map<string, string> | undefined): string {
  const known = stems?.get(word);
  if (known !== undefined) return known;
  const cut = stem(loose(word));
  stems?.set(word, cut);
  return cut;
}

const wordsAt = (text: string, stems?: Map<string, string>) =>
  Array.from(text.matchAll(WORD), ({ 0: word, index }) => ({ word: stemOf(word, stems), index })).filter(
    (w) => w.word,
  );

/** `wordsAt` without the places: a search reads hundreds of chunks this way, and a match object a word is most of that. */
const tokens = (text: string, stems?: Map<string, string>) =>
  (text.match(WORD) ?? []).map((word) => stemOf(word, stems)).filter(Boolean);

const plain = (text: string) => Array.from(text.matchAll(WORD), ([word]) => loose(word)).filter(Boolean);

const SNIPPET = 240;

function excerpt(text: string, words: ReadonlyArray<string>, stems: Map<string, string>): string {
  const flat = text.replaceAll(/\s+/g, " ").trim().normalize("NFC");
  const place = locate(flat, words, stems);
  const at = place < 0 ? flat.length : place;
  let start = at === flat.length ? 0 : Math.max(0, at - SNIPPET / 3);
  if (start > 0) start = flat.lastIndexOf(" ", start) + 1;
  let end = Math.min(flat.length, start + SNIPPET);
  if (end < flat.length && flat.lastIndexOf(" ", end) > at) end = flat.lastIndexOf(" ", end);
  // Never half of a character outside the Basic Multilingual Plane.
  const cut = flat.slice(start, end).replaceAll(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
  return `${start > 0 ? "…" : ""}${cut}${end < flat.length ? "…" : ""}`;
}

function locate(text: string, words: ReadonlyArray<string>, stems: Map<string, string>): number {
  const have = wordsAt(text, stems);
  const cut = have.map((w) => w.word);
  const starts = words
    .map((phrase) => tokens(phrase, stems))
    .filter((phrase) => phrase.length > 0)
    .map((phrase) => have[phraseAt(cut, phrase)]?.index)
    .filter((index) => index !== undefined);
  return starts.length > 0 ? Math.min(...starts) : -1;
}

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
 * SQLite's tables (Cherokee, Georgian capitals), which SQLite doesn't fold.
 */
const loose = (text: string) =>
  fold(text)
    .toLowerCase()
    .replaceAll(/(?![\0-\u007F])\p{Script=Latin}/gu, (letter) =>
      WHOLE.has(letter)
        ? letter
        : letter.normalize("NFD").replaceAll(STRIPPED_DIACRITICS, "").normalize("NFC"),
    )
    .replaceAll(STRIPPED_DIACRITICS, "")
    // unicode61 folds a word-final sigma to the plain one, and these letter forms to their letters; JS keeps them.
    .replaceAll(/[ςµſẛϐϑϕϖϰϱϵ]/g, (form) => FORMS[form] ?? form);

const RELATIONS = `SELECT notes.id AS id, notes.path AS path, top.key AS field, j.value AS value
  FROM notes, json_each(notes.fm) AS top, json_tree(notes.fm, top.fullkey) AS j
  WHERE notes.deletedAt IS NULL AND top.key != 'id' AND j.type = 'text'
    AND (j.value LIKE '%.md' OR length(j.value) = 26)
  ORDER BY notes.path, j.fullkey`;

function bodyLinks(sql: Sql) {
  return sql
    .all<{ id: string; path: string; raw: string }>(
      "SELECT id, path, raw FROM notes WHERE deletedAt IS NULL AND lower(raw) LIKE '%](%.md%' ORDER BY path",
    )
    .flatMap(({ id, path, raw }) =>
      markdownLinksIn(splitNote(raw).body).map((value) => ({ id, path, field: "body", value })),
    );
}

const fileName = (path: string) => path.normalize("NFC").toLowerCase().split("/").at(-1) ?? "";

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
  const names = new Set(
    sql
      .all<{ path: string }>(
        "SELECT path FROM notes WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify(hits),
      )
      .map((note) => fileName(note.path)),
  );
  const near = new Map<string, Array<Neighbor>>(hits.map((id) => [id, []]));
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

export const LONG_BODY = 2_000;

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

export function quantize(vector: ReadonlyArray<number>): Uint8Array {
  const max = Math.max(...vector.map(Math.abs)) || 1;
  return new Uint8Array(Int8Array.from(vector, (x) => Math.round((x / max) * 127)).buffer);
}

/** A stored vector's components (a BLOB comes back as an ArrayBuffer from the DO, a Uint8Array from Bun). */
export const dequantize = (q: ArrayBuffer | Uint8Array): Int8Array => new Int8Array(new Uint8Array(q).buffer);
