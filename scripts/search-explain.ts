#!/usr/bin/env node
// `vp run search-explain "<question>"`: runs one search on the retrieval eval's record (the fixture student after a
// year of use, evals/retrieval) and prints why every note stood where it did: its place after fusion, where the
// keyword ranking put it and how much of the question it holds, where the meaning's ranking put it and how near it
// stood (`NEAR_Z` is the floor), what kept it out, and what its entry cost the answer. The loop for a search a
// sample or an eval says went wrong: reproduce it here, change packages/base/src/search.ts, run it again.
//   --tool ask|search   which tool asks it (default ask, in context mode)
//   --hybrid            rank by meaning too, as the cloud does (Workers AI; run under `doppler run`)
//   --why <path>        also say why this note was or wasn't shown, even when no ranking reached it
//   --all               every note the fusion held, not just the first 30
//   --json              the results as JSON, for an agent
import { parseArgs } from "node:util";

import {
  callTool,
  EMBED_MODEL,
  getFile,
  getNote,
  getNoteByPath,
  principalOf,
  questionSlots,
  whyKey,
  whyMissed,
} from "../packages/base/src/index.ts";
import type { Observed, Sql, Why } from "../packages/base/src/index.ts";
import { addFiles, RECORD } from "../evals/retrieval/cases.ts";
import { cloud, embedRecord } from "../evals/shared/embed.ts";
import { connection, fixtureRecord } from "../evals/shared/world.ts";

type SearchEvent = Extract<Observed, { readonly kind: "search" }>;

/** What a note or page is called here: its path, or a file's name and page. */
function nameOf(
  sql: Sql,
  found: { readonly noteId: string } | { readonly fileSha: string; readonly page: number },
) {
  if ("noteId" in found) {
    const note = getNote(sql, found.noteId);
    return { name: note?.path ?? found.noteId, type: note?.type ?? "" };
  }
  return {
    name: `${getFile(sql, found.fileSha)?.name ?? found.fileSha.slice(0, 12)} p${found.page}`,
    type: "page",
  };
}

const z = (value: number | undefined) => (value === undefined ? "" : value.toFixed(2));

/** Where search ranked a note the answer then cut, beside the cut. */
function whyMissedStanding(results: SearchEvent["results"], id: string) {
  const ranked = whyMissed(results, id);
  return "rank" in ranked ? { rank: ranked.rank, words: ranked.words, meaning: ranked.meaning } : {};
}

/**
 * What became of a note or page in the answer, which is what an agent read: `shown` when the answer holds it (`kind`
 * when search hadn't shown it and the question's kind brought it), else what `ask` cut it for, else search's own
 * fate (`gone` for one search showed that never reached the answer).
 */
function fateIn(why: Why, { spent }: SearchEvent): string {
  const key = whyKey(why);
  if (spent.results.has(key)) return why.fate === "shown" ? "shown" : "shown (kind)";
  const cut = spent.cut.get(key);
  if (cut !== undefined) return cut;
  return why.fate === "shown" ? "gone" : why.fate;
}

const COLUMNS = [
  "rank",
  "fate",
  "note",
  "type",
  "matched",
  "wordsRank",
  "share",
  "holds",
  "meaningRank",
  "z",
  "chars",
] as const;

