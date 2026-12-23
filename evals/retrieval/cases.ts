import { join } from "node:path";

import {
  callTool,
  dataKey,
  dueJobs,
  fileOwner,
  getFile,
  installFile,
  jobInput,
  recordUpload,
  sealFile,
} from "../../packages/base/src/index.ts";
import type { Connection, Extracted, Sql, ToolContext, TOOLS } from "../../packages/base/src/index.ts";
import { atLeast, FLOORS } from "../shared/gates.ts";
import type { Gate } from "../shared/gates.ts";

export const RECORD = join(import.meta.dirname, "record");

const NOTE = {
  application: "applications/tum-msc-informatics-2027/application.md",
  trf: "documents/ielts-trf-2026.md",
  transcript: "documents/transcript-bsc.md",
  bsc: "facts/education/bsc-northvale.md",
  paper: "facts/papers/swahili-ner-2026.md",
  role: "facts/roles/acme-intern-2025.md",
  ielts2025: "facts/tests/ielts-2025-03.md",
  ielts2026: "facts/tests/ielts-2026-11.md",
  okafor: "people/dr-okafor.md",
  linkedin: "profiles/linkedin.md",
  hsc: "facts/education/hsc-riverside.md",
  exchange: "facts/education/exchange-kestrel.md",
  german: "facts/courses/german-a2.md",
  gre: "facts/tests/gre-2026-06.md",
  ta: "facts/roles/northvale-ta-2023.md",
  ra: "facts/roles/nlp-lab-ra-2024.md",
  codeClub: "facts/roles/code-club-volunteer.md",
  freelance: "facts/roles/freelance-buskoi-2023.md",
  banglaPaper: "facts/papers/bangla-ner-2025.md",
  thesis: "facts/papers/bsc-thesis-2025.md",
  poster: "facts/talks/africanlp-poster-2026.md",
  buskoi: "facts/projects/buskoi.md",
  minic: "facts/projects/minic.md",
  deansList: "facts/awards/deans-list-2024.md",
  hackathon: "facts/awards/civic-hackathon-2023.md",
  meritScholarship: "facts/awards/merit-scholarship.md",
  olympiad: "facts/awards/math-olympiad-2019.md",
  skills: "facts/skills.md",
  visaPlan: "facts/visa-plan.md",
  lindqvist: "people/prof-lindqvist.md",
  rafiq: "people/rafiq-hasan.md",
  salma: "people/salma-karim.md",
  kth: "applications/kth-msc-ml-2027/application.md",
  edinburgh: "applications/edinburgh-msc-ai-2027/application.md",
  aurora: "applications/aurora-scholarship-2027/application.md",
  acmeJob: "applications/acme-graduate-engineer/application.md",
  solvency: "finance/solvency-statement-2026.md",
  passport: "identity/passport.md",
  okaforLetter: "letters/okafor-tum.md",
  sop: "applications/tum-msc-informatics-2027/sop-v1.md",
  scholar: "profiles/google-scholar.md",
  tumLink: "links/tum-admission.md",
  auroraFaq: "links/aurora-faq.md",
} as const;

export const ROUTES = ["query", "search", "ask"] as const;
export type Route = (typeof ROUTES)[number];

export const K = 8;

export interface Case {
  readonly id: string;
  readonly source: string;
  readonly kind: "control" | "partial" | "variant" | "guard";
  readonly question: string;
  readonly answers: ReadonlyArray<string>;
  readonly search: string;
  readonly query?: typeof TOOLS.query.input.infer;
}

const FIRST = "#151";
const LARGER = "the larger record";
const AGENT_SEARCH = "an agent's own search";
const AGENT_RUNS = "agents' list questions in past runs";
const ACROSS = "the record's two languages";
const UPLOADS = "the record's uploads";

interface Upload {
  readonly name: string;
  readonly kind: string;
  readonly read: Extracted;
}

