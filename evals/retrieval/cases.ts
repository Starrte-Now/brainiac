// The retrieval eval's golden questions over the fixture student's record as it is after a year of use (fixtures/nadia
// and ./record), each naming the notes that answer it, and its scorers: recall@8 and citation precision, per route. No
// model takes part, so every verdict is exact and the same on every run.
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
import type { Connection, Extracted, Sql, ToolContext } from "../../packages/base/src/index.ts";
import { atLeast, FLOORS } from "../shared/gates.ts";
import type { Gate } from "../shared/gates.ts";

/**
 * More of the fixture student's notes, for `fixtureRecord`: with them the record holds some 50 notes, several near
 * each answer (two IELTS sittings and a GRE, four roles, three applications), so the first 8 are a real cut. On the
 * fixture's ten notes alone, any ranking shows eight of them.
 */
export const RECORD = join(import.meta.dirname, "record");

/** The record's notes by path: the fixture student's (fixtures/nadia), then the eval's own (./record). */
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

/** How many of a route's results count: an `ask` context holds 8 notes by default. */
export const K = 8;

export interface Case {
  readonly id: string;
  readonly source: string;
  /**
   * How the words an agent searches for relate to the notes that answer. `control`: one answering note holds every
   * word. `partial`: the answering notes hold some of the words. `variant`: they hold a word in another form
   * ("mentoring" for "mentor"). `guard`: a paraphrase that shares no word, so only meaning finds it.
   */
  readonly kind: "control" | "partial" | "variant" | "guard";
  /** The person's words, as `ask` context takes them. */
  readonly question: string;
  /** The paths of the notes that answer it. */
  readonly answers: ReadonlyArray<string>;
  /** The words an agent would `search` for. */
  readonly search: string;
  /** The `query` an agent would send, where fields can ask it. */
  readonly query?: Readonly<Record<string, unknown>>;
}

/** The first golden set, over the fixture's ten notes. */
const FIRST = "#151";
/** The cases the larger record (./record) made possible: on ten notes, eight are in every answer. */
const LARGER = "the larger record";
/** What a real agent typed into `search` on a test vault (2 December 2026), where no note held all four words. */
const AGENT_SEARCH = "an agent's own search";
/**
 * A list question real agents asked in past eval runs, whose `ask` came back without one of the answers: notes of
 * other types holding the question's words (a Person's `role:`) took their places (December 2026).
 */
const AGENT_RUNS = "agents' list questions in past runs";
/** A question in one language about a note in another: the person writes Bangla and English, and so do their notes. */
const ACROSS = "the record's two languages";
/** Files the person uploaded: an old CV with a headshot, whose printed text is searched, and a scan, whose isn't. */
const UPLOADS = "the record's uploads";

/**
 * The fixture student's uploads, as `toMarkdown` and the checks would leave them, by the name the person gave each.
 * A hit on one of their pages counts as `file:<name>`. The CV shows a headshot beside its text (`more`); the scan
 * is a picture of a certificate whose scanning software laid its own reading under it, so it comes without pages.
 */