/** One row of the table: what an agent reads to see why a note stood where it did, and which words lifted it. */
function row(
  sql: Sql,
  why: Why,
  event: SearchEvent,
  slots: ReadonlyArray<ReadonlyArray<string>>,
): Record<(typeof COLUMNS)[number], string | number> {
  const { name, type } = nameOf(sql, why);
  const hit = event.results.hits.find((each) => whyKey(each) === whyKey(why));
  const words = why.words?.holds?.map((at) => slots[at]?.[0] ?? "?");
  return {
    rank: why.rank,
    fate: fateIn(why, event),
    note: name,
    type,
    matched: hit?.matched ?? "",
    wordsRank: why.words?.rank ?? "",
    share: why.words?.share ?? "",
    holds: words ? `${words.join(" ")}${why.words?.every ? " (all)" : ""}` : "",
    meaningRank: why.meaning?.rank ?? "",
    z: z(why.meaning?.z),
    chars: event.spent.results.get(whyKey(why)) ?? "",
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tool: { type: "string", default: "ask" },
      hybrid: { type: "boolean", default: false },
      why: { type: "string" },
      all: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });
  const question = positionals.join(" ").trim();
  if (!question)
    throw new Error('Pass the question: vp run search-explain "Which schools am I applying to?"');
  if (values.tool !== "ask" && values.tool !== "search") throw new Error("--tool takes ask or search.");

  const { sql } = fixtureRecord(RECORD);
  addFiles(sql, Date.now());
  const reader = connection(sql, "read", true).connection;
  const vector = values.hybrid
    ? await (async () => {
        await embedRecord(sql, cloud, EMBED_MODEL);
        return (await cloud("query", [question]))[0];
      })()
    : undefined;
  const seen: Array<Observed> = [];
  const answer = callTool(
    sql,
    values.tool,
    values.tool === "ask" ? { mode: "context", question } : { text: question },
    {
      actor: `connection:${reader.id}`,
      connection: reader,
      now: Date.now(),
      observe: (event) => seen.push(event),
      ...(vector && { vector, model: EMBED_MODEL }),
    },
  );
  if (!answer.ok) throw new Error(answer.error);
  const event = seen.find((each): each is SearchEvent => each.kind === "search");
  if (!event) throw new Error("The call ran no search.");
  const { results, spent } = event;
  const fused = new Set(results.whys.map(whyKey));
  // What the answer spent on notes search didn't rank: ask's me.md and the kinds the question names.
  const added = [...spent.results.entries()]
    .filter(([key]) => !fused.has(key))
    .map(([key, chars]) => ({ ...nameOf(sql, { noteId: key }), chars }));
  const slots = questionSlots(sql, principalOf(reader), question);
  const rows = (values.all ? results.whys : results.whys.slice(0, 30)).map((why) =>
    row(sql, why, event, slots),
  );
  const asked = values.why === undefined ? undefined : getNoteByPath(sql, values.why);
  if (values.why !== undefined && !asked) throw new Error(`No note at ${values.why}.`);
  // Shown is what the answer held: a hit, or a note of a kind the question named.
  const target = asked && {
    note: asked.path,
    ...(spent.results.has(asked.id)
      ? {
          fate: fused.has(asked.id) ? "shown" : "shown (a kind the question names)",
          chars: spent.results.get(asked.id),
        }
      : spent.cut.has(asked.id)
        ? { fate: spent.cut.get(asked.id), ...whyMissedStanding(results, asked.id) }
        : whyMissed(results, asked.id)),
  };

  if (values.json) {
    console.log(
      JSON.stringify(
        {
          question,
          tool: values.tool,
          mode: results.mode,
          trace: results.trace,
          spent: { total: spent.total, parts: spent.parts, cut: Object.fromEntries(spent.cut) },
          rows,
          added,
          ...(target && { why: target }),
        },
        null,
        2,
      ),
    );
    return;
  }
  const t = results.trace;
  console.log(
    `${values.tool} (${results.mode}): ${results.hits.length} shown of ${results.whys.length} fused; ` +
      `words ${t.scored}/${t.words} scored (${t.absent} absent), ${t.pairs} pairs, ${t.reads} text reads; ` +
      `${t.embedded} with vectors (${t.compared} chunks compared, ${t.vectors}), ${t.near} near, ${t.far} hidden as far; ` +
      `answer ${spent.total} chars: ` +
      Object.entries(spent.parts)
        .map(([part, chars]) => `${part} ${chars}`)
        .join(", "),
  );
  console.log(`slots: ${slots.map((slot, at) => `${at}:${slot[0] ?? ""}`).join(" ")}`);
  const width = (key: (typeof COLUMNS)[number]) =>
    Math.min(48, Math.max(key.length, ...rows.map((r) => String(r[key]).length)));
  console.log(COLUMNS.map((key) => key.padEnd(width(key))).join("  "));
  for (const r of rows)
    console.log(COLUMNS.map((key) => String(r[key]).slice(0, 48).padEnd(width(key))).join("  "));
  if (spent.cut.size > 0)
    console.log(
      `\nleft out of the answer: ${[...spent.cut].map(([id, why]) => `${nameOf(sql, { noteId: id }).name} (${why})`).join(", ")}`,
    );
  if (added.length > 0) {
    const chars = added.reduce((sum, a) => sum + a.chars, 0);
    console.log(`\nadded beside search's hits (me.md, kinds the question names), ${chars} chars:`);
    for (const a of added) console.log(`  ${a.name} (${a.type}) ${a.chars}`);
  }
  if (target) console.log(`\nwhy ${target.note}: ${JSON.stringify(target)}`);
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
