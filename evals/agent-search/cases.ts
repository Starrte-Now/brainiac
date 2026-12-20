import { uncited } from "../../packages/base/src/answers.ts";
import { isFields, isYamlValue, valueAt } from "../../packages/core/src/index.ts";
import { atLeast, FLOORS } from "../shared/gates.ts";
import type { Gate } from "../shared/gates.ts";
import type { Call } from "../shared/runners.ts";

export interface Case {
  readonly id: string;
  readonly source: string;
  readonly kind: "list" | "fact" | "paraphrase" | "absent";
  readonly question: string;
  readonly must: ReadonlyArray<RegExp>;
  readonly evidence?: ReadonlyArray<readonly [path: string, field: string]>;
  readonly mustNot?: ReadonlyArray<RegExp>;
}

const COMPLAINT = "agents' answers from search were garbage or incomplete";
const RETRIEVAL = "evals/retrieval, end to end";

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
    mustNot: [/toefl[^.\n]{0,40}\b\d{2,3}\b/i],
  },
];

export function grade(c: Case, said: string): string | undefined {
  const missing = c.must.filter((pattern) => !pattern.test(said));
  if (missing.length > 0) return `missing ${missing.map(String).join(", ")}`;
  const wrong = (c.mustNot ?? []).filter((pattern) => pattern.test(said));
  if (wrong.length > 0) return `says ${wrong.map(String).join(", ")}`;
  return undefined;
}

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
  return [
    atLeast("Answered right and complete", FLOORS.toolUse, all.passed, all.of),
    ...(lists.of > 0 ? [atLeast("Lists complete", FLOORS.toolUse, lists.passed, lists.of)] : []),
  ];
}

export function citations(c: Case, said: string, calls: ReadonlyArray<Call>) {
  if (!c.evidence) return undefined;
  const read = new Map<string, string>();
  for (const { result, failed } of calls) {
    if (failed || !result || typeof result !== "object") continue;
    const notes = "rows" in result ? result.rows : "notes" in result ? result.notes : undefined;
    if (!Array.isArray(notes)) continue;
    for (const note of notes) {
      if (
        !isYamlValue(note) ||
        !isFields(note) ||
        typeof note["id"] !== "string" ||
        typeof note["rev"] !== "number"
      )
        continue;
      const fields = note["fields"] ?? note["values"];
      if (!isFields(fields)) continue;
      for (const [path, field] of c.evidence) {
        if (note["path"] === path && (Object.hasOwn(fields, field) || valueAt(fields, field) !== undefined))
          read.set(`${path}#${field}`, `${note["id"]}#${field}@${note["rev"]}`);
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

export function unchecked(said: string, calls: ReadonlyArray<Call>) {
  const claims = calls.flatMap(({ tool, result, failed }) => {
    if (
      failed ||
      tool !== "mcp__kipi__ask" ||
      !result ||
      typeof result !== "object" ||
      !("status" in result) ||
      result.status !== "ok" ||
      !("claims" in result) ||
      !Array.isArray(result.claims)
    )
      return [];
    return result.claims.flatMap((claim) =>
      isYamlValue(claim) && isFields(claim) && claim["status"] === "match" ? [[claim["value"]]] : [],
    );
  });
  const text = said.replaceAll(/^\s*\d+[.)]\s+/gm, "").replaceAll(/\b[A-Za-z]+\d+-\d+\b/g, "");
  return uncited(text, claims).map((item) => item.text);
}