export const FILES: ReadonlyArray<{
  readonly name: string;
  readonly kind: string;
  readonly read: Extracted;
}> = [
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

/** Uploads `FILES` into the record as the person, each with its kind, and installs what its file job read. */
export function addFiles(sql: Sql, now: number) {
  const key = dataKey(sql, { current: "the eval's vault key", previous: undefined });
  const person = { actor: "human", now };
  for (const { name, kind, read } of FILES) {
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

/** What one route returned for one case: the notes' paths, best first, as the agent sees them. */
export interface Retrieved {
  readonly case: string;
  readonly route: Route;
  readonly mode: "hybrid" | "keyword";
  readonly paths: ReadonlyArray<string>;
  /** How long the answer is as JSON, which is what an agent pays for in tokens (about four characters each). */
  readonly chars: number;
}

/**
 * The call `route` makes for `c`, if it can ask it, and the words the cloud embeds for it (`questionOf`). `limit`
 * is `K` for recall@8, or `"default"` for the call as an agent sends it, at the tool's own default.
 */
export function callFor(c: Case, route: Route, limit: number | "default" = K) {
  const at = limit === "default" ? {} : { limit };
  if (route === "query") return c.query && { name: route, args: { ...at, ...c.query } };
  if (route === "search") return { name: route, args: { text: c.search, ...at }, words: c.search };
  return { name: route, args: { mode: "context", question: c.question, ...at }, words: c.question };
}

/** The notes' paths in `value[key]`, and each file page as `file:<the person's name for it>`. */
const pathsAt = (sql: Sql, value: Record<string, unknown>, key: string) => {
  const list = value[key];
  return Array.isArray(list)
    ? list.flatMap(
        (item: { path?: string; file?: string }) =>
          item.path ?? (item.file === undefined ? [] : `file:${getFile(sql, item.file)?.name ?? item.file}`),
      )
    : [];
};

/**
 * An ask context's paths in the order search ranked them: the notes it found (me.md first), then the file pages it
 * found, which were among the same hits, then the notes linked to them.
 */
function askPaths(sql: Sql, value: Record<string, unknown>) {
  return [...pathsAt(sql, value, "notes"), ...pathsAt(sql, value, "pages"), ...pathsAt(sql, value, "linked")];
}

/**
 * Asks `c` through `route` as `reader`, given the question's embedding (and the model that made it) on a hybrid or
 * local run. The paths are what the answer shows, best first: query's rows; search's hits, then the notes related
 * to them; the notes of an ask context.
 */
export function retrieve(
  sql: Sql,
  reader: Connection,
  c: Case,
  route: Route,
  embedding?: Pick<ToolContext, "vector" | "model" | "whole">,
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
  const value = answer.value as Record<string, unknown>;
  const mode = value["mode"] === "hybrid" ? "hybrid" : "keyword";
  const paths =
    route === "query"
      ? pathsAt(sql, value, "rows")
      : route === "search"
        ? [...pathsAt(sql, value, "hits"), ...pathsAt(sql, value, "related")]
        : askPaths(sql, value);
  return { case: c.id, route, mode, paths, chars: JSON.stringify(value).length };
}

/**
 * How many answering notes are in the first `K` of `paths` (`found`, of `of`), and how many notes those first `K`
 * hold (`cited`): an answer may cite any of them, so `found / cited` is its citation precision.
 */
export function score(answers: ReadonlyArray<string>, paths: ReadonlyArray<string>) {
  const top = [...new Set(paths)].slice(0, K);
  const wanted = new Set(answers);
  return { found: top.filter((id) => wanted.has(id)).length, of: wanted.size, cited: top.length };
}

/** Recall@8 and citation precision for one route over the cases it ran. */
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

/**
 * A route called as an agent calls it, at the tool's default limit, scored on everything it shows: `found` of
 * `of` answering notes anywhere in it, and `shown` notes in all. `found / shown` is its precision, the share of
 * what the agent reads that answers; the rest is noise it has to read past.
 */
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

/** Recall@8 for one route, over all its cases and over each kind of them. */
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

/**
 * Where two cohorts stood when they were first measured, less two answers each: floors that hold what search gained,
 * not a bar it was built to. Keyword-only, 10 of the 12 answers of `partial` cases; hybrid `search`, 19 of 24 of
 * `guard` cases.
 */
const HELD = { partial: 0.66, searchGuards: 0.7, searchPrecision: 0.09 } as const;

/**
 * The gates a run is held to (docs/internals/10_quality-bar.md). At the quality bar's floor for recall@8:
 * - `query` finds every answer it can ask for, in either mode: fields need no index.
 * - Keyword-only: `search` and `ask` find every `control` and `variant`, whose words a note holds, as written or in
 *   another form. Offline only `search` answers, so its `ask` row is the cloud's before a record is embedded.
 * - Hybrid: `ask` finds every kind, since it embeds the person's whole question. `search` finds every kind but
 *   `guard`: two bare words that the notes don't hold carry too little meaning for the embedding to rank by, so a
 *   paraphrase is gated where the person's own words go.
 *
 * And at `HELD`, so a change can't lose them unseen: keyword-only, the `partial` cases, where no note holds all
 * the words; hybrid, `search` on `guard` cases.
 *
 * Local (`--local`): `search` ranks with the laptop's own model, as a laptop answers offline once its notes are
 * embedded, and `ask` stays a keyword comparator. Upload cases are gated by keywords in the keyword run.
 * The local keyword gates count reachable notes. The paraphrase gate keeps the shared set: 20 of 28 answers.
 */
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
        ? [...keywordGates, held("search", ", paraphrases", guard, HELD.searchGuards)]
        : [
            held("search", ", all but paraphrases", (c) => !guard(c)),
            held("search", ", paraphrases", guard, HELD.searchGuards),
            held("ask", "", () => true),
            // Only a run that sent the calls as an agent does measured them.
            ...(asSent.length > 0 ? sentGates(cases, asSent) : []),
          ]),
  ];
}

/**
 * Hybrid `search` as an agent sends it, at the tool's default limit: it still finds the answers, and what it shows
 * is mostly not padding. Precision is held where the floor on meaning (`NEAR_Z` in search.ts) first measured it,
 * 0.11, less a margin; `main` before it showed 0.05, the nearest of every note in the record.
 */
function sentGates(cases: ReadonlyArray<Case>, asSent: ReadonlyArray<Retrieved>): Array<Gate> {
  const s = whole(cases, asSent, "search");
  return [
    atLeast("As sent, search: answers shown (hybrid)", FLOORS.recall, s.found, s.of),
    atLeast("As sent, search: shown notes that answer (hybrid)", HELD.searchPrecision, s.found, s.shown),
  ];
}

/** How a run ranks: words alone, the cloud's model too (`--hybrid`), or the laptop's own (`--local`). */
export type Run = "keyword" | "hybrid" | "local";

/** The mode a route answers in on a run: offline, `ask` refuses, so a local run asks it keyword-only. */
export const modeOf = (run: Run, route: Route): Retrieved["mode"] =>
  run === "keyword" || (run === "local" && route === "ask") ? "keyword" : "hybrid";

/** Paired replay only. Neither the query nor the choice to use it comes from a live model. */
export function replay(cases: ReadonlyArray<Case>, results: ReadonlyArray<Retrieved>) {
  const notes = cases.filter((c) => c.source !== UPLOADS);
  const uploads = cases.filter((c) => c.source === UPLOADS);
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