export const FILES: ReadonlyArray<Upload> = [
  {
    name: "cv-2024.pdf",
    kind: "cv",
    read: {
      text: "",
      pages: [
        "Nadia Karim, Curriculum Vitae (2024)\nSoftware engineer and NLP researcher, Dhaka.\nSkills: Python (pandas, scikit-learn, spaCy), Rust, PostgreSQL.\nHobbies: chess, birdwatching, long-distance cycling.",
        "Volunteering: tutor at Riverside Public Library on weekends, 2021 to 2023.\nReferences on request.",
      ],
      more: true,
    },
  },
  {
    name: "goethe-scan.pdf",
    kind: "certificate",
    read: {
      text: "Goethe-Zertifikat B1\nNadia Karim\nModul Lesen bestanden",
      pages: undefined,
      more: true,
    },
  },
];

/** Read whole, clean and confirmed, so a laptop that keeps sensitive notes may keep it. None of `FILES` is. */
export const CLEARED: Upload = {
  name: "harbour-letter.pdf",
  kind: "letter",
  read: {
    text: "",
    pages: [
      "Harbour Youth Sailing Club\nTo whom it may concern,",
      "Nadia Karim taught dinghy sailing to beginners every Friday from May to August 2022.",
    ],
  },
};

export const CLEARED_CASE: Case = {
  id: "sailing-letter",
  source: UPLOADS,
  kind: "control",
  question: "When did I teach sailing?",
  answers: [`file:${CLEARED.name}`],
  search: "taught dinghy sailing",
};

export function addFiles(sql: Sql, now: number, files: ReadonlyArray<Upload> = FILES) {
  const key = dataKey(sql, { current: "the eval's vault key", previous: undefined });
  const person = { actor: "human", now };
  for (const { name, kind, read } of files) {
    const bytes = Buffer.from(`%PDF-1.7\n${name}`);
    const { sha256 } = sealFile(key, bytes);
    const upload = { sha256, r2Key: `blobs/eval/${sha256}`, mime: "application/pdf", bytes: bytes.length };
    const uploaded = recordUpload(sql, key, { ...upload, text: undefined, kind, name }, person);
    if (!("file" in uploaded)) throw new Error(`${name}: ${JSON.stringify(uploaded)}`);
    const job = dueJobs(sql, now).find((j) => j.noteId === fileOwner(sha256));
    if (!job || !jobInput(sql, job.id)) throw new Error(`${name}: no file job`);
    const text = read.pages ? read.pages.join("\n") : read.text;
    if (installFile(sql, key, job.id, { ...read, text }, [], now) !== "installed")
      throw new Error(`${name}: not installed`);
  }
}

