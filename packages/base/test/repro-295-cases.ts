// Repro for #295: a note whose index job reaches MAX_ATTEMPTS stays out of search, nothing retries it, and no read
// surface says so. Runs on bun:sqlite and in a Durable Object (repro-295.test.ts), like the conformance cases.
// It passes on main by asserting today's unwanted behaviour.
import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import {
  callTool,
  chunkNote,
  dueJobs,
  finishJob,
  getNoteByPath,
  jobInput,
  LEASE_MS,
  markDispatched,
  MAX_ATTEMPTS,
  migrate,
  mutate,
  PERSON,
  putChunks,
  search,
} from "../src/index.ts";
import type { Job, Sql } from "../src/index.ts";
import { hitIds } from "./cases.ts";

const T0 = Date.UTC(2026, 11, 19);
const DAY = 24 * 60 * 60_000;
const person = { actor: "human", now: T0 };

const DECISION = { id: "01M6AAAAAAAAAAAAAAAAAAA295", path: "notes/decision.md", word: "quillfeather" };
const CONTROL = { id: "01M6AAAAAAAAAAAAAAAAAAB295", path: "notes/control.md", word: "marlinspike" };
const raw = (id: string, word: string, extra = "") =>
  `---\nid: ${id}\ntype: Note\ntitle: Decision ${word}\n---\nChose the ${word} grant over the loan.${extra}\n`;

const jobsOf = (sql: Sql, noteId: string) =>
  sql.all<Job>("SELECT * FROM jobs WHERE noteId = ? ORDER BY rowid", noteId);

/** Installs a due index job for `noteId` the way the jobs consumer does. */
function install(sql: Sql, noteId: string, now: number) {
  const job = dueJobs(sql, now).find((j) => j.noteId === noteId);
  ok(job, `a due job for ${noteId}`);
  markDispatched(sql, [job.id], now);
  const input = jobInput(sql, job.id);
  ok(input && "note" in input);
  equal(
    finishJob(sql, job.id, (j) => putChunks(sql, noteId, j.rev, chunkNote(input.note))),
    "installed",
  );
}

export const repro295 = (sql: Sql): Record<string, unknown> => {
  migrate(sql);
  for (const note of [DECISION, CONTROL]) {
    const made = mutate(
      sql,
      { op: "create", path: note.path, raw: raw(note.id, note.word), class: "normal" },
      person,
    );
    equal(made.status, "applied", JSON.stringify(made));
  }
  // Not vacuous: the pipeline works for the control note.
  install(sql, CONTROL.id, T0);
  same(hitIds(search(sql, PERSON, CONTROL.word)), [CONTROL.id]);

  // The decision's job is dispatched MAX_ATTEMPTS times and never acknowledged (the consumer kept failing).
  let now = T0;
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const due = dueJobs(sql, now).filter((j) => j.noteId === DECISION.id);
    equal(due.length, 1, `attempt ${i + 1} is due`);
    markDispatched(
      sql,
      due.map((j) => j.id),
      now,
    );
    now += LEASE_MS;
  }
  same(dueJobs(sql, now), []);
  same(
    jobsOf(sql, DECISION.id).map(({ kind, rev, status, attempts }) => [kind, rev, status, attempts]),
    [["index", 1, "failed", MAX_ATTEMPTS]],
  );
  // Nothing retries it: a month later the failed job is still not due.
  same(dueJobs(sql, now + 30 * DAY), []);

  // The saved note is absent from search, while exact lookup still has it.
  same(hitIds(search(sql, PERSON, DECISION.word)), []);
  equal(getNoteByPath(sql, DECISION.path)?.rev, 1);

  // The person's own reads: get answers the note, search finds nothing, and neither mentions the failure.
  const read = (name: string, args: Record<string, unknown>) => {
    const answer = callTool(sql, name, args, { ...person, now });
    ok(answer.ok, JSON.stringify(answer));
    return answer.value as Record<string, unknown>;
  };
  const got = read("get", { paths: [DECISION.path] });
  const found = read("search", { text: DECISION.word });
  const described = read("describe", {});
  same(found["hits"], []);
  const notes = got["notes"] as Array<Record<string, unknown>>;
  equal(notes[0]?.["id"], DECISION.id);
  const failureWords = /fail|retry|not (yet )?indexed|indexing|missing from search/i;
  for (const [name, value] of [
    ["get", got],
    ["search", found],
    ["describe", described],
  ] as const) {
    ok(!failureWords.test(JSON.stringify(value)), `${name} says nothing of the failed index job`);
  }

  // Only another edit brings it back: a new revision gets a fresh job, which installs.
  const edited = mutate(
    sql,
    {
      op: "put",
      noteId: DECISION.id,
      baseRev: 1,
      raw: raw(DECISION.id, DECISION.word, " Signed."),
    },
    { ...person, now },
  );
  equal(edited.status, "applied", JSON.stringify(edited));
  install(sql, DECISION.id, now);
  same(hitIds(search(sql, PERSON, DECISION.word)), [DECISION.id]);

  // An indexed note whose next revision's job fails keeps its older chunks: its old words still find it, the words
  // only the new revision holds don't.
  const again = mutate(
    sql,
    {
      op: "put",
      noteId: DECISION.id,
      baseRev: 2,
      raw: raw(DECISION.id, DECISION.word, " Signed. Lanternfish clause added."),
    },
    { ...person, now },
  );
  equal(again.status, "applied", JSON.stringify(again));
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const due = dueJobs(sql, now).filter((j) => j.noteId === DECISION.id);
    equal(due.length, 1, `rev 3 attempt ${i + 1} is due`);
    markDispatched(
      sql,
      due.map((j) => j.id),
      now,
    );
    now += LEASE_MS;
  }
  same(dueJobs(sql, now + 30 * DAY), []);
  same(hitIds(search(sql, PERSON, DECISION.word)), [DECISION.id]);
  same(hitIds(search(sql, PERSON, "lanternfish")), []);

  return {
    job: jobsOf(sql, DECISION.id),
    getKeys: Object.keys(got).toSorted(),
    noteKeys: Object.keys(notes[0] ?? {}).toSorted(),
    searchKeys: Object.keys(found).toSorted(),
  };
};

export type Repro295Result =
  | { readonly ok: true; readonly seen: Record<string, unknown> }
  | { readonly ok: false; readonly error: string };

export function runRepro295(sql: Sql): Repro295Result {
  try {
    return { ok: true, seen: repro295(sql) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? (error.stack ?? error.message) : String(error) };
  }
}
