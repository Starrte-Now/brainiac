// Each connection's last search, kept in the record (`last_searches`) so the call after it can say why a note it
// opened wasn't in the answer (`Missed`), however long the record slept in between. Kept only while something
// observes calls (telemetry); one row a connection, replaced by its next search, deleted with the connection. Ids,
// ranks and z-scores only: no snippet, and nothing of the question but which of its slots a note held.
import { type } from "arktype";

import { whyMissed } from "./search.ts";
import type { Missed, Ranking, Standing } from "./search.ts";
import { StandingJson } from "./sharing.ts";
import type { Sql } from "./sql.ts";
import type { Spent } from "./tools.ts";

/** A search as the next call reads it back: its ranking, and what `ask` cut from its answer. */
export interface HeldSearch {
  readonly ranking: Ranking;
  readonly cut: Spent["cut"];
  /** False when the meaning's ranking had more places than `HELD_MEANING`, which weren't kept. */
  readonly complete: boolean;
}

/**
 * How many of the meaning's ranking's places are kept, best first: enough for any record a person keeps by hand,
 * while a 20k-note record's row stays tens of kilobytes. A note past them is `unranked`, without its standing.
 */
const HELD_MEANING = 1000;

/** The row's `ranking`, parsed rather than trusted: one written in an older layout reads as no search held. */
const Stored = type({
  mode: "'hybrid' | 'keyword'",
  whys: type({ noteId: "string" })
    .or({ fileSha: "string", page: "number" })
    .and({
      rank: "number",
      "words?": StandingJson,
      "meaning?": StandingJson,
      fate: "'shown' | 'far' | 'limit' | 'gone'",
    })
    .array(),
  /** The meaning's ranking's places, best first, each a key (`whyKey`) and its z-score, null with none. */
  meaning: type(["string", "number | null"]).array(),
  complete: "boolean",
  cut: type(["string", "'kinds' | 'budget'"]).array(),
});

/** Keeps `ranking` and `cut` as `actor`'s search at `at`, in place of the one before. */
export function holdSearch(sql: Sql, actor: string, at: number, ranking: Ranking, cut: Spent["cut"]): void {
  const places = [...ranking.meaning]
    .filter(([, { rank }]) => rank <= HELD_MEANING)
    .toSorted(([, a], [, b]) => a.rank - b.rank);
  // As `Stored` reads it back (held-search cases).
  const stored = {
    mode: ranking.mode,
    whys: ranking.whys,
    meaning: places.map(([key, { z }]) => [key, z ?? null]),
    complete: ranking.meaning.size <= HELD_MEANING,
    cut: [...cut],
  };
  sql.all(
    `INSERT INTO last_searches (actor, at, ranking) VALUES (?, ?, ?)
     ON CONFLICT (actor) DO UPDATE SET at = excluded.at, ranking = excluded.ranking`,
    actor,
    at,
    JSON.stringify(stored),
  );
}

/** `actor`'s search at `at` (`FollowUp.searchedAt`), if the record kept it and nothing has replaced it since. */
export function heldSearch(sql: Sql, actor: string, at: number): HeldSearch | undefined {
  const [row] = sql.all<{ ranking: string }>(
    "SELECT ranking FROM last_searches WHERE actor = ? AND at = ?",
    actor,
    at,
  );
  const stored: unknown = row ? JSON.parse(row.ranking) : undefined;
  if (!Stored.allows(stored)) return undefined;
  return {
    ranking: {
      mode: stored.mode,
      whys: stored.whys,
      meaning: new Map(
        stored.meaning.map(([key, z], i): [string, Standing] => [
          key,
          { rank: i + 1, ...(z !== null && { z }) },
        ]),
      ),
    },
    cut: new Map(stored.cut),
    complete: stored.complete,
  };
}

/** Why the held search left out `id`: what `ask` cut it for first, else where search ranked it. */
export function missedBy(held: HeldSearch, id: string): Missed {
  const cut = held.cut.get(id);
  if (cut === "kinds") return { fate: "kinds" };
  const ranked = whyMissed(held.ranking, id);
  // Past the places kept, a note the meaning's ranking saw can't be told from one it never saw.
  if (ranked.fate === "novector" && !held.complete) return { fate: "unranked" };
  if (cut !== "budget" || ranked.fate === "budget") return ranked;
  // Cut for room, wherever search ranked it: keep where that was.
  return "rank" in ranked
    ? {
        fate: "budget",
        rank: ranked.rank,
        ...(ranked.words && { words: ranked.words }),
        ...(ranked.meaning && { meaning: ranked.meaning }),
      }
    : { fate: "budget" };
}
