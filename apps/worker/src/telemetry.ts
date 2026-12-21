import { whyKey } from "@kipi/base";
import type { Connection, Observed } from "@kipi/base";

export interface Dataset {
  writeDataPoint(point: {
    readonly indexes: Array<string>;
    readonly blobs: Array<string>;
    readonly doubles: Array<number>;
  }): void;
}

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
  cost: {
    blobs: ["tool", "client"],
    doubles: ["chars", "hits", "meaning", "kinds", "me", "linked", "fixed", "zMeaningMin"],
  },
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

const columns = <L extends Layout>(layout: L, point: Point<L>) => ({
  blobs: layout.blobs.map((name: L["blobs"][number]) => point.blobs[name]),
  doubles: layout.doubles.map((name: L["doubles"][number]) => point.doubles[name]),
});

const tokensOf = (chars: number) => Math.ceil(chars / 4);

const SCRIPTS = [
  ["latin", /\p{Script=Latin}/u],
  ["bengali", /\p{Script=Bengali}/u],
  ["devanagari", /\p{Script=Devanagari}/u],
  ["arabic", /\p{Script=Arabic}/u],
  ["han", /\p{Script=Han}/u],
  ["cyrillic", /\p{Script=Cyrillic}/u],
] as const;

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

export function clientOf(connection: Pick<Connection, "kind" | "oauthClientId">): string {
  if (connection.kind !== "oauth" || !connection.oauthClientId) return connection.kind;
  if (!URL.canParse(connection.oauthClientId)) return "oauth";
  const host = new URL(connection.oauthClientId).hostname;
  return host === "localhost" || /^[\d.:[\]]+$/.test(host) ? "local" : host;
}

export interface CallFacts {
  readonly embed: Embed;
  readonly embedMs: number;
  readonly question: string;
  readonly client: string;
}

type SearchEvent = Extract<Observed, { readonly kind: "search" }>;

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
