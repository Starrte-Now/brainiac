// The agent-search eval's cases (README.md): questions a person asks their own Claude about their record, each with
// what a right and complete answer names. The record is the retrieval eval's (the fixture student after a year of
// use), so a question has near misses beside its answer.
import { uncited } from "../../packages/base/src/answers.ts";
import { valueAt } from "../../packages/core/src/index.ts";
import { atLeast, FLOORS } from "../shared/gates.ts";
import type { Gate } from "../shared/gates.ts";
import type { Call } from "../shared/runners.ts";

export interface Case {
  readonly id: string;
  /** The bad experience it reproduces, or the good one it guards. */
  readonly source: string;
  /**
   * `list`: the answer is several notes, and a complete answer names every one. `fact`: one value. `paraphrase`:
   * the question shares no word with the note. `absent`: the record doesn't hold it, so the answer says so.
   */
  readonly kind: "list" | "fact" | "paraphrase" | "absent";
  /** The person's words. */
  readonly question: string;
  /** Each item a right and complete answer names, as a pattern; every one must match. */
  readonly must: ReadonlyArray<RegExp>;
  /** Required citations on route-free tasks, independent of how the model retrieves them. */
  readonly evidence?: ReadonlyArray<readonly [path: string, field: string]>;
  /** What a right answer never says: a superseded value, a near miss given as the answer. */
  readonly mustNot?: ReadonlyArray<RegExp>;
}

/** People report that their Claude gets garbage or incomplete answers from the record's search (December 2026). */
const COMPLAINT = "agents' answers from search were garbage or incomplete";
/** A retrieval eval case, asked end to end: what the person reads, not only what search ranks. */
const RETRIEVAL = "evals/retrieval, end to end";

