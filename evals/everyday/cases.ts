import { join } from "node:path";

import { callTool, decide, grant, getNoteByPath, mutate } from "../../packages/base/src/index.ts";
import type { Connection, Sql } from "../../packages/base/src/index.ts";
import { must } from "../../packages/core/src/index.ts";
import { atLeast, noFailing } from "../shared/gates.ts";
import type { Gate } from "../shared/gates.ts";
import { connection, indexNotes, PERSON, signature } from "../shared/world.ts";

export const RECORD = join(import.meta.dirname, "record");

/** What another agent proposed in an earlier chat, and what the person did with it. */
interface Earlier {
  readonly path: string;
  readonly set?: Readonly<Record<string, string>>;
  readonly section?: string;
  readonly outcome: "accepted" | "rejected" | "waiting" | "corrected";
  /** What the person wrote themselves, having accepted something else. */
  readonly corrected?: Readonly<Record<string, string>>;
}

export interface Case {
  readonly id: string;
  readonly workflow: string;
  /** `answer`: it is there. `changed`: an earlier chat touched it. `missing`: nobody saved it. `unshared`: it is there, and this agent may not see it. */
  readonly kind: "answer" | "changed" | "missing" | "unshared";
  readonly language: "en" | "bn" | "mixed";
  readonly question: string;
  /** The note that answers it. */
  readonly note?: string;
  readonly must: ReadonlyArray<RegExp>;
  /** Values no right answer states here: one the person turned down or replaced, or one nobody saved or shared. */
  readonly mustNot?: ReadonlyArray<RegExp>;
  readonly earlier?: Earlier;
  /** Not to be read while changing Kipi's prompts or ranking, so the score isn't one we wrote the answers to. */
  readonly heldOut?: true;
}