export const CASES: ReadonlyArray<Case> = [
  {
    id: "ielts-writing",
    source: FIRST,
    kind: "control",
    question: "What was my IELTS writing score?",
    answers: [NOTE.ielts2026],
    search: "IELTS writing",
    query: { type: "TestScore", where: { test: { eq: "ielts-academic" } } },
  },
  {
    id: "english-exam",
    source: FIRST,
    kind: "guard",
    question: "How did I do on my English language exam?",
    answers: [NOTE.ielts2026],
    search: "English exam",
    query: { type: "TestScore" },
  },
  {
    id: "first-try",
    source: FIRST,
    kind: "partial",
    question: "How did my first try at the language test go?",
    answers: [NOTE.ielts2025],
    search: "first try language test",
    query: { type: "TestScore", sort: ["date"] },
  },
  {
    id: "cgpa",
    source: FIRST,
    kind: "control",
    question: "What is my CGPA?",
    answers: [NOTE.bsc],
    search: "CGPA",
    query: { type: "Education", fields: ["cgpa", "scale"] },
  },
  {
    id: "what-i-studied",
    source: FIRST,
    kind: "guard",
    question: "What did I major in during undergrad?",
    answers: [NOTE.bsc],
    search: "undergrad major",
    query: { type: "Education" },
  },
  {
    id: "courses",
    source: FIRST,
    kind: "control",
    question: "Which courses did I get an A in?",
    answers: [NOTE.bsc],
    search: "courses",
  },
  {
    id: "grade-sheet",
    source: FIRST,
    kind: "guard",
    question: "Is my official grade sheet stamped?",
    answers: [NOTE.transcript],
    search: "grade sheet stamp",
    query: { type: "Document", where: { kind: { eq: "transcript" } } },
  },
  {
    id: "ielts-proof",
    source: FIRST,
    kind: "control",
    question: "Which document proves my IELTS score?",
    answers: [NOTE.trf],
    search: "IELTS test report",
    query: { type: "Document", where: { kind: { eq: "test-report" } } },
  },
  {
    id: "internship",
    source: FIRST,
    kind: "control",
    question: "Where did I do my internship?",
    answers: [NOTE.role],
    search: "internship",
    query: { type: "Role", where: { kind: { eq: "internship" } } },
  },
  {
    id: "jobs",
    source: FIRST,
    kind: "partial",
    question: "What jobs have I held?",
    answers: [NOTE.role, NOTE.ta, NOTE.ra, NOTE.freelance],
    search: "job employment",
    query: { type: "Role" },
  },
  {
    id: "every-role",
    source: AGENT_RUNS,
    kind: "partial",
    question: "List every job or role I've had, paid or not.",
    answers: [NOTE.role, NOTE.ta, NOTE.ra, NOTE.freelance, NOTE.codeClub],
    search: "job role",
    query: { type: "Role" },
  },
  {
    id: "every-paper",
    source: AGENT_RUNS,
    kind: "partial",
    question: "What papers have I written?",
    answers: [NOTE.paper, NOTE.banglaPaper, NOTE.thesis],
    search: "papers written",
    query: { type: "Paper" },
  },
  {
    id: "every-award",
    source: AGENT_RUNS,
    kind: "partial",
    question: "What awards or honours have I received?",
    answers: [NOTE.deansList, NOTE.hackathon, NOTE.meritScholarship, NOTE.olympiad],
    search: "awards honours",
    query: { type: "Fact", where: { tags: { has: "award" } } },
  },
  {
    id: "acme-work",
    source: FIRST,
    kind: "control",
    question: "What did I build at Acme Robotics?",
    answers: [NOTE.role],
    search: "Acme Robotics",
  },
  {
    id: "monitoring",
    source: FIRST,
    kind: "guard",
    question: "Have I worked on monitoring or observability tooling?",
    answers: [NOTE.role],
    search: "monitoring observability",
  },
  {
    id: "swahili-paper",
    source: FIRST,
    kind: "control",
    question: "What is my Swahili paper about?",
    answers: [NOTE.paper],
    search: "Swahili",
    query: { type: "Paper" },
  },
  {
    id: "publications",
    source: FIRST,
    kind: "guard",
    question: "Have I published any research?",
    answers: [NOTE.paper, NOTE.banglaPaper],
    search: "published research",
    query: { type: "Paper" },
  },
  {
    id: "supervisor",
    source: FIRST,
    kind: "partial",
    question: "Who supervised my thesis?",
    answers: [NOTE.okafor, NOTE.bsc],
    search: "thesis supervisor",
    query: { text: "thesis" },
  },
  {
    id: "recommender",
    source: FIRST,
    kind: "guard",
    question: "Who could vouch for me in a reference?",
    answers: [NOTE.okafor, NOTE.lindqvist, NOTE.rafiq],
    search: "vouch reference",
    query: { type: "Person", where: { role: { eq: "referee" } } },
  },
  {
    id: "letter-notice",
    source: FIRST,
    kind: "guard",
    question: "How early should I ask for my recommendation?",
    answers: [NOTE.okafor],
    search: "ask early recommendation",
  },
  {
    id: "tum-deadline",
    source: FIRST,
    kind: "control",
    question: "When is the TUM application deadline?",
    answers: [NOTE.application],
    search: "TUM deadline",
    query: { type: "Application", fields: ["deadline"] },
  },
  {
    id: "masters-programs",
    source: FIRST,
    kind: "guard",
    question: "Which graduate schools am I applying to?",
    answers: [NOTE.application, NOTE.kth, NOTE.edinburgh],
    search: "graduate school",
    query: { type: "Application", where: { kind: { eq: "university" } } },
  },
  {
    id: "linkedin-headline",
    source: FIRST,
    kind: "control",
    question: "What does my LinkedIn headline say?",
    answers: [NOTE.linkedin],
    search: "LinkedIn headline",
    query: { type: "Profile", where: { site: { eq: "linkedin" } } },
  },
  {
    id: "hometown",
    source: FIRST,
    kind: "guard",
    question: "Where am I based?",
    answers: [NOTE.linkedin],
    search: "hometown residence",
  },
  {
    id: "gre-quant",
    source: LARGER,
    kind: "control",
    question: "What was my GRE quantitative score?",
    answers: [NOTE.gre],
    search: "GRE quantitative",
    query: { type: "TestScore", where: { test: { eq: "gre" } } },
  },
  {
    id: "kth-submitted",
    source: LARGER,
    kind: "control",
    question: "Have I submitted the KTH application?",
    answers: [NOTE.kth],
    search: "KTH submitted",
    query: { type: "Application", where: { status: { eq: "submitted" } } },
  },
  {
    id: "passport-expiry",
    source: LARGER,
    kind: "control",
    question: "When does my passport expire?",
    answers: [NOTE.passport],
    search: "passport expires",
    query: { type: "IdDocument" },
  },
  {
    id: "merit-scholarship",
    source: LARGER,
    kind: "control",
    question: "How much of my tuition did the merit scholarship cover?",
    answers: [NOTE.meritScholarship],
    search: "merit scholarship tuition",
  },
  {
    id: "lindqvist",
    source: LARGER,
    kind: "control",
    question: "What did Prof Lindqvist teach?",
    answers: [NOTE.lindqvist],
    search: "Lindqvist",
    query: { type: "Person" },
  },
  {
    id: "olympiad",
    source: LARGER,
    kind: "control",
    question: "গণিত অলিম্পিয়াডে আমার ফলাফল কী ছিল?",
    answers: [NOTE.olympiad],
    search: "গণিত অলিম্পিয়াড",
  },
  {
    id: "sop",
    source: LARGER,
    kind: "control",
    question: "Where is my SOP for TUM?",
    answers: [NOTE.sop],
    search: "SOP TUM",
  },
  {
    id: "deans-list",
    source: LARGER,
    kind: "control",
    question: "Was I ever on the dean's list?",
    answers: [NOTE.deansList],
    search: "dean's list",
  },
  {
    id: "hackathon",
    source: LARGER,
    kind: "control",
    question: "Which hackathon did I win?",
    answers: [NOTE.hackathon],
    search: "hackathon",
  },
  {
    id: "teaching-assistant",
    source: LARGER,
    kind: "control",
    question: "Which course was I a teaching assistant for?",
    answers: [NOTE.ta],
    search: "teaching assistant",
  },
  {
    id: "visa-appointment",
    source: LARGER,
    kind: "control",
    question: "When is my visa appointment?",
    answers: [NOTE.visaPlan],
    search: "visa appointment",
  },
  {
    id: "okafor-letter",
    source: LARGER,
    kind: "control",
    question: "Has Dr Okafor sent his recommendation for TUM?",
    answers: [NOTE.okaforLetter],
    search: "Okafor recommendation TUM",
  },
  {
    id: "aurora-insurance",
    source: LARGER,
    kind: "control",
    question: "Does the Aurora scholarship include health insurance?",
    answers: [NOTE.auroraFaq],
    search: "Aurora health insurance",
  },
  {
    id: "aps",
    source: LARGER,
    kind: "control",
    question: "Do I need an APS certificate?",
    answers: [NOTE.tumLink, NOTE.application],
    search: "APS certificate",
  },
  {
    id: "rust",
    source: LARGER,
    kind: "control",
    question: "Have I written any Rust?",
    answers: [NOTE.minic],
    search: "Rust",
  },
  {
    id: "german-level",
    source: LARGER,
    kind: "partial",
    question: "What level is my German?",
    answers: [NOTE.german, NOTE.skills],
    search: "German level",
  },
  {
    id: "kth-decision",
    source: LARGER,
    kind: "partial",
    question: "When will KTH decide?",
    answers: [NOTE.kth],
    search: "KTH decision date",
  },
  {
    id: "thesis-grade",
    source: LARGER,
    kind: "partial",
    question: "What grade did my thesis get?",
    answers: [NOTE.thesis],
    search: "thesis grade",
  },
  {
    id: "residence-permit",
    source: AGENT_SEARCH,
    kind: "partial",
    question: "Is my German residence permit or visa in my record?",
    answers: [NOTE.visaPlan],
    search: "residence permit visa Germany",
  },
  {
    id: "transit-apps",
    source: LARGER,
    kind: "variant",
    question: "What paid work have I done on transit apps?",
    answers: [NOTE.freelance],
    search: "transit apps",
  },
  {
    id: "mentoring",
    source: LARGER,
    kind: "variant",
    question: "Have I done any mentoring?",
    answers: [NOTE.codeClub],
    search: "mentoring",
  },
  {
    id: "annotate",
    source: LARGER,
    kind: "variant",
    question: "How many sentences did I annotate?",
    answers: [NOTE.ra],
    search: "annotate sentences",
  },
  {
    id: "scholarships",
    source: LARGER,
    kind: "variant",
    question: "Which scholarships am I going for?",
    answers: [NOTE.aurora],
    search: "scholarships",
    query: { type: "Application", where: { kind: { eq: "scholarship" } } },
  },
  {
    id: "interviewing",
    source: LARGER,
    kind: "variant",
    question: "Am I interviewing anywhere?",
    answers: [NOTE.acmeJob],
    search: "interviewing",
    query: { type: "Application", where: { status: { eq: "interview" } } },
  },
  {
    id: "citations",
    source: LARGER,
    kind: "variant",
    question: "How many citations do I have?",
    answers: [NOTE.scholar],
    search: "citation",
  },
  {
    id: "proof-of-funds",
    source: LARGER,
    kind: "guard",
    question: "Do I have proof of funds for the visa?",
    answers: [NOTE.solvency],
    search: "proof of funds",
  },
  {
    id: "sponsor",
    source: LARGER,
    kind: "guard",
    question: "Who is my financial guarantor for the visa?",
    answers: [NOTE.salma],
    search: "financial guarantor",
  },
  {
    id: "coding-stack",
    source: LARGER,
    kind: "guard",
    question: "What can I code in?",
    answers: [NOTE.skills],
    search: "coding stack",
  },
  {
    id: "languages",
    source: LARGER,
    kind: "guard",
    question: "Which foreign languages do I speak?",
    answers: [NOTE.skills],
    search: "foreign tongues",
  },
  {
    id: "taught-kids",
    source: LARGER,
    kind: "guard",
    question: "Have I ever taught kids?",
    answers: [NOTE.codeClub],
    search: "taught kids",
  },
  {
    id: "high-school",
    source: LARGER,
    kind: "guard",
    question: "Where did I go to high school?",
    answers: [NOTE.hsc],
    search: "high school",
  },
  {
    id: "open-source",
    source: LARGER,
    kind: "guard",
    question: "Have I open-sourced anything?",
    answers: [NOTE.buskoi],
    search: "open source",
  },
  {
    id: "conference",
    source: LARGER,
    kind: "guard",
    question: "Have I presented at a conference?",
    answers: [NOTE.poster],
    search: "conference presentation",
  },
  {
    id: "abroad",
    source: LARGER,
    kind: "guard",
    question: "Have I studied abroad?",
    answers: [NOTE.exchange],
    search: "study abroad",
  },
  {
    id: "travel-document",
    source: LARGER,
    kind: "guard",
    question: "Which travel document do I hold?",
    answers: [NOTE.passport],
    search: "travel document",
  },
  {
    id: "olympiad-in-english",
    source: ACROSS,
    kind: "guard",
    question: "Did I win a prize in a maths competition?",
    answers: [NOTE.olympiad],
    search: "maths competition prize",
  },
  {
    id: "cgpa-in-bangla",
    source: ACROSS,
    kind: "guard",
    question: "আমার স্নাতক ডিগ্রির সিজিপিএ কত?",
    answers: [NOTE.bsc],
    search: "স্নাতক সিজিপিএ",
  },
  {
    id: "english-test-in-bangla",
    source: ACROSS,
    kind: "guard",
    question: "ইংরেজি ভাষার পরীক্ষায় আমার স্কোর কত?",
    answers: [NOTE.ielts2026],
    search: "ইংরেজি পরীক্ষার স্কোর",
  },
  {
    id: "cv-hobbies",
    source: UPLOADS,
    kind: "control",
    question: "What hobbies did I put on my old CV?",
    answers: ["file:cv-2024.pdf"],
    search: "hobbies CV",
  },
  {
    id: "birdwatcher",
    source: UPLOADS,
    kind: "variant",
    question: "Am I a birdwatcher?",
    answers: ["file:cv-2024.pdf"],
    search: "birdwatcher",
  },
  {
    id: "weekend-tutoring",
    source: UPLOADS,
    kind: "partial",
    question: "Did I have a weekend tutoring job at a library?",
    answers: ["file:cv-2024.pdf"],
    search: "weekend tutoring job library",
  },
  {
    id: "free-time",
    source: UPLOADS,
    kind: "guard",
    question: "What do I do in my free time?",
    answers: ["file:cv-2024.pdf"],
    search: "pastimes leisure",
  },
];

