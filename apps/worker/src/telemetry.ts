// Search telemetry (docs/internals/09_search-telemetry.md): one Analytics Engine point per search and per call that follows
// one, so `vp run search-stats` can say how agents search, what reading the answers costs them, and where search
// misses. Points hold counts and labels only: never a question, a note, a title or an id from the record. The record
// id is the index, as the usage dataset's is, so Analytics Engine samples per record and one busy record can't drown
// the rest.
import { whyKey } from "@kipi/base";
import type { Connection, Observed } from "@kipi/base";

/** Analytics Engine's write side, which is all telemetry needs; scripts read this file without the Workers types. */
export interface Dataset {
  writeDataPoint(point: {
    readonly indexes: Array<string>;
    readonly blobs: Array<string>;
    readonly doubles: Array<number>;
  }): void;
}

/** How the question's embedding went: `skipped` when the record has no vectors yet, so search is keyword-only. */
export type Embed = "ok" | "skipped" | "failed";

/**
 * Each point kind's columns, in order: `blob1` is the kind, then these. `scripts/search-stats.ts` reads columns by
 * these names, so a column is only ever added at the end, never moved or removed. Analytics Engine takes at most 20
 * blobs and 20 doubles a point and throws past that, which `writeEvents` would only log: a kind that needs more
 * gets a kind of its own (`cost`), and search-stats.test.ts holds every layout to the limit.
 */
export const LAYOUT = {
  search: {
    blobs: ["tool", "mode", "embed", "script", "client", "vectors"],
    doubles: [
      "words",
      "scored",
      "pairs",
      "keyword",
      "embedded",
      "near",
      "far",
      "hits",
      "hitsWords",
      "hitsSome",
      "hitsMeaning",
      "hitsBoth",
      "neighbors",
      "chars",
      "tokens",
      "embedMs",
      "absent",
      "reads",
      "compared",
    ],
  },
  // What a search's answer cost, by part (tools.ts `Spent`), beside its search point.
  cost: {
    blobs: ["tool", "client"],
    doubles: ["chars", "hits", "meaning", "kinds", "me", "linked", "fixed", "zMeaningMin"],
  },
  // `layout` is "2" on points that count misses by fate; points written before it have "" there, and `explained` 0.
  followUp: {
    blobs: ["tool", "after", "next", "client", "layout"],
    doubles: [
      "found",
      "missed",
      "ms",
      "explained",
      "missedFar",
      "missedLimit",
      "missedBudget",
      "missedUnranked",
      "missedNovector",
      "missedKinds",
      "missedGone",
    ],
  },
} as const;

type Layout = (typeof LAYOUT)[keyof typeof LAYOUT];
type Point<L extends Layout> = {
  readonly blobs: Readonly<Record<L["blobs"][number], string>>;
  readonly doubles: Readonly<Record<L["doubles"][number], number>>;
};

/** A point's columns, in its layout's order. */
const columns = <L extends Layout>(layout: L, point: Point<L>) => ({
  blobs: layout.blobs.map((name: L["blobs"][number]) => point.blobs[name]),
  doubles: layout.doubles.map((name: L["doubles"][number]) => point.doubles[name]),
});

/**
 * Tokens an agent reads for an answer of `chars` JSON characters, at about four characters a token. An estimate for
 * comparing searches with each other, not a bill.
 */
const tokensOf = (chars: number) => Math.ceil(chars / 4);

const SCRIPTS = [
  ["latin", /\p{Script=Latin}/u],
  ["bengali", /\p{Script=Bengali}/u],
  ["devanagari", /\p{Script=Devanagari}/u],
  ["arabic", /\p{Script=Arabic}/u],
  ["han", /\p{Script=Han}/u],
  ["cyrillic", /\p{Script=Cyrillic}/u],
] as const;

/**
 * The writing system of most of a question's letters, or `mixed` when none has three quarters of them. Search folds
 * and stems scripts differently (retrieval.md, "Languages"), so a script that ranks badly shows up here.
 */
function scriptOf(text: string): string {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch));
  if (letters.length === 0) return "none";
  const [best] = SCRIPTS.map(([name, pattern]) => ({
    name,
    n: letters.filter((ch) => pattern.test(ch)).length,
  })).toSorted((a, b) => b.n - a.n);
  if (!best || best.n === 0) return "other";
  return best.n / letters.length >= 0.75 ? best.name : "mixed";
}

