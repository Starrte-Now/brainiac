#!/usr/bin/env node
import { parseArgs } from "node:util";

import { SampleJson } from "../packages/base/src/index.ts";

import { sinceMs } from "./logs.ts";
import { queryStage } from "./neon.ts";

type Sample = typeof SampleJson.infer;
type Searched = Extract<Sample, { readonly kind: "search" }>;
type MissedSample = Extract<Sample, { readonly kind: "missed" }>;
type MissedNote = MissedSample["notes"][number];
type Standing = NonNullable<Searched["hits"][number]["words"]>;

export interface Kept {
  readonly baseId: string;
  readonly createdAt: string;
  readonly sample: Sample;
}

export function parseKept(rows: ReadonlyArray<unknown>): {
  readonly kept: Array<Kept>;
  readonly skipped: number;
} {
  const kept = rows.flatMap((row): Array<Kept> => {
    if (typeof row !== "object" || row === null) return [];
    const field = (key: string): unknown => Object.entries(row).find(([k]) => k === key)?.[1];
    const baseId = field("baseId");
    const sample = field("sample");
    return typeof baseId === "string" && SampleJson.allows(sample)
      ? [{ baseId, createdAt: String(field("createdAt")), sample }]
      : [];
  });
  return { kept, skipped: rows.length - kept.length };
}

export interface Joined {
  readonly baseId: string;
  readonly search: Searched;
  readonly missed: ReadonlyArray<MissedNote & { readonly via: string }>;
}

export function join(kept: ReadonlyArray<Kept>): Array<Joined> {
  const misses = Map.groupBy(
    kept.flatMap((k) => (k.sample.kind === "missed" ? [{ baseId: k.baseId, sample: k.sample }] : [])),
    (k) => `${k.baseId}:${k.sample.conn}:${k.sample.after}`,
  );
  return kept.flatMap((k) =>
    k.sample.kind === "search"
      ? [
          {
            baseId: k.baseId,
            search: k.sample,
            missed: (misses.get(`${k.baseId}:${k.sample.conn}:${k.sample.at}`) ?? []).flatMap((m) =>
              m.sample.notes.map((note) => ({ ...note, via: m.sample.tool })),
            ),
          },
        ]
      : [],
  );
}

const k = (chars: number) => (chars >= 1000 ? `${(chars / 1000).toFixed(1)}k` : String(chars));

function standing(tag: "w" | "m", s: Standing | undefined): string {
  if (s === undefined) return `${tag}-`;
  if (tag === "m") return `m${s.rank}:z${s.z?.toFixed(2) ?? "?"}`;
  return `w${s.rank}:${s.share ?? ""}${s.holds ? `[${s.holds.join(",")}]` : ""}`;
}

const named = (note: { readonly note: string; readonly type?: string; readonly title?: string }) =>
  note.note === "file" ? "page" : `${note.type ?? ""}${note.title ? ` "${note.title}"` : ""}`;

function missedWhy(why: MissedNote["why"]): string {
  if (why === undefined) return "why unknown (the record hadn't kept its search's ranking)";
  const rank = why.rank === undefined ? "" : ` f${why.rank}`;
  const words = why.words ? ` ${standing("w", why.words)}` : "";
  const meaning = why.meaning ? ` ${standing("m", why.meaning)}` : "";
  return `${why.fate}${rank}${words}${meaning}`;
}

export function lines({ baseId, search: s, missed }: Joined): Array<string> {
  const t = s.trace;
  const p = s.parts;
  const again =
    s.prevSearchMs === undefined
      ? ""
      : ` (asked ${Math.round(s.prevSearchMs / 1000)}s after the last search, ${s.prevNext ? "straight after it" : "after other calls"})`;
  return [
    `${new Date(s.at).toISOString().slice(0, 16)} ${baseId.slice(0, 6)}/${s.conn} ${s.tool}/${s.mode} ${s.client} "${s.question}" ${k(s.chars)} chars${again}`,
    ...s.hits.map(
      (hit, i) =>
        `  #${i + 1} ${named(hit)} ${hit.matched} f${hit.rank ?? "?"} ${standing("w", hit.words)} ${standing("m", hit.meaning)} ${hit.cut ? `cut (${hit.cut})` : k(hit.chars)}`,
    ),
    `  spent: hits ${k(p.hits)} (meaning-only ${k(p.meaning)}), kinds ${k(p.kinds)}, me ${k(p.me)}, linked ${s.linked} notes ${k(p.linked)}, fixed ${k(p.fixed)}`,
    `  work: words ${t.scored}/${t.words} scored, ${t.absent} absent, ${t.pairs} pairs, ${t.reads} reads; ${t.near} near of ${t.embedded}, ${t.far} hidden as far; ${t.compared} chunk vectors compared, ${t.vectors}`,
    ...missed.map((note) => `  missed (opened by ${note.via}) ${named(note)}: ${missedWhy(note.why)}`),
  ];
}

export function chains(joined: ReadonlyArray<Joined>): Array<Array<Joined>> {
  const byConn = Map.groupBy(joined, (j) => `${j.baseId}:${j.search.conn}`);
  return [...byConn.values()].flatMap((searches) => {
    const out: Array<Array<Joined>> = [];
    for (const j of searches.toSorted((a, b) => a.search.at - b.search.at)) {
      const chain = out.at(-1);
      const last = chain?.at(-1);
      const follows =
        last !== undefined &&
        j.search.prevSearchMs !== undefined &&
        last.search.at === j.search.at - j.search.prevSearchMs;
      if (chain && follows) chain.push(j);
      else out.push([j]);
    }
    return out.filter((chain) => chain.length > 1);
  });
}

async function main() {
  const { values } = parseArgs({
    options: {
      stage: { type: "string" },
      since: { type: "string", default: "7d" },
      missed: { type: "boolean", default: false },
      costly: { type: "boolean", default: false },
      again: { type: "boolean", default: false },
      limit: { type: "string", default: "50" },
      json: { type: "boolean", default: false },
    },
  });
  if (!values.stage) throw new Error("Pass --stage, e.g. --stage pr-74.");
  const rows = await queryStage(
    values.stage,
    `select "baseId", "createdAt", sample from search_samples
     where "createdAt" > now() - make_interval(secs => $1) order by "createdAt" desc limit 20000`,
    [Math.round(sinceMs(values.since) / 1000)],
  );
  const { kept, skipped } = parseKept(rows);
  if (skipped > 0) console.warn(`Skipped ${skipped} samples in an older layout.`);
  const limit = Number(values.limit);
  if (values.again) {
    const found = chains(join(kept)).slice(0, limit);
    if (values.json) console.log(JSON.stringify(found, null, 2));
    else
      for (const chain of found) {
        console.log(
          `chain of ${chain.length}, ${k(chain.reduce((sum, j) => sum + j.search.chars, 0))} chars:`,
        );
        for (const j of chain) console.log(lines(j).join("\n"));
      }
    return;
  }
  const joined = join(kept)
    .filter((j) => !values.missed || j.missed.length > 0)
    .toSorted((a, b) => (values.costly ? b.search.chars - a.search.chars : 0))
    .slice(0, limit);
  if (values.json) console.log(JSON.stringify(joined, null, 2));
  else for (const j of joined) console.log(lines(j).join("\n"));
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