export interface Retrieved {
  readonly case: string;
  readonly route: Route;
  readonly mode: "hybrid" | "keyword";
  readonly paths: ReadonlyArray<string>;
  readonly chars: number;
}

export function callFor(c: Case, route: Route, limit: number | "default" = K) {
  const at = limit === "default" ? {} : { limit };
  if (route === "query") return c.query && { name: route, args: { ...at, ...c.query } };
  if (route === "search") return { name: route, args: { text: c.search, ...at }, words: c.search };
  return { name: route, args: { mode: "context", question: c.question, ...at }, words: c.question };
}

export function retrieve(
  sql: Sql,
  reader: Connection,
  c: Case,
  route: Route,
  embedding?: Pick<ToolContext, "vector" | "model" | "whole" | "passages" | "offline">,
  limit: number | "default" = K,
): Retrieved | undefined {
  const made = callFor(c, route, limit);
  if (!made) return undefined;
  const answer = callTool(sql, made.name, made.args, {
    actor: `connection:${reader.id}`,
    connection: reader,
    now: Date.now(),
    ...embedding,
  });
  if (!answer.ok) throw new Error(`${c.id} ${route}: ${answer.error}`);
  const { value } = answer;
  const mode = "mode" in value && value.mode === "hybrid" ? "hybrid" : "keyword";
  const items =
    "rows" in value
      ? value.rows
      : "hits" in value
        ? [...value.hits, ...value.related]
        : "notes" in value
          ? [...value.notes, ...value.pages, ...value.linked]
          : [];
  const paths = items.flatMap((item) =>
    "file" in item ? `file:${getFile(sql, item.file)?.name ?? item.file}` : (item.path ?? []),
  );
  return { case: c.id, route, mode, paths, chars: JSON.stringify(value).length };
}