/**
 * Which app a connection is: the host of an MCP client's metadata URL (`claude.ai`), `local` for a client on a
 * loopback or bare address, or the connection's kind (`cli`). It names a client app, never the person.
 */
export function clientOf(connection: Pick<Connection, "kind" | "oauthClientId">): string {
  if (connection.kind !== "oauth" || !connection.oauthClientId) return connection.kind;
  if (!URL.canParse(connection.oauthClientId)) return "oauth";
  const host = new URL(connection.oauthClientId).hostname;
  return host === "localhost" || /^[\d.:[\]]+$/.test(host) ? "local" : host;
}

/** What the record knows about one call, beside what `search()` reported. */
export interface CallFacts {
  readonly embed: Embed;
  readonly embedMs: number;
  readonly question: string;
  readonly client: string;
}

type SearchEvent = Extract<Observed, { readonly kind: "search" }>;

/** A search point: what `search()` did (`Trace`), what it showed by label, and the answer's size. */
function searchPoint({ tool, results, spent }: SearchEvent, call: CallFacts): Point<typeof LAYOUT.search> {
  const count = (matched: string) => results.hits.filter((hit) => hit.matched === matched).length;
  const { vectors, ...trace } = results.trace;
  return {
    blobs: {
      tool,
      mode: results.mode,
      embed: call.embed,
      script: scriptOf(call.question),
      client: call.client,
      vectors,
    },
    doubles: {
      ...trace,
      hits: results.hits.length,
      hitsWords: count("words"),
      hitsSome: count("some"),
      hitsMeaning: count("meaning"),
      hitsBoth: count("both"),
      neighbors: results.neighbors.length,
      chars: spent.total,
      tokens: tokensOf(spent.total),
      embedMs: call.embedMs,
    },
  };
}

/**
 * A cost point: where the answer's characters went (`Parts`; `meaning` is the part of `hits` spent on hits holding
 * none of the question's words). `zMeaningMin` is how near the least near of those stood (`NEAR_Z` is the
 * floor; 0 with none, or with too few notes to judge by): padding sits just above the floor.
 */
function costPoint({ tool, results, spent }: SearchEvent, call: CallFacts): Point<typeof LAYOUT.cost> {
  const zs = results.hits
    .filter((hit) => hit.matched === "meaning")
    .flatMap((hit) => results.meaning.get(whyKey(hit))?.z ?? []);
  return {
    blobs: { tool, client: call.client },
    doubles: { chars: spent.total, ...spent.parts, zMeaningMin: zs.length > 0 ? Math.min(...zs) : 0 },
  };
}

type FollowUpEvent = Extract<Observed, { readonly kind: "followUp" }>;

/** A follow-up point: how many notes it opened that the search had shown, and why each it hadn't was left out. */
function followUpPoint(event: FollowUpEvent, call: CallFacts): Point<typeof LAYOUT.followUp> {
  const why = event.missedWhy ?? [];
  const missed = (fate: string) => why.filter((each) => each.fate === fate).length;
  return {
    blobs: {
      tool: event.tool,
      after: event.after,
      next: event.next ? "next" : "later",
      client: call.client,
      layout: "2",
    },
    doubles: {
      found: event.found,
      missed: event.missed,
      ms: event.ms,
      explained: event.missedWhy ? 1 : 0,
      missedFar: missed("far"),
      missedLimit: missed("limit"),
      missedBudget: missed("budget"),
      missedUnranked: missed("unranked"),
      missedNovector: missed("novector"),
      missedKinds: missed("kinds"),
      missedGone: missed("gone"),
    },
  };
}

/** Writes one call's events. Never throws: telemetry must not fail a call. */
export function writeEvents(
  dataset: Dataset | undefined,
  record: string,
  events: ReadonlyArray<Observed>,
  call: CallFacts,
): void {
  if (!dataset) return;
  for (const event of events) {
    try {
      const points =
        event.kind === "search"
          ? [
              { kind: "search", ...columns(LAYOUT.search, searchPoint(event, call)) },
              { kind: "cost", ...columns(LAYOUT.cost, costPoint(event, call)) },
            ]
          : [{ kind: "followUp", ...columns(LAYOUT.followUp, followUpPoint(event, call)) }];
      for (const { kind, blobs, doubles } of points)
        dataset.writeDataPoint({ indexes: [record], blobs: [kind, ...blobs], doubles });
    } catch (error) {
      console.error("search telemetry point failed", error);
    }
  }
}