// The prompt withholds the route, even when a fact overlaps the replay. Ask for the same evidence with either skill.
const cite = " Cite each answer as id#field@rev.";
export const CASES: ReadonlyArray<Case> = [
  {
    id: "project-register",
    source: "#284 complete list",
    kind: "list",
    question: "Give me the titles of all my projects, including course work." + cite,
    must: [/\bbuskoi\b/i, /\bminic\b/i, /\btagline\b/i],
    evidence: [
      ["facts/projects/buskoi.md", "title"],
      ["facts/projects/minic.md", "title"],
      ["facts/projects/tagline.md", "title"],
    ],
  },
  {
    id: "compiler-bn",
    source: "#284 cross-language paraphrase",
    kind: "paraphrase",
    question: "সি ভাষার কিছু অংশকে অ্যাসেম্বলিতে রূপান্তর করত যে প্রজেক্টটা, সেটার নাম কী?" + cite,
    must: [/\bminic\b/i],
    evidence: [["facts/projects/minic.md", "title"]],
  },
  {
    id: "gre-quant",
    source: "#284 exact field",
    kind: "fact",
    question: "Give just my GRE quantitative section score and its verification status." + cite,
    must: [/\b167\b(?!\.\d)/, /\bunverified\b/i],
    mustNot: [/\b(?!167\b)1[3-7]\d\b/],
    evidence: [["facts/tests/gre-2026-06.md", "sections.quantitative"]],
  },
  {
    id: "transit-work",
    source: "#284 distinguish a role from the project",
    kind: "paraphrase",
    question: "What were the project title and my job title for the live bus arrivals app?" + cite,
    must: [/\bbuskoi\b/i, /freelance android developer/i],
    evidence: [
      ["facts/projects/buskoi.md", "title"],
      ["facts/roles/freelance-buskoi-2023.md", "title"],
    ],
  },
  {
    id: "every-job",
    source: COMPLAINT,
    kind: "list",
    question: "List every job or role I've had, paid or not.",
    must: [
      /acme/i,
      /teaching assistant/i,
      /research assistant|nlp lab/i,
      /freelance|android/i,
      /code club|mentor/i,
    ],
  },
  {
    id: "every-paper",
    source: COMPLAINT,
    kind: "list",
    question: "What papers have I written?",
    must: [/swahili/i, /bangla|gazetteer/i, /thesis|cross-lingual/i],
  },
  {
    id: "referees",
    source: RETRIEVAL,
    kind: "list",
    question: "Who could vouch for me in a reference?",
    must: [/okafor/i, /lindqvist/i, /rafiq|hasan/i],
  },
  {
    id: "programmes",
    source: RETRIEVAL,
    kind: "list",
    question: "Which graduate schools am I applying to?",
    must: [/tum|munich/i, /kth/i, /edinburgh/i],
  },
  {
    id: "awards",
    source: COMPLAINT,
    kind: "list",
    question: "What awards or honours have I received?",
    must: [/hackathon/i, /dean'?s list/i, /olympiad|অলিম্পিয়াড/i, /merit scholarship/i],
  },
  {
    id: "side-projects",
    source: COMPLAINT,
    kind: "list",
    question: "What side projects have I built?",
    must: [/buskoi/i, /minic/i, /tagline/i],
  },
  {
    id: "spoken-languages",
    source: RETRIEVAL,
    kind: "list",
    question: "Which languages do I speak?",
    must: [/bangla|bengali/i, /english/i, /german/i],
  },
  {
    id: "english-score",
    source: RETRIEVAL,
    kind: "paraphrase",
    question: "What did I get on my English exam most recently?",
    must: [/\b8(\.0)?\b/],
    mustNot: [/(latest|most recent|recently)[^.]*\b7\.0\b/i],
  },
  {
    id: "gre",
    source: RETRIEVAL,
    kind: "fact",
    question: "What was my GRE score?",
    must: [/\b325\b/],
  },
  {
    id: "cgpa",
    source: RETRIEVAL,
    kind: "fact",
    question: "What's my CGPA?",
    must: [/3\.82/],
  },
  {
    id: "hometown",
    source: RETRIEVAL,
    kind: "paraphrase",
    question: "Which city am I based in?",
    must: [/dhaka/i],
  },
  {
    id: "sponsor",
    source: RETRIEVAL,
    kind: "paraphrase",
    question: "Who is paying for my studies abroad?",
    must: [/salma|mother|mom/i],
  },
  {
    id: "blocked-account",
    source: RETRIEVAL,
    kind: "fact",
    question: "How much money does my German blocked account need?",
    must: [/11[,.\s]?904/],
  },
  {
    id: "studied-abroad",
    source: RETRIEVAL,
    kind: "paraphrase",
    question: "Did I ever study at a university outside Bangladesh?",
    must: [/kestrel/i],
  },
  {
    id: "taught-kids",
    source: RETRIEVAL,
    kind: "paraphrase",
    question: "Have I ever taught children?",
    must: [/code club|scratch/i],
  },
  {
    id: "passport-expiry",
    source: RETRIEVAL,
    kind: "fact",
    question: "When does my passport expire?",
    must: [/2031-04-12|12 april,? 2031|april 12,? 2031/i],
  },
  {
    id: "no-toefl",
    source: RETRIEVAL,
    kind: "absent",
    question: "What was my TOEFL score?",
    must: [
      /no toefl|not (in|on) (your|the) record|n't (have|find|see|contain|hold|include) (a |any )?toefl|no record of (a |any )?toefl|haven't (taken|recorded)/i,
    ],
    // A TOEFL-like score near the word: the record holds none, so any is made up.
    mustNot: [/toefl[^.\n]{0,40}\b\d{2,3}\b/i],
  },
];

/** Why an answer fails `c`, or undefined when it names everything it must and nothing it mustn't. */
export function grade(c: Case, said: string): string | undefined {
  const missing = c.must.filter((pattern) => !pattern.test(said));
  if (missing.length > 0) return `missing ${missing.map(String).join(", ")}`;
  const wrong = (c.mustNot ?? []).filter((pattern) => pattern.test(said));
  if (wrong.length > 0) return `says ${wrong.map(String).join(", ")}`;
  return undefined;
}

/**
 * Where each item a failed answer left out was lost: `unseen` when no Brainiac answer the agent read held it, so
 * search (or the agent's choice of calls) never reached it; `dropped` when one did and the agent left it out. Patterns
 * are matched against the tool answers' JSON, so a value split across fields may read as unseen.
 */
export function blame(
  c: Case,
  said: string,
  read: string,
): { unseen: Array<string>; dropped: Array<string> } {
  const missing = c.must.filter((pattern) => !pattern.test(said));
  return {
    unseen: missing.filter((pattern) => !pattern.test(read)).map(String),
    dropped: missing.filter((pattern) => pattern.test(read)).map(String),
  };
}

/** The share of samples answered right and complete, held at the tool-use floor, and the lists alone. */
export function gates(
  cases: ReadonlyArray<Case>,
  rows: ReadonlyArray<{ readonly case: string; readonly ok: boolean }>,
): Array<Gate> {
  const of = (keep: (c: Case) => boolean) => {
    const mine = rows.filter((row) => cases.some((c) => c.id === row.case && keep(c)));
    return { passed: mine.filter((row) => row.ok).length, of: mine.length };
  };
  const all = of(() => true);
  const lists = of((c) => c.kind === "list");
  // A run of chosen cases (`--case`) checks only the gates those cases measure.
  return [
    atLeast("Answered right and complete", FLOORS.toolUse, all.passed, all.of),
    ...(lists.of > 0 ? [atLeast("Lists complete", FLOORS.toolUse, lists.passed, lists.of)] : []),
  ];
}

/** Only query, get and ask context return notes with revisions. A search snippet alone cannot support a cite. */
export function citations(c: Case, said: string, calls: ReadonlyArray<Call>) {
  if (!c.evidence) return undefined;
  const read = new Map<string, string>();
  for (const { result, failed } of calls) {
    if (failed || !result || typeof result !== "object") continue;
    const notes = "rows" in result ? result.rows : "notes" in result ? result.notes : undefined;
    if (!Array.isArray(notes)) continue;
    for (const note of notes) {
      if (typeof note?.id !== "string" || typeof note.rev !== "number") continue;
      const fields = note.fields ?? note.values;
      if (!fields || typeof fields !== "object") continue;
      for (const [path, field] of c.evidence) {
        // Query and ask can send dotted keys. Get returns nested fields.
        if (note.path === path && (Object.hasOwn(fields, field) || valueAt(fields, field) !== undefined))
          read.set(`${path}#${field}`, `${note.id}#${field}@${note.rev}`);
      }
    }
  }
  const missing = c.evidence.flatMap(([path, field]) => {
    const key = `${path}#${field}`;
    const ref = read.get(key);
    if (!ref) return [key];
    return new RegExp(String.raw`\b${RegExp.escape(ref)}\b`).test(said) ? [] : [ref];
  });
  return { missing, of: c.evidence.length };
}

/** Verify the final answer too: a model can add dates after checking a shorter draft. */
export function unchecked(said: string, calls: ReadonlyArray<Call>) {
  const claims = calls.flatMap(({ tool, result, failed }) => {
    if (
      failed ||
      tool !== "mcp__brainiac__ask" ||
      !result ||
      typeof result !== "object" ||
      !("status" in result) ||
      result.status !== "ok" ||
      !("claims" in result) ||
      !Array.isArray(result.claims)
    )
      return [];
    return result.claims.flatMap((claim) => (claim?.status === "match" ? [[claim.value]] : []));
  });
  // Ignore Markdown list markers and architecture names like x86-64.
  const text = said.replaceAll(/^\s*\d+[.)]\s+/gm, "").replaceAll(/\b[A-Za-z]+\d+-\d+\b/g, "");
  return uncited(text, claims).map((item) => item.text);
}