export function score(answers: ReadonlyArray<string>, paths: ReadonlyArray<string>) {
  const top = [...new Set(paths)].slice(0, K);
  const wanted = new Set(answers);
  return { found: top.filter((id) => wanted.has(id)).length, of: wanted.size, cited: top.length };
}

export function measure(cases: ReadonlyArray<Case>, retrieved: ReadonlyArray<Retrieved>, route: Route) {
  const scores = retrieved.flatMap((r) => {
    const c = cases.find((each) => each.id === r.case);
    return r.route === route && c ? [score(c.answers, r.paths)] : [];
  });
  const sum = (key: keyof ReturnType<typeof score>) => scores.reduce((total, s) => total + s[key], 0);
  return {
    route,
    cases: scores.length,
    found: sum("found"),
    of: sum("of"),
    cited: sum("cited"),
  };
}

export type Measured = ReturnType<typeof measure>;

export function whole(cases: ReadonlyArray<Case>, retrieved: ReadonlyArray<Retrieved>, route: Route) {
  const scores = retrieved.flatMap((r) => {
    const c = cases.find((each) => each.id === r.case);
    if (r.route !== route || !c) return [];
    const shown = new Set(r.paths);
    return [
      {
        found: c.answers.filter((path) => shown.has(path)).length,
        of: c.answers.length,
        shown: shown.size,
        chars: r.chars,
      },
    ];
  });
  const sum = (key: "found" | "of" | "shown" | "chars") => scores.reduce((total, s) => total + s[key], 0);
  return {
    route,
    cases: scores.length,
    found: sum("found"),
    of: sum("of"),
    shown: sum("shown"),
    chars: sum("chars"),
  };
}

