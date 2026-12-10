#!/usr/bin/env node
// `vp run search-samples --stage <stage>`: the "Help improve search" samples a stage's records sent (Neon
// `search_samples`, apps/worker/src/samples.ts), one block per search, each line saying why a hit was there and what
// it cost, and under it the notes the agent opened next that search had left out, with what kept each out. Where
// `search-stats` says how often something goes wrong, this shows the searches it went wrong in. Your own searches
// count too: `vp run dev` keeps them on your Neon branch, so `--stage dev_$USER` reads them back.
//   --since 7d       how far back (default 7d)
//   --missed         only searches an agent had to look past
//   --costly         the most expensive answers first
//   --again          searches an agent asked again within ten minutes, as chains, with what each chain cost
//   --limit 50       how many searches or chains (default 50)
//   --json           the searches as JSON, for an agent
// Samples are redacted in the record before they leave it (contract §5), so this output holds no ID numbers,
// secrets or note text; it does hold questions and normal notes' titles, so keep it out of public issues.
import { parseArgs } from "node:util";

import { SampleJson } from "../packages/base/src/index.ts";

import { dopplerConfig, secret, sinceMs } from "./logs.ts";

type Sample = typeof SampleJson.infer;
type Searched = Extract<Sample, { readonly kind: "search" }>;
type MissedSample = Extract<Sample, { readonly kind: "missed" }>;
type MissedNote = MissedSample["notes"][number];
type Standing = NonNullable<Searched["hits"][number]["words"]>;

/** A sample as Neon keeps it: which record sent it (by id, which names no one), and when. */
export interface Kept {
  readonly baseId: string;
  readonly createdAt: string;
  readonly sample: Sample;
}

/** Rows from Neon as samples, parsed (`SampleJson`): one written before a field existed is counted and skipped. */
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

/** One search, and the notes opened after it that it left out, each with the call that opened it. */
export interface Joined {
  readonly baseId: string;
  readonly search: Searched;
  readonly missed: ReadonlyArray<MissedNote & { readonly via: string }>;
}

/** Each search with the misses that name it (same record and connection, `after` its `at`), newest first. */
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

/**
 * A ranking's standing, short: `w4:0.33[1]` is keyword rank 4, holding 0.33 of the question by its second word;
 * `m2:z1.10` is meaning rank 2, 1.10 deviations above the mean (`NEAR_Z` is the floor).
 */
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

/** A search as lines an agent reads at a glance: the call, each hit and why, the spend, the work, the misses and why. */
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

/**
 * One connection's searches each asked within `FOLLOW_UP_MS` of the one before (`prevSearchMs`), oldest first, two or
 * more: an agent rephrasing, straight away or after reading a hit, and every character of all but the last spent on
 * an answer it searched past. A search joins a chain only when the one it follows is the chain's last, so a search
 * between them that wasn't kept never joins two others.
 */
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

/** The string fields `keys` of each object in `value`, an array from Neon's API, dropping any that lacks one. */
function records(value: unknown, ...keys: Array<string>): Array<Record<string, string>> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const got = Object.fromEntries(
      Object.entries(item).filter(
        (entry): entry is [string, string] => keys.includes(entry[0]) && typeof entry[1] === "string",
      ),
    );
    return keys.every((key) => key in got) ? [got] : [];
  });
}

/** A stage's Neon branch, as alchemy.run.ts names it (the stage), through Neon's API: its connection string. */
async function branchUri(apiKey: string, projectId: string, stage: string): Promise<string> {
  /** One field of an answer from Neon's API, checked to be there. */
  const api = async (path: string, field: string): Promise<unknown> => {
    const res = await fetch(`https://console.neon.tech/api/v2/projects/${projectId}${path}`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Neon API ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const body: unknown = await res.json();
    const value =
      typeof body === "object" && body !== null
        ? Object.entries(body).find(([key]) => key === field)?.[1]
        : undefined;
    if (value === undefined) throw new Error(`Neon API ${path} answered without ${field}.`);
    return value;
  };
  const branches = records(
    await api(`/branches?search=${encodeURIComponent(stage)}`, "branches"),
    "id",
    "name",
  );
  const branch = branches.find((b) => b["name"] === stage);
  if (!branch)
    throw new Error(
      `No Neon branch named ${stage}. Deploy the stage, or run \`vp run dev\` (stage dev_$USER) and search through it.`,
    );
  const [db] = records(await api(`/branches/${branch["id"]}/databases`, "databases"), "name", "owner_name");
  if (!db) throw new Error(`Neon branch ${stage} has no database.`);
  const uri = await api(
    `/connection_uri?branch_id=${branch["id"]}&database_name=${encodeURIComponent(db["name"] ?? "")}&role_name=${encodeURIComponent(db["owner_name"] ?? "")}`,
    "uri",
  );
  if (typeof uri !== "string") throw new Error("Neon API gave no connection string.");
  return uri;
}

/** One query through Neon's SQL-over-HTTP endpoint, which needs no driver: the branch's own host, `/sql`. */
async function sqlOverHttp(
  uri: string,
  query: string,
  params: ReadonlyArray<unknown>,
): Promise<Array<unknown>> {
  const res = await fetch(`https://${new URL(uri).hostname}/sql`, {
    method: "POST",
    headers: { "neon-connection-string": uri, "content-type": "application/json" },
    body: JSON.stringify({ query, params }),
  });
  if (!res.ok) {
    const text = await res.text();
    // 42P01: no such table, on a branch that hasn't had infra/migrations 0013 yet.
    if (text.includes('"42P01"'))
      throw new Error(
        "This stage's Neon branch has no search_samples table yet: `vp run dev` or a deploy from this checkout applies infra/migrations.",
      );
    throw new Error(`Neon SQL: ${res.status} ${text.slice(0, 300)}`);
  }
  const body: unknown = await res.json();
  if (typeof body !== "object" || body === null || !("rows" in body) || !Array.isArray(body.rows))
    throw new Error("Neon SQL answered without rows.");
  return body.rows;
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
  const config = dopplerConfig(values.stage);
  const apiKey = secret("NEON_API_KEY", config);
  const projectId = secret("NEON_PROJECT_ID", config);
  if (!apiKey || !projectId)
    throw new Error(`Couldn't read NEON_API_KEY and NEON_PROJECT_ID from Doppler ${config}.`);
  const rows = await sqlOverHttp(
    await branchUri(apiKey, projectId, values.stage),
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