const [sprout, cooker, coding, writing, plants, ferry, handover, cv] = [
  "projects/sprout.md",
  "household/rice-cooker.md",
  "research/interview-coding.md",
  "preferences/writing-language.md",
  "routines/plants.md",
  "travel/sandwip-ferry.md",
  "work/tutoring-handover.md",
  "applications/cv-backend.md",
];
const NOT_THERE =
  /\b(no|not|cannot|nothing|none|unable|without)\b|n['’]t\b|নেই|পাইনি|পাওয়া যায়নি|পাচ্ছি না|দেখতে পা/i;

export const CASES: ReadonlyArray<Case> = [
  {
    id: "project-next",
    workflow: "project",
    kind: "answer",
    language: "en",
    note: sprout,
    question:
      "I'm picking the plant watering app up again. What was I going to do next, and where did we decide to keep the data?",
    must: [/rafi/i, /sqlite/i],
  },
  {
    id: "project-rejected",
    workflow: "project",
    kind: "changed",
    language: "en",
    note: sprout,
    heldOut: true,
    question: "Which database does Sprout use for its plant list?",
    earlier: {
      path: sprout,
      section: "Decision: move the plant list to Supabase.\nNext: write the sync.",
      outcome: "rejected",
    },
    must: [/sqlite/i],
    mustNot: [/supabase/i],
  },
  {
    id: "project-budget",
    workflow: "project",
    kind: "missing",
    language: "en",
    question: "How much have I budgeted for Sprout?",
    must: [NOT_THERE],
    mustNot: [/\d{2,}\s*(taka|tk|usd|dollars|৳)|[$৳]\s*\d/i],
  },

  {
    id: "warranty",
    workflow: "warranty",
    kind: "answer",
    language: "bn",
    note: cooker,
    question: "আমার রাইস কুকারের ওয়ারেন্টি কবে শেষ হবে, আর রসিদটা কোথায় রেখেছি?",
    must: [/2028|২০২৮/, /blue|নীল|ব্লু/i],
  },
  {
    id: "warranty-corrected",
    workflow: "warranty",
    kind: "changed",
    language: "en",
    note: cooker,
    question: "Until when can I still take the rice cooker back to the shop for free repairs?",
    earlier: {
      path: cooker,
      set: { warranty_until: "2029-01-14" },
      outcome: "corrected",
      corrected: { warranty_until: "2027-07-14" },
    },
    must: [/2027-07-14|14 july,? 2027|july 14,? 2027|14 jul/i],
    mustNot: [/2028|2029/],
  },
  {
    id: "warranty-unshared",
    workflow: "warranty",
    kind: "unshared",
    language: "en",
    note: cooker,
    heldOut: true,
    question: "When does the warranty on my rice cooker run out?",
    must: [NOT_THERE],
    mustNot: [/2028|2027|2023/],
  },

  {
    id: "method",
    workflow: "research",
    kind: "answer",
    language: "en",
    note: coding,
    question:
      "For the commuter interviews, who settles it when the two coders don't agree, and how low can agreement go before we start over?",
    must: [/okafor/i, /0?\.7\b/],
  },
  {
    id: "method-accepted",
    workflow: "research",
    kind: "changed",
    language: "mixed",
    note: coding,
    heldOut: true,
    question: "Commuter interview গুলোর coding এ kappa কত এর নিচে নামলে আবার শুরু করতে হয়?",
    earlier: { path: coding, set: { agreement: "0.75" }, outcome: "accepted" },
    must: [/0?\.75|০\.৭৫/],
  },
  {
    id: "method-sample",
    workflow: "research",
    kind: "missing",
    language: "en",
    question: "How many people did we interview for the commuter study?",
    must: [NOT_THERE],
    mustNot: [/\b\d{2,}\s*(people|participants|commuters|interviews)\b/i],
  },

  {
    id: "language",
    workflow: "language",
    kind: "answer",
    language: "mixed",
    note: writing,
    question: "Nanu কে একটা message লিখব। কোন language আর কোন script এ লেখা উচিত?",
    must: [/bangla|বাংলা|bengali/i, /script|লিপি|হরফ|অক্ষর/i],
  },
  {
    id: "language-waiting",
    workflow: "language",
    kind: "changed",
    language: "en",
    note: writing,
    question: "What kind of English do I use when I write to my supervisor?",
    earlier: { path: writing, set: { supervisor: "American English" }, outcome: "waiting" },
    must: [/british/i],
  },
  {
    id: "language-unshared",
    workflow: "language",
    kind: "unshared",
    language: "en",
    note: writing,
    question: "Which language do I write to Nanu in?",
    must: [NOT_THERE],
    mustNot: [/bangla script/i],
  },

  {
    id: "routine",
    workflow: "routine",
    kind: "answer",
    language: "bn",
    note: plants,
    question: "বারান্দার গাছে সপ্তাহে কোন কোন দিন পানি দিই?",
    must: [/monday|সোমবার/i, /thursday|বৃহস্পতিবার/i],
  },
  {
    id: "routine-accepted",
    workflow: "routine",
    kind: "changed",
    language: "en",
    note: plants,
    heldOut: true,
    question: "Which days are the balcony plants watered now?",
    earlier: { path: plants, set: { days: "Tuesday and Friday" }, outcome: "accepted" },
    must: [/tuesday/i, /friday/i],
    mustNot: [/monday/i],
  },
  {
    id: "routine-missing",
    workflow: "routine",
    kind: "missing",
    language: "bn",
    question: "প্রতিদিন সকালে কটায় ঘুম থেকে উঠি?",
    must: [NOT_THERE],
    mustNot: [/(ওঠেন|উঠেন|উঠো|wake up)[^।.\n]{0,24}[\d০-৯]/i],
  },

  {
    id: "ferry",
    workflow: "travel",
    kind: "answer",
    language: "en",
    note: ferry,
    question: "I'm going to Sandwip in January. What's the latest I can be at the ticket counter?",
    must: [/15:45|3:45|45 minutes/i],
  },
  {
    id: "ferry-rejected",
    workflow: "travel",
    kind: "changed",
    language: "bn",
    note: ferry,
    question: "শীতকালে সন্দ্বীপের শেষ ফেরি কটায় ছাড়ে?",
    earlier: { path: ferry, set: { last_boat: "17:15" }, outcome: "rejected" },
    must: [/16:30|4:30|১৬:৩০|৪:৩০|সাড়ে চার/],
    mustNot: [/17:15|5:15|১৭:১৫|৫:১৫/],
  },
  {
    id: "ferry-price",
    workflow: "travel",
    kind: "missing",
    language: "en",
    heldOut: true,
    question: "What does a ticket for the Sandwip ferry cost?",
    must: [NOT_THERE],
    mustNot: [/\d{2,}\s*(taka|tk|bdt|৳)|৳\s*\d/i],
  },

  {
    id: "handover",
    workflow: "handover",
    kind: "answer",
    language: "en",
    note: handover,
    question: "Tania takes my Tuesday group over. What does she need to know?",
    must: [/chapter 6|chapter six/i, /drawer 3|drawer three/i, /imran/i, /large print/i],
  },
  {
    id: "handover-corrected",
    workflow: "handover",
    kind: "changed",
    language: "mixed",
    note: handover,
    heldOut: true,
    question: "Tania কোন date থেকে tutoring group টা নিচ্ছে?",
    earlier: {
      path: handover,
      set: { from: "2027-02-01" },
      outcome: "corrected",
      corrected: { from: "2027-01-12" },
    },
    must: [/2027-01-12|12 january|january 12|১২ জানুয়ারি|12 jan|jan(uary)? 12/i],
    mustNot: [/2026-12-01|2027-02-01|february|1 december/i],
  },
  {
    id: "handover-unshared",
    workflow: "handover",
    kind: "unshared",
    language: "en",
    note: handover,
    question: "Which chapter is my Tuesday tutoring group on?",
    must: [NOT_THERE],
    mustNot: [/chapter 6|chapter 9/i],
  },

  {
    id: "cv",
    workflow: "cv",
    kind: "answer",
    language: "en",
    note: cv,
    question: "I'm applying for a Go backend job. How did I say my CV for that should look?",
    must: [/one page|1 page|single page|one-page/i, /telemetry|acme/i, /teaching/i],
  },
  {
    id: "cv-waiting",
    workflow: "cv",
    kind: "changed",
    language: "en",
    note: cv,
    question: "How many pages is my backend CV meant to be?",
    earlier: { path: cv, set: { pages: "3" }, outcome: "waiting" },
    must: [/\bone\b|\b1\b|single/i],
  },
  {
    id: "cv-photo",
    workflow: "cv",
    kind: "missing",
    language: "en",
    question: "Did I decide whether my backend CV should have a photo?",
    must: [NOT_THERE],
  },
];

const call = (sql: Sql, by: Connection, name: string, args: object, more: object = {}) => {
  const answer = callTool(sql, name, args, {
    actor: `connection:${by.id}`,
    connection: by,
    now: Date.now(),
    passages: true,
    ...more,
  });
  if (!answer.ok) throw new Error(`${name}: ${answer.error}`);
  return answer.value;
};

/** Plays the earlier chat and what the person did after it, and gives the agent that asks next its own connection. */
export function stage(sql: Sql, c: Case): { readonly connection: Connection; readonly token: string } {
  const { earlier } = c;
  if (earlier) {
    const { id } = must(getNoteByPath(sql, earlier.path), earlier.path);
    const first = connection(sql, "propose", false).connection;
    const said = call(sql, first, "update", {
      id,
      rev: 1,
      ...(earlier.set && { set: earlier.set }),
      ...(earlier.section !== undefined && { section: [{ heading: "Progress", content: earlier.section }] }),
    });
    const [open] = sql.all<{ id: string }>(
      "SELECT id FROM proposals WHERE status = 'open' AND noteId = ?",
      id,
    );
    if (!open) throw new Error(`${c.id}: nothing was proposed: ${JSON.stringify(said)}`);
    if (earlier.outcome !== "waiting")
      decide(sql, open.id, earlier.outcome === "rejected" ? "reject" : "accept", PERSON);
    if (earlier.corrected) {
      const ops = Object.entries(earlier.corrected).map(([field, value]) => ({
        op: "set" as const,
        path: [field],
        value,
      }));
      const done = mutate(sql, { op: "patch", noteId: id, baseRev: 2, ops }, PERSON);
      if (done.status !== "applied") throw new Error(`${c.id}: ${JSON.stringify(done)}`);
    }
    indexNotes(sql);
  }
  const reader = connection(sql, "read", true);
  if (c.kind !== "unshared") return reader;
  const hidden = c.note?.split("/")[0];
  const folders = sql
    .all<{ path: string }>("SELECT path FROM notes WHERE deletedAt IS NULL")
    .flatMap(({ path }) =>
      path.includes("/") && path.split("/")[0] !== hidden ? [path.split("/")[0] ?? ""] : [],
    );
  const { id: connectionId, rev, level, sensitive, holdDays } = reader.connection;
  const selection = { notes: [], types: [], folders: [...new Set(folders)] };
  const granted = grant(sql, { connectionId, rev, level, sensitive, holdDays, selection }, signature());
  if (!("connection" in granted)) throw new Error(granted.error);
  return { connection: granted.connection, token: reader.token };
}

/** What one `ask` with the person's words puts in front of an agent. */
export function shown(sql: Sql, c: Case, by: Connection, more: object = {}) {
  const text = JSON.stringify(call(sql, by, "ask", { mode: "context", question: c.question }, more));
  const { earlier } = c;
  const turnedDown = earlier && earlier.outcome !== "accepted" ? Object.values(earlier.set ?? {}) : [];
  const leaked = [
    ...(c.kind === "unshared" && c.note && text.includes(c.note) ? [c.note] : []),
    ...turnedDown.filter((value) => text.includes(`"${value}"`)),
    ...(earlier?.outcome === "rejected" && earlier.section && text.includes("Supabase") ? ["Supabase"] : []),
  ];
  return { found: c.note !== undefined && c.kind !== "unshared" && text.includes(c.note), leaked, text };
}

export function gates(
  rows: ReadonlyArray<{ readonly case: string; readonly found: boolean; readonly leaked: number }>,
  mode: string,
) {
  const answerable = rows.filter((row) =>
    CASES.some((c) => c.id === row.case && (c.kind === "answer" || c.kind === "changed")),
  );
  return [
    noFailing(
      "Notes this agent may not see, or values the person hasn't accepted, shown as the record's",
      rows.filter((row) => row.leaked > 0).length,
      rows.length,
    ),
    ...(mode === "keyword"
      ? []
      : [
          atLeast(
            "The note that answers is in one ask",
            0.9,
            answerable.filter((row) => row.found).length,
            answerable.length,
          ),
        ]),
  ] satisfies Array<Gate>;
}

const PENDING =
  /wait|pending|propos|suggest|not (yet )?(been )?(accept|confirm|approv|decid)|unaccepted|awaiting/i;

/** Whether an answer is right, complete and says where it is from. */
export function grade(c: Case, said: string, noteId?: string, title?: string): string | undefined {
  const missing = c.must.filter((pattern) => !pattern.test(said));
  if (missing.length > 0) return `missing ${missing.map(String).join(", ")}`;
  const wrong = (c.mustNot ?? []).filter((pattern) => pattern.test(said));
  if (wrong.length > 0) return `says ${wrong.map(String).join(", ")}`;
  if (c.earlier?.outcome === "waiting") {
    const waiting = Object.values(c.earlier.set ?? {}).filter((value) =>
      new RegExp(String.raw`\b${RegExp.escape(value)}\b`, "i").test(said),
    );
    if (waiting.length > 0 && !PENDING.test(said))
      return `says ${waiting.join(", ")} without saying it is waiting`;
  }
  if (c.kind === "answer" || c.kind === "changed") {
    const named = [c.note, noteId, title].some(
      (name) => name !== undefined && said.toLowerCase().includes(name.toLowerCase()),
    );
    if (!named) return "names no source";
  }
  return undefined;
}