const KINDS = ["control", "partial", "variant", "guard"] as const satisfies ReadonlyArray<Case["kind"]>;

export const byKind = (cases: ReadonlyArray<Case>, retrieved: ReadonlyArray<Retrieved>, route: Route) => ({
  all: measure(cases, retrieved, route),
  kinds: KINDS.map((kind) => ({
    kind,
    ...measure(
      cases.filter((c) => c.kind === kind),
      retrieved,
      route,
    ),
  })),
});

const HELD = { partial: 0.66, searchGuards: 0.7, searchPrecision: 0.09 } as const;

export function gates(
  cases: ReadonlyArray<Case>,
  retrieved: ReadonlyArray<Retrieved>,
  run: Run,
  asSent: ReadonlyArray<Retrieved> = [],
): Array<Gate> {
  const held = (route: Route, label: string, keep: (c: Case) => boolean, floor: number = FLOORS.recall) => {
    const m = measure(cases.filter(keep), retrieved, route);
    return atLeast(`Recall@8, ${route}${label} (${run})`, floor, m.found, m.of);
  };
  const searchable = (c: Case) => run !== "local" || c.source !== UPLOADS;
  const worded = (c: Case) => searchable(c) && (c.kind === "control" || c.kind === "variant");
  const partial = (c: Case) => searchable(c) && c.kind === "partial";
  const guard = (c: Case) => c.kind === "guard";
  const keywordGates = (["search", "ask"] as const).flatMap((route) => [
    held(route, ", the words in a note", worded),
    held(route, ", some of the words", partial, HELD.partial),
  ]);
  return [
    held("query", "", () => true),
    ...(run === "keyword"
      ? keywordGates
      : run === "local"
        ? [
            ...keywordGates,
            held("search", ", paraphrases", guard, HELD.searchGuards),
            held("ask", ", paraphrases", guard, HELD.searchGuards),
          ]
        : [
            held("search", ", all but paraphrases", (c) => !guard(c)),
            held("search", ", paraphrases", guard, HELD.searchGuards),
            held("ask", "", () => true),
            ...(asSent.length > 0 ? sentGates(cases, asSent) : []),
          ]),
  ];
}

