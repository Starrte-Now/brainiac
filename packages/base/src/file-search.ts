import { foldText, placesIn } from "@kipi/core";

import type { Context, Forbidden } from "./mutate.ts";
import { FILE_CLASS } from "./search.ts";
import type { Sql } from "./sql.ts";

/** One page that says what was looked for, and the line it says it on. */
export interface FileHit {
  readonly sha256: string;
  readonly page: number;
  readonly before: string;
  readonly said: string;
  readonly after: string;
}

const FILE_HITS = 20;
const LOOKED_AT = 200;
const ASKED_MAX = 200;
const BESIDE = 90;

/**
 * The pages of the person's files that say something, the newest file first. It finds the start of a word as it's
 * typed, and only what the reader then lights on the page (`foldText`), so a hit is never a guess.
 */
export function findInFiles(sql: Sql, text: string, ctx: Context): ReadonlyArray<FileHit> | Forbidden {
  if (ctx.connection !== undefined)
    return { status: "forbidden", reason: "Agents search with their own tools." };
  const asked = text.replaceAll("\0", " ").trim().slice(0, ASKED_MAX);
  const words = foldText(asked).text.split(" ").filter(Boolean);
  if (words.length === 0) return [];
  // SQLite lowers only English letters, so a page that writes a word with an accent is found by its whole words.
  const match = words.map((word) => `"${word.replaceAll('"', '""')}"`).join(" ");
  const pages = sql.all<{ sha256: string; page: number; text: string }>(
    `SELECT chunks.fileSha AS sha256, chunks.page AS page, chunks.text AS text
     FROM files JOIN chunks ON chunks.noteId = 'file:' || files.sha256
     WHERE ${FILE_CLASS} = chunks.family AND (
       NOT EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(chunks.text), value) = 0)
       OR chunks.id IN (SELECT rowid FROM chunks_fts_normal WHERE chunks_fts_normal MATCH ?)
       OR chunks.id IN (SELECT rowid FROM chunks_fts_sensitive WHERE chunks_fts_sensitive MATCH ?))
     ORDER BY files.rowid DESC, chunks.page LIMIT ?`,
    JSON.stringify(words),
    match,
    match,
    LOOKED_AT,
  );
  const hits: Array<FileHit> = [];
  for (const { text: said, ...at } of pages) {
    const folded = foldText(said);
    const [place] = placesIn(folded, asked);
    if (place === undefined) continue;
    const [from = 0, to = 0] = [folded.from[place], folded.from[place + foldText(asked).text.length]];
    hits.push({ ...at, ...lineOf(said, from, to) });
    if (hits.length === FILE_HITS) break;
  }
  return hits;
}

/** A table's bars and the spaces that line up its columns read as one gap. */
const plain = (line: string) => line.replaceAll(/\s*\|\s*|\s{2,}/g, "  ");

function lineOf(text: string, from: number, to: number) {
  const start = Math.max(text.lastIndexOf("\n", from - 1) + 1, from - BESIDE);
  const end = text.indexOf("\n", to);
  return {
    before: plain(text.slice(start, from)).trimStart(),
    said: plain(text.slice(from, to)),
    after: plain(text.slice(to, Math.min(end === -1 ? text.length : end, to + BESIDE))).trimEnd(),
  };
}
