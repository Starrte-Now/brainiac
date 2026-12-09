// Search telemetry (docs/operations/telemetry.md): one Analytics Engine point per search and per call that follows
// one, so `vp run search-stats` can say how agents search, what reading the answers costs them, and where search
// misses. Points hold counts and labels only: never a question, a note, a title or an id from the record. The record
// id is the index, as the usage dataset's is, so Analytics Engine samples per record and one busy record can't drown
// the rest.
import type { Connection, Observed, Results } from "@brainiac/base";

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
 * these names, so a column is only ever added at the end, never moved or removed.
 */
export const LAYOUT = {
  search: {
    blobs: ["tool", "mode", "embed", "script", "client"],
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
    ],
  },
  followUp: { blobs: ["tool", "after", "next", "client"], doubles: ["found", "missed", "ms"] },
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
  /** The answer's JSON length, as the agent reads it. */
  readonly chars: number;
}

/** A search point: what `search()` did (`Trace`), what it showed by label, and what reading the answer costs. */
function searchPoint(tool: "search" | "ask", results: Results, call: CallFacts): Point<typeof LAYOUT.search> {
  const count = (matched: string) => results.hits.filter((hit) => hit.matched === matched).length;
  return {
    blobs: {
      tool,
      mode: results.mode,
      embed: call.embed,
      script: scriptOf(call.question),
      client: call.client,
    },
    doubles: {
      ...results.trace,
      hits: results.hits.length,
      hitsWords: count("words"),
      hitsSome: count("some"),
      hitsMeaning: count("meaning"),
      hitsBoth: count("both"),
      neighbors: results.neighbors.length,
      chars: call.chars,
      tokens: tokensOf(call.chars),
      embedMs: call.embedMs,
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
      const { blobs, doubles } =
        event.kind === "search"
          ? columns(LAYOUT.search, searchPoint(event.tool, event.results, call))
          : columns(LAYOUT.followUp, {
              blobs: {
                tool: event.tool,
                after: event.after,
                next: event.next ? "next" : "later",
                client: call.client,
              },
              doubles: event,
            });
      dataset.writeDataPoint({ indexes: [record], blobs: [event.kind, ...blobs], doubles });
    } catch (error) {
      console.error("search telemetry point failed", error);
    }
  }
}