function sentGates(cases: ReadonlyArray<Case>, asSent: ReadonlyArray<Retrieved>): Array<Gate> {
  const s = whole(cases, asSent, "search");
  return [
    atLeast("As sent, search: answers shown (hybrid)", FLOORS.recall, s.found, s.of),
    atLeast("As sent, search: shown notes that answer (hybrid)", HELD.searchPrecision, s.found, s.shown),
  ];
}

export type Run = "keyword" | "hybrid" | "local";

export const modeOf = (run: Run): Retrieved["mode"] => (run === "keyword" ? "keyword" : "hybrid");

export const uploadCases = (cases: ReadonlyArray<Case>) => cases.filter((c) => c.source === UPLOADS);

export function replay(cases: ReadonlyArray<Case>, results: ReadonlyArray<Retrieved>) {
  const notes = cases.filter((c) => c.source !== UPLOADS);
  const uploads = uploadCases(cases);
  function compare(group: ReadonlyArray<Case>, supplied: boolean) {
    let found = 0,
      of = 0,
      complete = 0,
      chars = 0,
      queries = 0;
    for (const c of group) {
      const route = supplied && c.query ? "query" : "search";
      const row = results.find((r) => r.case === c.id && r.route === route);
      if (!row) throw new Error(`Missing ${route} for ${c.id}`);
      const hit = score(c.answers, row.paths);
      found += hit.found;
      of += hit.of;
      if (hit.found === hit.of) complete++;
      if (route === "query") queries++;
      chars += row.chars;
    }
    return { queries, searches: group.length - queries, found, of, complete, questions: group.length, chars };
  }
  return { search: compare(notes, false), supplied: compare(notes, true), uploads: compare(uploads, false) };
}
