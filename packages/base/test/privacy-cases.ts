// The canary suite for the authorization projection; cases.ts runs it on both engines. Values planted in the
// fixture student's sensitive notes must never reach a principal without access, on any read surface.
import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import { ulid } from "@kipi/core";
import type { ClientMessage, PlanItem, ServerMessage } from "@kipi/core";
import fc from "fast-check";

import {
  changesSince,
  chunkNote,
  currentSeq,
  getNote,
  connect,
  decide,
  mutateAll,
  pending,
  getNoteByPath,
  grant,
  migrate,
  mutate,
  notePrivacy,
  openReview,
  PERSON,
  principalOf,
  purge,
  putChunks,
  putNote,
  recordApproval,
  SCHEMA_VERSION,
  search,
  serve,
  startReview,
  TOMBSTONE_MS,
  undoRun,
} from "../src/index.ts";
import type { NoteRow, Principal, Signature, Sql } from "../src/index.ts";
import { AGENT, hitIds } from "./cases.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 14);
const ctx = { actor: "connection:agent", now: T0 };

const IELTS = "facts/tests/ielts-2026-11.md";
const OKAFOR = "people/dr-okafor.md";
const ROLE = "facts/roles/acme-intern-2025.md";
const BSC = "facts/education/bsc-northvale.md";
const TRANSCRIPT = "documents/transcript-bsc.md";

let signatures = 100;
/** A passkey assertion the DO has checked, as approval-cases.ts makes them. */
const signature = (counter: number): Signature => ({
  credentialId: "passkey-privacy",
  counter,
  assertion: `{"n":${counter}}`,
});

/** Planted only in sensitive notes; finding any of them in an output is a leak. */
const CANARY = /CANARY-\w+/g;

const plant = (path: string, raw: string) =>
  path === IELTS
    ? raw
        .replace("26GB001234KARN001A", "CANARY-TRF-7Q3X")
        .replace("city centre.", "city centre. CANARY-BODY-7Q3X")
    : path === OKAFOR
      ? raw.replace("Thesis supervisor.", "Thesis supervisor. CANARY-PERSON-7Q3X")
      : path === BSC
        ? raw.replace("Compilers (A)", "Compilers (A) CANARY-GRADE-7Q3X")
        : raw;

/** Indexes every live note at its current revision, as the jobs consumer would. */
function install(sql: Sql): void {
  for (const note of sql.all<NoteRow>("SELECT * FROM notes WHERE deletedAt IS NULL")) {
    sql.transaction(() => {
      sql.all("DELETE FROM jobs WHERE noteId = ?", note.id);
      putChunks(sql, note.id, note.rev, chunkNote(note));
    });
  }
}

/**
 * The fixture student's record, made through the mutation path and indexed, with canaries planted in its
 * sensitive notes (test scores and people are sensitive, as their areas are, and grades wherever they are).
 */
export function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  const ids: Record<string, string> = {};
  const hidden = new Set<string>();
  for (const fixture of fixtures.filter((f) => f.path.endsWith(".md"))) {
    const grades = fixture.path === BSC || fixture.path === TRANSCRIPT;
    const sensitive = fixture.path.startsWith("facts/tests/") || fixture.path.startsWith("people/") || grades;
    const raw = plant(fixture.path, fixture.raw);
    // The degree and its transcript are sent as normal: the record makes them sensitive, as they hold grades.
    const cls = sensitive && !grades ? "sensitive" : "normal";
    const create = { op: "create", path: fixture.path, raw, class: cls } as const;
    const person = { actor: "human", now: T0 };
    let result = mutate(sql, create, person);
    // A note that arrives verified (the IELTS score) lands with the person's signature over it.
    if (result.status === "needsApproval") {
      const approved = recordApproval(sql, result.items, signature(++signatures), T0);
      ok("approvalId" in approved, JSON.stringify(approved));
      result = mutate(sql, create, { ...person, approvalId: approved.approvalId });
    }
    ok(result.status === "applied", JSON.stringify(result));
    ids[fixture.path] = result.noteId;
    if (sensitive) hidden.add(result.noteId);
  }
  install(sql);
  return { ids, hidden };
}

const hello = (clientId: string, cursor: number | null): ClientMessage => ({
  type: "hello",
  clientId,
  cursor,
  lastAssigned: 0,
  ackedUpTo: 0,
  schemaVersion: 1,
  appVersion: "test",
  attempt: 0,
});

/**
 * Every canary in what a reader was sent, and every hidden note it was sent as more than gone: a search hit,
 * or a feed item with its path and text.
 */
function leaks(outputs: ReadonlyArray<unknown>, hidden: ReadonlySet<string>): Array<string> {
  const found: Array<string> = [];
  JSON.stringify(outputs, (_key, value: unknown) => {
    if (typeof value === "string") found.push(...(value.match(CANARY) ?? []));
    if (typeof value === "object" && value !== null && "noteId" in value) {
      const gone = "deleted" in value && value.deleted === true;
      if (hidden.has(String(value.noteId)) && !gone) found.push(`note ${String(value.noteId)}`);
    }
    return value;
  });
  return found;
}

/** What a reader gets from every read surface there is: the feed on hello, a later feed, a push, search. */
function readEverything(sql: Sql, reader: Principal, clientId: string, actor = ctx.actor): Array<unknown> {
  // "British Council" finds the test report, whose `proves` names a sensitive score: a graph neighbor.
  const words = [
    "CANARY-TRF-7Q3X",
    "CANARY-BODY-7Q3X",
    "CANARY-PERSON-7Q3X",
    "CANARY-GRADE-7Q3X",
    "Northvale",
    "computer",
    "supervisor",
    "British Council",
  ];
  return [
    ...serve(sql, hello(clientId, null), { ...ctx, actor }, reader).replies,
    changesSince(sql, 0, reader),
    ...words.map((word) => search(sql, reader, word)),
  ];
}

/** Every note state in a reader's messages, and the ids of those it was sent whole. */
const visible = (messages: ReadonlyArray<ServerMessage>) =>
  messages.flatMap((m) => (m.type === "snapshot" ? m.notes : m.type === "changes" ? m.items : []));
const live = (messages: ReadonlyArray<ServerMessage>) =>
  visible(messages)
    .filter((note) => !note.deleted)
    .map((note) => note.noteId);

export const privacyCases: Record<string, Case> = {
  "no read surface shows a canary to a connection without the sensitive scope": (sql, fixtures) => {
    const { ids, hidden } = record(sql, fixtures);
    const ielts = ids[IELTS];
    ok(ielts);
    // The person sees the canaries, so the suite isn't passing on an empty record.
    ok(leaks(readEverything(sql, PERSON, "person-tab", "human"), hidden).length > 0);

    const outputs = readEverything(sql, AGENT, "agent");
    // Its own changes to a note it can't see are refused exactly as for a note that doesn't exist.
    const put = (noteId: string, clientSeq: number): ClientMessage => ({
      type: "mutate",
      clientId: "agent",
      clientSeq,
      changeId: `c${clientSeq}`,
      ackedUpTo: 0,
      noteId,
      baseRev: 1,
      change: { kind: "put", raw: fixtures.find((f) => f.path === IELTS)?.raw ?? "", base: "" },
    });
    const refused = serve(sql, put(ielts, 1), ctx, AGENT).replies;
    const missing = serve(sql, put("01M6ZZZZZZZZZZZZZZZZZZZZZZ", 2), ctx, AGENT).replies;
    same(
      refused.map((m) => (m.type === "result" ? m.error : m.type)),
      [`No note with id ${ielts}.`],
    );
    same(
      missing.map((m) => (m.type === "result" ? m.error : m.type)),
      ["No note with id 01M6ZZZZZZZZZZZZZZZZZZZZZZ."],
    );
    equal(getNote(sql, ielts)?.rev, 1);
    // A path that clashes with a hidden note's is refused without naming the note it clashes with.
    const probe: ClientMessage = {
      type: "mutate",
      clientId: "agent",
      clientSeq: 3,
      changeId: "c3",
      ackedUpTo: 0,
      noteId: "01M6YYYYYYYYYYYYYYYYYYYYYY",
      baseRev: 0,
      change: {
        kind: "create",
        path: IELTS.toUpperCase(),
        raw: "---\nid: 01M6YYYYYYYYYYYYYYYYYYYYYY\ntype: Note\n---\nprobe\n",
        class: "normal",
      },
    };
    const clashed = serve(sql, probe, ctx, AGENT).replies;
    same(
      clashed.map((m) => (m.type === "result" ? m.ok : m.type)),
      [false],
    );
    ok(!JSON.stringify(clashed).includes(IELTS), JSON.stringify(clashed));

    // The person edits the sensitive note: the agent's push says only that something it doesn't hold is gone.
    const before = currentSeq(sql);
    const edit: ClientMessage = {
      type: "mutate",
      clientId: "person-tab",
      clientSeq: 1,
      changeId: "p1",
      ackedUpTo: 0,
      noteId: ielts,
      baseRev: 1,
      change: {
        kind: "put",
        // An unverified field, so it lands without a signature.
        raw: getNote(sql, ielts)?.raw.replace("expires: 2028-11-02", "expires: 2028-11-03") ?? "",
        base: getNote(sql, ielts)?.raw ?? "",
      },
    };
    const pushed = serve(sql, edit, { actor: "human", now: T0 }, PERSON).push?.(AGENT);
    same(pushed, {
      type: "changes",
      from: before,
      to: before + 1,
      items: [{ noteId: ielts, seq: before + 1, deleted: true, withheld: true }],
    });

    same(leaks([...outputs, refused, clashed, pushed, changesSince(sql, before, AGENT)], hidden), []);
  },

  "a note that comes to hold grades, or comes back holding them, turns sensitive in the same write": (
    sql,
    fixtures,
  ) => {
    const { ids } = record(sql, fixtures);
    const role = ids[ROLE];
    ok(role);
    const question = ulid(T0);
    const asked = mutate(
      sql,
      {
        op: "create",
        path: "questions/when.md",
        raw: `---\nid: ${question}\ntype: Question\ntitle: When did it end?\nabout: ../${ROLE}\nfield: end\nstatus: open\n---\n`,
        class: "normal",
      },
      { actor: "human", now: T0 },
    );
    equal(asked.status, "applied", JSON.stringify(asked));
    const cursor = currentSeq(sql);
    const raw = getNote(sql, role)?.raw ?? "";
    const graded = mutate(
      sql,
      { op: "put", noteId: role, baseRev: 1, raw: raw.replace("\n---", "\nscore: 92\n---") },
      ctx,
    );
    equal(graded.status, "applied", JSON.stringify(graded));
    equal(getNote(sql, role)?.class, "sensitive");
    // The tightening is a revision of its own, so undoing the edit takes the score away and leaves the class.
    same(changesSince(sql, cursor, AGENT), {
      type: "changes",
      from: cursor,
      to: cursor + 3,
      items: [
        { noteId: role, seq: cursor + 2, deleted: true, withheld: true },
        { noteId: question, seq: cursor + 3, deleted: true, withheld: true },
      ],
    });
    ok(graded.status === "applied");
    const undone = undoRun(sql, graded.runId, { actor: "human", now: T0 });
    equal(undone.status, "applied", JSON.stringify(undone));
    const after = getNote(sql, role);
    same(
      [after?.class, after?.raw.includes("score: 92"), getNote(sql, question)?.class],
      ["sensitive", false, "sensitive"],
    );
    const person = { actor: "human", now: T0 };
    // Made sensitive by hand, then given a grade: undoing the classify doesn't loosen it, grades hold it.
    const kept = ulid(T0 + 1);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "facts/kept.md",
          raw: `---\nid: ${kept}\ntype: Fact\ntitle: Kept\n---\n`,
          class: "normal",
        },
        person,
      ).status,
      "applied",
    );
    const keptQuestion = ulid(T0 + 2);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "questions/kept.md",
          raw: `---\nid: ${keptQuestion}\ntype: Question\ntitle: When?\nabout: ../facts/kept.md\nfield: date\nstatus: open\n---\n`,
          class: "normal",
        },
        person,
      ).status,
      "applied",
    );
    const hand = mutate(sql, { op: "classify", noteId: kept, baseRev: 1, class: "sensitive" }, person);
    ok(hand.status === "applied", JSON.stringify(hand));
    equal(
      mutate(
        sql,
        { op: "patch", noteId: kept, baseRev: 2, ops: [{ op: "set", path: ["cgpa"], value: 3.82 }] },
        person,
      ).status,
      "applied",
    );
    const unhand = undoRun(sql, hand.runId, person);
    equal(unhand.status, "applied", JSON.stringify(unhand));
    same([getNote(sql, kept)?.class, getNote(sql, keptQuestion)?.class], ["sensitive", "sensitive"]);
    // The question made sensitive on its own, by hand: undoing that keeps it too, its note holds grades.
    sql.all("UPDATE notes SET class = 'normal' WHERE id = ?", keptQuestion);
    const alone = mutate(
      sql,
      {
        op: "classify",
        noteId: keptQuestion,
        baseRev: getNote(sql, keptQuestion)?.rev ?? 0,
        class: "sensitive",
      },
      person,
    );
    ok(alone.status === "applied", JSON.stringify(alone));
    equal(undoRun(sql, alone.runId, person).status, "applied");
    equal(getNote(sql, keptQuestion)?.class, "sensitive");
    const bsc = ids[BSC];
    ok(bsc);
    const degree = getNote(sql, bsc);
    ok(degree);
    equal(mutate(sql, { op: "delete", noteId: bsc, baseRev: degree.rev }, person).status, "applied");
    // A tombstone from before grades were sensitive comes back sensitive.
    sql.all("UPDATE notes SET class = 'normal' WHERE id = ?", bsc);
    const gone = getNote(sql, bsc);
    ok(gone);
    const back = mutate(sql, { op: "put", noteId: bsc, baseRev: gone.rev, raw: gone.raw }, person);
    equal(back.status, "applied", JSON.stringify(back));
    same([getNote(sql, bsc)?.class, getNote(sql, bsc)?.deletedAt], ["sensitive", null]);
  },

  // A grade edit that touches the questions about its note: as a batch with one of them, held until it conflicts, and
  // undone after the note moved on.
  "a grade edit with questions about its note lands in a batch, conflicts in view of the person only, and undoes without a passkey":
    (sql, fixtures) => {
      const { ids } = record(sql, fixtures);
      const role = ids[ROLE];
      ok(role);
      const person = { actor: "human", now: T0 };
      const question = ulid(T0);
      const ask = mutate(
        sql,
        {
          op: "create",
          path: "questions/when.md",
          raw: `---\nid: ${question}\ntype: Question\ntitle: When did it end?\nabout: ../${ROLE}\nfield: end\nstatus: open\n---\n`,
          class: "normal",
        },
        person,
      );
      ok(ask.status === "applied", JSON.stringify(ask));

      // Held by a connection without the scope, then the note moves on: the conflict is the person's to see.
      const floor = connect(sql, { kind: "cli" }, T0);
      const agent = { actor: `connection:${floor.id}`, connection: floor, now: T0 };
      const held = mutate(
        sql,
        { op: "patch", noteId: role, baseRev: 1, ops: [{ op: "set", path: ["score"], value: 92 }] },
        agent,
      );
      ok(held.status === "proposed", JSON.stringify(held));
      const moved = mutate(
        sql,
        { op: "patch", noteId: role, baseRev: 1, ops: [{ op: "set", path: ["score"], value: null }] },
        person,
      );
      equal(moved.status, "applied", JSON.stringify(moved));
      equal(decide(sql, held.proposalId, "accept", person).status, "conflict");
      equal(getNote(sql, role)?.class, "normal");
      const theirs = pending(sql, PERSON).find((proposal) => proposal.id === held.proposalId);
      same(
        theirs?.items.map((item) => [item.noteId, item.class]),
        [[role, "sensitive"]],
      );
      same(pending(sql, principalOf(floor)), []);

      // In one batch with the question: the score lands, then both turn sensitive, each at its rev now.
      const batch = mutateAll(
        sql,
        [
          { op: "patch", noteId: role, baseRev: 2, ops: [{ op: "set", path: ["score"], value: 92 }] },
          {
            op: "patch",
            noteId: question,
            baseRev: 1,
            ops: [{ op: "set", path: ["why"], value: "For the CV" }],
          },
        ],
        person,
      );
      ok(batch.status === "applied", JSON.stringify(batch));
      same(
        batch.notes.map((note) => [note.noteId, note.rev, getNote(sql, note.noteId)?.class]),
        [role, question].map((id) => [id, getNote(sql, id)?.rev, "sensitive"]),
      );

      // A note the batch makes and then gives a grade ends sensitive too.
      const fresh = ulid(T0 + 5);
      const made = mutateAll(
        sql,
        [
          {
            op: "create",
            path: "facts/gpa.md",
            raw: `---\nid: ${fresh}\ntype: Fact\ntitle: GPA\n---\n`,
            class: "normal",
          },
          { op: "patch", noteId: fresh, baseRev: 1, ops: [{ op: "set", path: ["gpa"], value: 3.9 }] },
        ],
        person,
      );
      equal(made.status, "applied", JSON.stringify(made));
      equal(getNote(sql, fresh)?.class, "sensitive");
      // And one it gives a grade and then deletes leaves a sensitive tombstone: the trash shows what it held.
      const plain = ulid(T0 + 6);
      equal(
        mutate(
          sql,
          {
            op: "create",
            path: "facts/plain.md",
            raw: `---\nid: ${plain}\ntype: Fact\ntitle: Plain\n---\n`,
            class: "normal",
          },
          person,
        ).status,
        "applied",
      );
      const gone = mutateAll(
        sql,
        [
          { op: "patch", noteId: plain, baseRev: 1, ops: [{ op: "set", path: ["gpa"], value: 3.9 }] },
          { op: "delete", noteId: plain, baseRev: 2 },
        ],
        person,
      );
      equal(gone.status, "applied", JSON.stringify(gone));
      same([getNote(sql, plain)?.class, getNote(sql, plain)?.deletedAt !== null], ["sensitive", true]);

      // Moved on since, the score taken out: undoing the batch still keeps both sensitive, without a passkey.
      const cleared = mutate(
        sql,
        {
          op: "patch",
          noteId: role,
          baseRev: getNote(sql, role)?.rev ?? 0,
          ops: [{ op: "unset", path: ["score"] }],
        },
        person,
      );
      equal(cleared.status, "applied", JSON.stringify(cleared));
      const undone = undoRun(sql, batch.runId, person);
      equal(undone.status, "applied", JSON.stringify(undone));
      same([getNote(sql, role)?.class, getNote(sql, question)?.class], ["sensitive", "sensitive"]);
    },

  "a record from before grades were sensitive ends with its grade notes sensitive, and the feed tells devices":
    (sql, fixtures) => {
      const { ids } = record(sql, fixtures);
      const [bsc, role] = [ids[BSC], ids[ROLE]];
      ok(bsc && role);
      const person = { actor: "human", now: T0 };
      // More questions about the degree than one change may touch without a signature, and a deleted transcript.
      const questions = Array.from({ length: 21 }, (_, i) => {
        const id = ulid(T0 + i);
        const made = mutate(
          sql,
          {
            op: "create",
            path: `questions/q-${i}.md`,
            raw: `---\nid: ${id}\ntype: Question\ntitle: Which year, ${i}?\nabout: ../facts/education/bsc-northvale.md\nstatus: open\n---\n`,
            class: "normal",
          },
          person,
        );
        equal(made.status, "applied", JSON.stringify(made));
        return id;
      });
      // And one about the role, which a held change gives a score.
      const aboutRole = ulid(T0 + 50);
      equal(
        mutate(
          sql,
          {
            op: "create",
            path: "questions/when.md",
            raw: `---\nid: ${aboutRole}\ntype: Question\ntitle: When did it end?\nabout: ../${ROLE}\nfield: end\nstatus: open\n---\n`,
            class: "normal",
          },
          person,
        ).status,
        "applied",
      );
      const transcript = ids[TRANSCRIPT] ?? "";
      // A note whose grade was taken out again: its history still holds it, and undo shows history.
      const formerly = ulid(T0 + 60);
      const graded = `---\nid: ${formerly}\ntype: Fact\ntitle: Old GPA\ngpa: 3.9\n---\n`;
      equal(
        mutate(sql, { op: "create", path: "facts/old-gpa.md", raw: graded, class: "normal" }, person).status,
        "applied",
      );
      const cleared = mutate(
        sql,
        {
          op: "put",
          noteId: formerly,
          baseRev: getNote(sql, formerly)?.rev ?? 0,
          raw: graded.replace("gpa: 3.9\n", ""),
        },
        person,
      );
      equal(cleared.status, "applied", JSON.stringify(cleared));
      equal(
        mutate(sql, { op: "delete", noteId: transcript, baseRev: getNote(sql, transcript)?.rev ?? 0 }, person)
          .status,
        "applied",
      );
      // The record as the version before left it: grade notes normal, in the normal index.
      sql.all(
        "UPDATE notes SET class = 'normal' WHERE id IN (?, ?, ?) OR type = 'Question'",
        bsc,
        transcript,
        formerly,
      );
      // A change held before the deploy that gives the role a score, edits the question about it and the degree
      // (normal then): planned as normal, with no class change. And one that loosens the IELTS score, which the
      // migration leaves as it is.
      const floor = connect(sql, { kind: "cli" }, T0);
      const degreeRev = getNote(sql, bsc)?.rev ?? 0;
      const held = mutateAll(
        sql,
        [
          { op: "patch", noteId: role, baseRev: 1, ops: [{ op: "set", path: ["score"], value: 92 }] },
          {
            op: "patch",
            noteId: aboutRole,
            baseRev: 1,
            ops: [{ op: "set", path: ["why"], value: "For the CV" }],
          },
          {
            op: "patch",
            noteId: bsc,
            baseRev: degreeRev,
            ops: [{ op: "set", path: ["degree"], value: "BSc (Hons)" }],
          },
          // A second step on the same note, from the rev the first leaves it at.
          {
            op: "patch",
            noteId: bsc,
            baseRev: degreeRev + 1,
            ops: [{ op: "set", path: ["title"], value: "BSc CS" }],
          },
        ],
        { actor: `connection:${floor.id}`, connection: floor, now: T0 },
      );
      ok(held.status === "proposed", JSON.stringify(held));
      const [{ patch } = { patch: "[]" }] = sql.all<{ patch: string }>(
        "SELECT patch FROM proposals WHERE id = ?",
        held.proposalId,
      );
      const before = (JSON.parse(patch) as Array<PlanItem>)
        .filter((item) => [role, aboutRole, bsc].includes(item.noteId))
        .map(({ patch: { class: _class, ...diff }, ...item }) => ({
          ...item,
          class: "normal",
          patch: diff,
        }));
      sql.all("UPDATE proposals SET patch = ? WHERE id = ?", JSON.stringify(before), held.proposalId);
      const scoped = connect(sql, { kind: "cli" }, T0);
      sql.all("UPDATE connections SET sensitive = 1 WHERE id = ?", scoped.id);
      const ielts = ids[IELTS] ?? "";
      const loosening = mutate(
        sql,
        { op: "classify", noteId: ielts, baseRev: getNote(sql, ielts)?.rev ?? 0, class: "normal" },
        { actor: `connection:${scoped.id}`, connection: { ...scoped, sensitive: true }, now: T0 },
      );
      ok(loosening.status === "proposed", JSON.stringify(loosening));
      const loosened = sql.all("SELECT patch FROM proposals WHERE id = ?", loosening.proposalId);
      install(sql);
      // Back to before the grades migration, which the page-images column follows.
      sql.all("ALTER TABLE files DROP COLUMN pageImages");
      sql.all("ALTER TABLE audit DROP COLUMN searched");
      sql.all("DROP TABLE last_searches");
      sql.all("ALTER TABLE approvals DROP COLUMN requesters");
      sql.all("ALTER TABLE connections DROP COLUMN directReads");
      sql.all("DROP INDEX audit_created");
      sql.all("ALTER TABLE audit DROP COLUMN createdNote");
      sql.all("ALTER TABLE audit DROP COLUMN successSeq");
      sql.all("DROP TABLE export_rows");
      sql.all("DROP TABLE exports");
      sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 9));
      const cursor = currentSeq(sql);
      // As a delete of the transcript with its upload stored would leave it.
      sql.all("UPDATE notes SET deletedFile = 'f00d' WHERE id = ?", transcript);

      same(migrate(sql), { from: SCHEMA_VERSION - 9, to: SCHEMA_VERSION });
      // Still in the trash with its upload, for a restore to follow.
      equal(getNote(sql, transcript)?.deletedFile, "f00d");
      same([getNote(sql, bsc)?.class, getNote(sql, role)?.class], ["sensitive", "normal"]);
      same(
        [...questions, transcript].filter((id) => getNote(sql, id)?.class !== "sensitive"),
        [],
      );
      // The held change now says it makes the role sensitive, and still lands.
      same(
        (
          JSON.parse(
            sql.all<{ patch: string }>("SELECT patch FROM proposals WHERE id = ?", held.proposalId)[0]
              ?.patch ?? "[]",
          ) as Array<PlanItem>
        ).map((item) => [item.noteId, item.class, item.patch.class]),
        [role, aboutRole, bsc]
          .toSorted()
          .map((id) => [id, "sensitive", id === bsc ? undefined : { before: "normal", after: "sensitive" }]),
      );
      // Every device hears of each one: a connection without the scope that the note left, the person its new class.
      const forAgent = changesSince(sql, cursor, AGENT);
      ok(forAgent.type === "changes");
      const tightened = [...questions, bsc, transcript, formerly].toSorted();
      same(
        forAgent.items.map((item) => [item.noteId, item.deleted && item.withheld]).toSorted(),
        tightened.map((id) => [id, true]),
      );
      const forPerson = changesSince(sql, cursor, PERSON);
      ok(forPerson.type === "changes");
      same(
        forPerson.items.map((item) => [item.noteId, item.deleted ? "deleted" : item.class]).toSorted(),
        tightened.map((id) => [id, id === transcript ? "deleted" : "sensitive"]),
      );
      same(hitIds(search(sql, AGENT, "Northvale")), []);
      same(sql.all("SELECT rowid FROM chunks_fts_normal WHERE chunks_fts_normal MATCH 'Northvale'"), []);
      same(sql.all("SELECT patch FROM proposals WHERE id = ?", loosening.proposalId), loosened);
      const accepted = decide(sql, held.proposalId, "accept", person);
      equal(accepted.status, "applied", JSON.stringify(accepted));
      same(
        [
          getNote(sql, role)?.class,
          getNote(sql, aboutRole)?.class,
          getNote(sql, bsc)?.raw.includes("BSc (Hons)"),
          getNote(sql, bsc)?.raw.includes("title: BSc CS"),
        ],
        ["sensitive", "sensitive", true, true],
      );
    },

  "a note made sensitive leaves normal search and the feed at once, before any job runs": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    const role = ids[ROLE];
    ok(role);
    same(hitIds(search(sql, AGENT, "telemetry")), [role]);
    const cursor = currentSeq(sql);

    const made = mutate(sql, { op: "classify", noteId: role, baseRev: 1, class: "sensitive" }, ctx);
    equal(made.status, "applied", JSON.stringify(made));
    // No job has run: the words are gone from the normal index itself, not only filtered out.
    same(hitIds(search(sql, AGENT, "telemetry")), []);
    same(sql.all("SELECT rowid FROM chunks_fts_normal WHERE chunks_fts_normal MATCH 'telemetry'"), []);
    same(changesSince(sql, cursor, AGENT), {
      type: "changes",
      from: cursor,
      to: cursor + 1,
      items: [{ noteId: role, seq: cursor + 1, deleted: true, withheld: true }],
    });
    const forPerson = changesSince(sql, cursor, PERSON);
    ok(forPerson.type === "changes");
    same(
      forPerson.items.map((item) => (item.deleted ? item : item.class)),
      ["sensitive"],
    );

    // Re-indexed by its job, it is found again, in the sensitive family only.
    install(sql);
    same(hitIds(search(sql, PERSON, "telemetry")), [role]);
    same(hitIds(search(sql, AGENT, "telemetry")), []);

    // Making it normal again loosens privacy: only a passkey signature over that exact change lets it land.
    const loosen = { op: "classify", noteId: role, baseRev: 2, class: "normal" } as const;
    const verdict = mutate(sql, loosen, ctx);
    ok(verdict.status === "needsApproval", JSON.stringify(verdict));
    same(
      verdict.items.map((item) => [item.noteId, item.class, item.patch.class]),
      [[role, "normal", { before: "sensitive", after: "normal" }]],
    );
    same([getNote(sql, role)?.class, getNote(sql, role)?.rev], ["sensitive", 2]);
    // A review session the person signed over the note doesn't cover it.
    const opened = openReview(
      sql,
      startReview(sql, [role], "human", T0),
      "human",
      signature(++signatures),
      T0,
    );
    ok("review" in opened, JSON.stringify(opened));
    const person = { actor: "human", now: T0 };
    equal(mutate(sql, loosen, { ...person, review: opened.review }).status, "needsApproval");
    // Undoing the run that made it sensitive is the same loosening.
    ok(made.status === "applied");
    equal(undoRun(sql, made.runId, person).status, "needsApproval");
    equal(getNote(sql, role)?.class, "sensitive");

    // Signed: it lands, leaves the sensitive index and is keyword-indexed as normal in the same transaction.
    const approved = recordApproval(sql, verdict.items, signature(++signatures), T0);
    ok("approvalId" in approved, JSON.stringify(approved));
    equal(mutate(sql, loosen, { ...person, approvalId: approved.approvalId }).status, "applied");
    equal(getNote(sql, role)?.class, "normal");
    same(sql.all("SELECT rowid FROM chunks_fts_sensitive WHERE chunks_fts_sensitive MATCH 'telemetry'"), []);
    same(hitIds(search(sql, AGENT, "telemetry")), [role]);
    install(sql);
    same(hitIds(search(sql, AGENT, "telemetry")), [role]);
  },

  "one graph hop reaches only the notes the reader may see, and only one hop": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    const report = ids["documents/ielts-trf-2026.md"];
    const transcript = ids["documents/transcript-bsc.md"];
    // The report proves the November score (sensitive), which supersedes the March one: two hops away.
    same(search(sql, PERSON, "British Council").neighbors, [
      { noteId: ids[IELTS], via: { noteId: report, field: "proves", direction: "out" } },
    ]);
    same(search(sql, AGENT, "British Council").neighbors, []);
    same(search(sql, { sensitive: true, types: ["Document"] }, "British Council").neighbors, []);
    // Inbound too: the transcript's `proves` names the degree (both hold grades, so only the person sees them).
    same(search(sql, AGENT, "Compilers").neighbors, []);
    same(search(sql, PERSON, "Compilers").neighbors, [
      {
        noteId: transcript,
        via: { noteId: ids["facts/education/bsc-northvale.md"], field: "proves", direction: "in" },
      },
    ]);
  },

  "body links are graph edges too, both ways, and reach only notes the reader may see": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    // The person loosened the transcript with their passkey (approval cases cover that), so it is normal here.
    sql.all("UPDATE notes SET class = 'normal' WHERE id = ?", ids[TRANSCRIPT] ?? "");
    install(sql);
    const role = getNote(sql, ids[ROLE] ?? "");
    ok(role);
    const links =
      "See [the transcript](../../documents/transcript-bsc.md#page-2) and [Dr Okafor](../../people/dr-okafor.md).";
    // Not re-indexed: edges are read from the current text, so the new links count at once.
    putNote(sql, { ...role, raw: `${role.raw}\n${links}\n`, rev: 2, seq: 100 });
    const transcript = ids["documents/transcript-bsc.md"];
    const out = (noteId: string | undefined) => ({
      noteId,
      via: { noteId: role.id, field: "body", direction: "out" },
    });
    same(search(sql, AGENT, "telemetry").neighbors, [out(transcript)]);
    same(search(sql, PERSON, "telemetry").neighbors, [out(transcript), out(ids[OKAFOR])]);
    same(
      search(sql, AGENT, "registrar").neighbors.map((n) => [n.noteId, n.via.field, n.via.direction]),
      // Not the degree it proves: that holds grades.
      [[role.id, "body", "in"]],
    );
  },

  "a token scoped to some types sees only notes of those types": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    const roles: Principal = { sensitive: true, types: ["Role"] };
    const snapshot = changesSince(sql, null, roles);
    ok(snapshot.type === "snapshot");
    same(
      snapshot.notes.filter((note) => !note.deleted).map((note) => note.noteId),
      [ids[ROLE]],
    );
    ok(snapshot.notes.every((note) => !note.deleted || note.withheld));
    same(hitIds(search(sql, roles, "okafor")), []);
    same(hitIds(search(sql, roles, "telemetry")), [ids[ROLE]]);
    equal(getNoteByPath(sql, OKAFOR)?.class, "sensitive");
  },

  "undoing a run that made a note and then made it sensitive deletes it, and it stays sensitive": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    const raw = fixtures.find((f) => f.path === ROLE)?.raw ?? "";
    const run = { ...ctx, runId: "01M6RUN0000000000000000002" };
    const made = mutate(sql, { op: "create", path: ROLE, raw, class: "normal" }, run);
    ok(made.status === "applied");
    equal(
      mutate(sql, { op: "classify", noteId: made.noteId, baseRev: 1, class: "sensitive" }, run).status,
      "applied",
    );
    const undone = undoRun(sql, run.runId, { actor: "human", now: T0 + 1 });
    ok(undone.status === "applied", JSON.stringify(undone));
    same([undone.undone, undone.conflicts], [[made.noteId], []]);
    // It is gone, still sensitive: brought back by a plain edit, it stays out of a scope-less reader's sight.
    same([getNote(sql, made.noteId)?.deletedAt, getNote(sql, made.noteId)?.class], [T0 + 1, "sensitive"]);
    const back = mutate(
      sql,
      { op: "put", noteId: made.noteId, baseRev: 3, raw },
      { actor: "human", now: T0 + 2 },
    );
    equal(back.status, "applied", JSON.stringify(back));
    same([getNote(sql, made.noteId)?.deletedAt, getNote(sql, made.noteId)?.class], [null, "sensitive"]);
    same(changesSince(sql, null, AGENT), {
      type: "snapshot",
      seq: currentSeq(sql),
      notes: [{ noteId: made.noteId, seq: currentSeq(sql), deleted: true, withheld: true }],
      attempt: null,
    });
  },

  // Held or applied, needsApproval or applied: either would say what the hidden note there is.
  "a supersedes a connection can't see past is refused the same whether a note is there or not": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    const text = (path: string) => fixtures.find((f) => f.path === path)?.raw ?? "";
    sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", text("okf-base.yaml"));
    const person = { actor: "human", now: T0 };
    const hidden = "facts/tests/ielts-2025-03.md";
    equal(
      mutate(sql, { op: "create", path: hidden, raw: text(hidden), class: "sensitive" }, person).status,
      "applied",
    );
    const shown = text(hidden).replace("01M6A9XNM0AR4BM0ESE4KX8KVB", "01M6A9XNM0AR4BM0ESE4KX8KVC");
    const seen = "facts/tests/ielts-2024-01.md";
    equal(mutate(sql, { op: "create", path: seen, raw: shown, class: "normal" }, person).status, "applied");

    // A write-level connection, without the sensitive scope.
    const floor = connect(sql, { kind: "cli" }, T0);
    const granted = grant(
      sql,
      { connectionId: floor.id, rev: floor.rev, level: "write", sensitive: false, holdDays: 3 },
      signature(++signatures),
    );
    ok("connection" in granted, JSON.stringify(granted));
    const agent = { actor: `connection:${floor.id}`, connection: granted.connection, now: T0 };
    let n = 0;
    const superseding = (target: string) =>
      mutate(
        sql,
        {
          op: "create",
          path: `facts/tests/new-${++n}.md`,
          raw: text(hidden)
            .replace(/^id: .*$/m, `id: ${ulid(T0 + n)}`)
            .replace("expires: 2027-03-15", `expires: 2027-03-15\nsupersedes: ${target}`),
          class: "normal",
        },
        agent,
      );
    const refused = {
      status: "invalid",
      issues: [{ field: "supersedes", message: "supersedes must name a note this connection can see." }],
    };
    same(superseding("ielts-2025-03.md"), refused);
    same(superseding("ielts-1999-01.md"), refused);
    // A note it can see still takes the edge (held, as it supersedes a held-type note).
    equal(superseding("ielts-2024-01.md").status, "proposed");
  },

  // A sync edit carries no connection, so the check reads the socket's principal: the same answer either way.
  "over sync too, a supersedes the reader can't see past answers the same whether a note is there": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    // A type scope that sees the IELTS score's class but not its type can't see it either.
    const scoped: Principal = { sensitive: true, types: ["Note"] };
    const seqs = new Map<Principal, number>();
    let n = 0;
    const superseding = (target: string, reader: Principal = AGENT) => {
      const clientId = reader === AGENT ? "agent" : "scoped";
      if (!seqs.has(reader)) serve(sql, hello(clientId, null), ctx, reader);
      const clientSeq = (seqs.get(reader) ?? 0) + 1;
      seqs.set(reader, clientSeq);
      const seq = ++n;
      const id = ulid(T0 + seq);
      const message: ClientMessage = {
        type: "mutate",
        clientId,
        clientSeq,
        changeId: `s${seq}`,
        ackedUpTo: 0,
        noteId: id,
        baseRev: 0,
        change: {
          kind: "create",
          path: `notes/n${seq}.md`,
          raw: `---\nid: ${id}\ntype: Note\nsupersedes: ${target}\n---\nmine\n`,
          class: "normal",
        },
      };
      return serve(sql, message, ctx, reader).replies.map((m) =>
        m.type === "result" ? { ok: m.ok, error: m.error, needsApproval: m.needsApproval } : m.type,
      );
    };
    // The verified IELTS score is hidden from this reader; nothing is at the other path.
    const hidden = superseding("../facts/tests/ielts-2026-11.md");
    same(hidden, superseding("../facts/tests/ielts-1999-01.md"));
    same(hidden, [
      { ok: false, error: "supersedes must name a note this connection can see.", needsApproval: undefined },
    ]);
    same(superseding("../facts/tests/ielts-2026-11.md", scoped), hidden);
    same(superseding("../facts/tests/ielts-1999-01.md", scoped), hidden);
  },

  // Held while the note moved on: a class change doesn't depend on its text, so it still lands.
  "a held change of class lands on the note as it is when it is accepted": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    const role = ids[ROLE];
    ok(role);
    const floor = connect(sql, { kind: "cli" }, T0);
    const agent = { actor: `connection:${floor.id}`, connection: floor, now: T0 };
    const held = mutate(sql, { op: "classify", noteId: role, baseRev: 1, class: "sensitive" }, agent);
    ok(held.status === "proposed", JSON.stringify(held));
    const person = { actor: "human", now: T0 };
    const edit = {
      op: "patch",
      noteId: role,
      baseRev: 1,
      ops: [{ op: "set", path: ["kind"], value: "job" }],
    } as const;
    equal(mutate(sql, edit, person).status, "applied");
    equal(decide(sql, held.proposalId, "accept", person).status, "applied");
    same([getNote(sql, role)?.class, getNote(sql, role)?.rev], ["sensitive", 3]);
  },

  // Undo works newest first: it restores the note, then puts its class back, in one transaction that starts
  // from a deleted note.
  "undoing a run that made a note sensitive and then deleted it needs a signature": (sql, fixtures) => {
    migrate(sql);
    const raw = fixtures.find((f) => f.path === ROLE)?.raw ?? "";
    const person = { actor: "human", now: T0 };
    const made = mutate(sql, { op: "create", path: ROLE, raw, class: "normal" }, person);
    ok(made.status === "applied");
    const run = { ...ctx, runId: "01M6RUN0000000000000000003" };
    const noteId = made.noteId;
    equal(mutate(sql, { op: "classify", noteId, baseRev: 1, class: "sensitive" }, run).status, "applied");
    equal(mutate(sql, { op: "delete", noteId, baseRev: 2 }, run).status, "applied");

    const verdict = undoRun(sql, run.runId, person);
    ok(verdict.status === "needsApproval", JSON.stringify(verdict));
    const opened = openReview(
      sql,
      startReview(sql, [noteId], "human", T0),
      "human",
      signature(++signatures),
      T0,
    );
    ok("review" in opened, JSON.stringify(opened));
    equal(undoRun(sql, run.runId, { ...person, review: opened.review }).status, "needsApproval");
    same([getNote(sql, noteId)?.class, getNote(sql, noteId)?.deletedAt], ["sensitive", T0]);

    const approved = recordApproval(sql, verdict.items, signature(++signatures), T0);
    ok("approvalId" in approved, JSON.stringify(approved));
    equal(undoRun(sql, run.runId, { ...person, approvalId: approved.approvalId }).status, "applied");
    same([getNote(sql, noteId)?.class, getNote(sql, noteId)?.deletedAt], ["normal", null]);
  },

  // An answer stored while the note was normal can quote its text; it is replayed after the note turned sensitive.
  "a stored answer about a note that turned sensitive is replayed without its text": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    const role = ids[ROLE];
    ok(role);
    const broken: ClientMessage = {
      type: "mutate",
      clientId: "agent",
      clientSeq: 1,
      changeId: "c-broken",
      ackedUpTo: 0,
      noteId: role,
      baseRev: 1,
      change: { kind: "put", raw: "---\nid: [CANARY-PRIVATE\n---\n", base: "" },
    };
    serve(sql, hello("agent", null), ctx, AGENT);
    const first = serve(sql, broken, ctx, AGENT).replies;
    // While the note is normal the answer says what is wrong, quoting the text: the suite would catch that.
    ok(JSON.stringify(first).includes("CANARY-PRIVATE"), JSON.stringify(first));
    // Even for a retained note a stored refusal can quote earlier data or suggest a restore path.
    const selected = { ...AGENT, selection: { notes: [role], folders: [], types: [] } };
    ok(!JSON.stringify(serve(sql, hello("agent", null), ctx, selected).replies).includes("CANARY-PRIVATE"));
    equal(
      mutate(sql, { op: "classify", noteId: role, baseRev: 1, class: "sensitive" }, ctx).status,
      "applied",
    );

    const replays = [
      // Reconnecting before acknowledging it, resending it, and a repaired copy replaying its change.
      ...serve(sql, hello("agent", null), ctx, AGENT).replies.filter((m) => m.type === "result"),
      ...serve(sql, broken, ctx, AGENT).replies,
      ...serve(sql, hello("agent-repaired", null), ctx, AGENT).replies.filter((m) => m.type === "result"),
      ...serve(sql, { ...broken, clientId: "agent-repaired" }, ctx, AGENT).replies,
    ];
    same(
      replays.map((m) => (m.type === "result" ? [m.clientSeq, m.ok, m.error] : m.type)),
      Array.from({ length: 3 }, () => [1, false, `No note with id ${role}.`]),
    );
    ok(!JSON.stringify(replays).includes("CANARY"), JSON.stringify(replays));
    // The person still gets the whole answer.
    ok(JSON.stringify(serve(sql, broken, ctx, PERSON).replies).includes("CANARY-PRIVATE"));
    const deletion: ClientMessage = {
      ...broken,
      clientId: "conflict",
      changeId: "conflict",
      change: { kind: "delete", base: 1 },
    };
    const [conflict] = serve(sql, deletion, ctx, PERSON).replies;
    ok(conflict?.type === "result" && conflict.conflict);
    const [replay] = serve(sql, deletion, ctx, { ...selected, sensitive: true }).replies;
    ok(replay?.type === "result" && !replay.ok && !replay.conflict);

    // The same change id on another change (here a note that doesn't exist) gets neither that answer nor an apply.
    const other = { ...broken, clientSeq: 2, noteId: "01M6ZZZZZZZZZZZZZZZZZZZZZZ" };
    same(
      serve(sql, other, ctx, AGENT).replies.map((m) => (m.type === "result" ? m.error : m.type)),
      ["This change id was already used for another change."],
    );

    // Deleted: a snapshot still names it as withheld, so a device holding it drops it with its history.
    const deleted = mutate(sql, { op: "delete", noteId: role, baseRev: 2 }, { actor: "human", now: T0 });
    equal(deleted.status, "applied");
    same(
      visible([changesSince(sql, null, AGENT)]).filter((note) => note.noteId === role),
      [{ noteId: role, seq: currentSeq(sql), deleted: true, withheld: true }],
    );
    // Then purged after 30 days: with no note left to check, the answer still says nothing of it.
    purge(sql, T0 + TOMBSTONE_MS + 1);
    equal(getNote(sql, role), undefined);
    const afterPurge = serve(sql, broken, ctx, AGENT).replies;
    same(
      afterPurge.map((m) => (m.type === "result" ? m.error : m.type)),
      [`No note with id ${role}.`],
    );
  },

  // Ids are random and never sent to another client, but a socket that learned one must get nothing under it.
  "a client id belongs to the actor that first used it": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    const role = ids[ROLE];
    ok(role);
    const other = { actor: "connection:other", now: T0 };
    const edit: ClientMessage = {
      type: "mutate",
      clientId: "agent",
      clientSeq: 1,
      changeId: "c-agent",
      ackedUpTo: 0,
      noteId: role,
      baseRev: 1,
      change: { kind: "put", raw: "---\nid: [CANARY-STORED\n---\n", base: "" },
    };
    serve(sql, hello("agent", null), ctx, AGENT);
    ok(JSON.stringify(serve(sql, edit, ctx, AGENT).replies).includes("CANARY-STORED"));

    const refusal = {
      type: "reset",
      clientId: "agent",
      reason: "This client id belongs to another connection.",
    };
    // Another actor's hello gets none of the stored results, nor the id's counters; its mutate (acknowledging
    // everything, or under the next number) changes nothing.
    same(serve(sql, hello("agent", null), other, PERSON).replies, [refusal]);
    same(serve(sql, { ...edit, ackedUpTo: 1 }, other, PERSON).replies, [refusal]);
    same(serve(sql, { ...edit, clientSeq: 2, changeId: "c-other" }, other, PERSON).replies, [refusal]);
    same(getNote(sql, role)?.rev, 1);
    // The owner still has its result, and its high-water mark is its own.
    const back = serve(sql, hello("agent", null), ctx, AGENT).replies;
    same(
      back.map((m) =>
        m.type === "welcome" ? [m.highWater, m.ackedUpTo] : m.type === "result" ? m.clientSeq : m.type,
      ),
      [[1, 0], "snapshot", 1],
    );

    // A row from before ids had owners goes to the next actor that uses it, and is then that actor's alone.
    sql.all("UPDATE clients SET actor = NULL WHERE clientId = 'agent'");
    equal(serve(sql, hello("agent", null), other, PERSON).replies[0]?.type, "welcome");
    same(serve(sql, hello("agent", null), ctx, AGENT).replies, [refusal]);
  },

  // #125 as a rule over every order of events, not the one sequence the bug was found with.
  "whoever uses a client id first owns it, in every order: anyone else gets a reset and changes nothing (property)":
    (sql, fixtures) => {
      const { ids } = record(sql, fixtures);
      const role = ids[ROLE];
      ok(role);
      let round = 0;
      const actors = ["connection:a", "connection:b", "human"] as const;
      const step = fc.record({
        actor: fc.constantFrom(...actors),
        client: fc.constantFrom("x", "y"),
        // A hello, or a write under a number the id may or may not have reached, acknowledging some or all.
        write: fc.option(
          fc.record({ seq: fc.integer({ min: 1, max: 3 }), acked: fc.integer({ min: 0, max: 3 }) }),
        ),
      });
      fc.assert(
        fc.property(fc.array(step, { maxLength: 10 }), (steps) => {
          const run = ++round;
          const owner = new Map<string, string>();
          for (const { actor, client, write } of steps) {
            // Each run's ids are its own: the record keeps every id it ever saw.
            const clientId = `${client}-${run}`;
            const before: number | undefined = getNote(sql, role)?.rev;
            const message: ClientMessage =
              write === null
                ? hello(clientId, null)
                : {
                    type: "mutate",
                    clientId,
                    clientSeq: write.seq,
                    changeId: `c-${run}-${actor}-${write.seq}`,
                    ackedUpTo: write.acked,
                    noteId: role,
                    baseRev: 1,
                    change: { kind: "put", raw: "---\nid: [NOT-A-NOTE\n---\n", base: "" },
                  };
            const { replies } = serve(sql, message, { actor, now: T0 }, actor === "human" ? PERSON : AGENT);
            if (!owner.has(clientId)) owner.set(clientId, actor);
            const refusal = {
              type: "reset",
              clientId,
              reason: "This client id belongs to another connection.",
            };
            if (owner.get(clientId) === actor)
              ok(!JSON.stringify(replies).includes(refusal.reason), JSON.stringify(steps));
            else same(replies, [refusal], JSON.stringify(steps));
            // The write is never a note: nobody's message, owner's or not, moves the role.
            equal(getNote(sql, role)?.rev, before);
            equal(
              sql.all<{ actor: string }>("SELECT actor FROM clients WHERE clientId = ?", clientId)[0]?.actor,
              owner.get(clientId),
            );
          }
        }),
        { numRuns: 80, includeErrorInReport: true },
      );
    },

  // Nothing changed in the record, so the feed after the cursor is empty: only a snapshot shows the difference.
  "a client whose principal changed since its cursor gets a snapshot": (sql, fixtures) => {
    const { ids } = record(sql, fixtures);
    const seq = currentSeq(sql);

    serve(sql, hello("laptop", null), ctx, AGENT);
    // The sensitive scope is granted: the same cursor now brings the notes it couldn't see.
    const granted = serve(sql, hello("laptop", seq), ctx, PERSON).replies;
    ok(granted.some((m) => m.type === "snapshot"));
    ok(live(granted).includes(ids[IELTS] ?? ""));
    // And narrowed again: the notes it holds come back withheld, so the device drops them.
    const narrowed = serve(sql, hello("laptop", seq), ctx, AGENT).replies;
    ok(narrowed.some((m) => m.type === "snapshot"));
    ok(!live(narrowed).includes(ids[IELTS] ?? ""));
    ok(visible(narrowed).some((note) => note.noteId === ids[IELTS] && note.deleted && note.withheld));
    // Under the same principal, the cursor still counts.
    same(
      serve(sql, hello("laptop", seq), ctx, AGENT).replies.map((m) => m.type),
      ["welcome", "changes"],
    );
  },

  // Issue #242: a loosened note stays normal through edits that add no new grade trigger, and re-tightens on
  // any new grade field or quoted grade; notePrivacy reports every reason and sensitive notes that quote it.
  "a loosened note keeps its class through edits, re-tightens on a new grade, and notePrivacy explains it": (
    sql,
    fixtures,
  ) => {
    const { ids } = record(sql, fixtures);
    const role = ids[ROLE];
    const bsc = ids[BSC];
    const ielts = ids[IELTS];
    ok(role && bsc && ielts);
    const person = { actor: "human", now: T0 };
    const loosen = (noteId: string) => {
      const baseRev = getNote(sql, noteId)?.rev ?? 0;
      const asked = mutate(sql, { op: "classify", noteId, baseRev, class: "normal" }, person);
      ok(asked.status === "needsApproval", JSON.stringify(asked));
      const approved = recordApproval(sql, asked.items, signature(++signatures), T0);
      ok("approvalId" in approved, JSON.stringify(approved));
      const done = mutate(
        sql,
        { op: "classify", noteId, baseRev, class: "normal" },
        { ...person, approvalId: approved.approvalId },
      );
      equal(done.status, "applied", JSON.stringify(done));
    };

    // Give the Role a pay grade: turns sensitive, and a Draft and Question quoting it are sensitive too.
    equal(
      mutate(
        sql,
        { op: "patch", noteId: role, baseRev: 1, ops: [{ op: "set", path: ["grade"], value: "L5" }] },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, role)?.class, "sensitive");
    const draftId = ulid(T0 + 1);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "applications/tum-msc-informatics-2027/cv-v2.md",
          raw: `---\nid: ${draftId}\ntype: Draft\ntitle: CV v2\nkind: cv\nclaims:\n  - {note: ${role}, field: grade, value: L5}\n---\nL5\n`,
          class: "sensitive",
        },
        person,
      ).status,
      "applied",
    );
    const questionId = ulid(T0 + 2);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "questions/role-grade.md",
          raw: `---\nid: ${questionId}\ntype: Question\ntitle: Confirm pay band\nabout: ../${ROLE}\nfield: grade\nwas: L5\nstatus: open\n---\n`,
          class: "sensitive",
        },
        person,
      ).status,
      "applied",
    );

    // notePrivacy reports folder, type, gradeFields, quotes and quotedBy, for the person only.
    const floor = connect(sql, { kind: "cli" }, T0);
    equal(Object.hasOwn(notePrivacy(sql, role, { connection: floor }), "status"), true);
    same(notePrivacy(sql, role, {}), {
      class: "sensitive",
      folder: null,
      type: null,
      gradeFields: ["grade"],
      quotes: [],
      quotedBy: [
        { id: draftId, path: "applications/tum-msc-informatics-2027/cv-v2.md", title: "CV v2" },
        { id: questionId, path: "questions/role-grade.md", title: "Confirm pay band" },
      ],
    });
    same(notePrivacy(sql, draftId, {}), {
      class: "sensitive",
      folder: null,
      type: null,
      gradeFields: ["claims:grade"],
      quotes: [{ id: role, path: ROLE, title: "Software Engineering Intern, Acme Robotics" }],
      quotedBy: [],
    });
    same(notePrivacy(sql, bsc, {}), {
      class: "sensitive",
      folder: null,
      type: "Education",
      gradeFields: ["cgpa"],
      quotes: [],
      quotedBy: [],
    });
    same(notePrivacy(sql, ielts, {}), {
      class: "sensitive",
      folder: "facts/tests",
      type: null,
      gradeFields: [],
      quotes: [],
      quotedBy: [],
    });

    // Loosening the Role leaves the Draft and Question quoting it sensitive, and lets default search find it.
    loosen(role);
    equal(getNote(sql, role)?.class, "normal");
    equal(getNote(sql, draftId)?.class, "sensitive");
    equal(getNote(sql, questionId)?.class, "sensitive");
    ok(hitIds(search(sql, AGENT, "Acme")).includes(role));

    // Editing another field, or the loosened grade field itself, keeps it normal.
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: role,
          baseRev: getNote(sql, role)?.rev ?? 0,
          ops: [
            { op: "set", path: ["title"], value: "Senior Intern, Acme" },
            { op: "set", path: ["grade"], value: "L6" },
          ],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, role)?.class, "normal");

    // Adding a new grade field (gpa) re-tightens the Role to sensitive.
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: role,
          baseRev: getNote(sql, role)?.rev ?? 0,
          ops: [{ op: "set", path: ["gpa"], value: 3.91 }],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, role)?.class, "sensitive");
    ok(!hitIds(search(sql, AGENT, "Acme")).includes(role));

    // A loosened Draft stays normal through body edits, and re-tightens when it quotes a new note's grade.
    loosen(draftId);
    equal(getNote(sql, draftId)?.class, "normal");
    const draftBefore = getNote(sql, draftId);
    ok(draftBefore);
    // Replacing the id with the excluded Role's path must not confirm they refer to the same note.
    equal(
      mutate(
        sql,
        { op: "put", noteId: draftId, baseRev: draftBefore.rev, raw: draftBefore.raw.replace(role, ROLE) },
        { ...ctx, reader: { sensitive: true, selection: { notes: [draftId], folders: [], types: [] } } },
      ).status,
      "invalid",
    );
    equal(
      mutate(
        sql,
        { op: "put", noteId: draftId, baseRev: draftBefore.rev, raw: `${draftBefore.raw}Updated line.\n` },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, draftId)?.class, "normal");
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: draftId,
          baseRev: getNote(sql, draftId)?.rev ?? 0,
          ops: [
            {
              op: "set",
              path: ["claims"],
              value: [
                { note: role, field: "grade", value: "L5" },
                { note: bsc, field: "grade", value: "A" },
              ],
            },
          ],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, draftId)?.class, "sensitive");

    // Appending a second graded item to an array re-tightens a loosened note; editing the existing one does not.
    const coursesId = ulid(T0 + 3);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "facts/courses.md",
          raw: `---\nid: ${coursesId}\ntype: Fact\ntitle: Courses\nitems:\n  - {course: OS, grade: L5}\n---\n`,
          class: "normal",
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, coursesId)?.class, "sensitive");
    loosen(coursesId);
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: coursesId,
          baseRev: getNote(sql, coursesId)?.rev ?? 0,
          ops: [{ op: "set", path: ["items"], value: [{ course: "OS", grade: "L6" }] }],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, coursesId)?.class, "normal");
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: coursesId,
          baseRev: getNote(sql, coursesId)?.rev ?? 0,
          ops: [
            {
              op: "set",
              path: ["items"],
              value: [
                { course: "OS", grade: "L6" },
                { course: "Compilers", grade: "A" },
              ],
            },
          ],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, coursesId)?.class, "sensitive");

    // Adding an answer to a loosened Question that already has a graded `was` re-tightens it.
    loosen(questionId);
    equal(getNote(sql, questionId)?.class, "normal");
    // Moving the target of a loosened graded Question in a batch keeps the Question normal even though `about` rewrites.
    const movedInBatch = mutateAll(
      sql,
      [
        {
          op: "move",
          noteId: role,
          baseRev: getNote(sql, role)?.rev ?? 0,
          path: "facts/roles/acme-moved.md",
        },
      ],
      person,
    );
    equal(movedInBatch.status, "applied", JSON.stringify(movedInBatch));
    equal(getNote(sql, questionId)?.class, "normal");

    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: questionId,
          baseRev: getNote(sql, questionId)?.rev ?? 0,
          ops: [{ op: "set", path: ["answer"], value: "L6" }],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, questionId)?.class, "sensitive");

    // Adding an entry inside a loosened grade container (`grades` array or `marks` mapping) re-tightens it.
    const containerId = ulid(T0 + 7);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "facts/transcript-summary.md",
          raw: `---\nid: ${containerId}\ntype: Fact\ntitle: Summary\ngrades:\n  - 3.8\nmarks:\n  math: 90\n---\n`,
          class: "normal",
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, containerId)?.class, "sensitive");
    loosen(containerId);
    // Editing an existing entry leaves it normal.
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: containerId,
          baseRev: getNote(sql, containerId)?.rev ?? 0,
          ops: [
            { op: "set", path: ["grades"], value: [3.85] },
            { op: "set", path: ["marks"], value: { math: 91 } },
          ],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, containerId)?.class, "normal");
    // Appending a second entry in `grades` re-tightens it.
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: containerId,
          baseRev: getNote(sql, containerId)?.rev ?? 0,
          ops: [{ op: "set", path: ["grades"], value: [3.85, 3.9] }],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, containerId)?.class, "sensitive");
    // Loosening again, then adding a new subject in `marks`, re-tightens it too.
    loosen(containerId);
    equal(
      mutate(
        sql,
        {
          op: "patch",
          noteId: containerId,
          baseRev: getNote(sql, containerId)?.rev ?? 0,
          ops: [{ op: "set", path: ["marks"], value: { math: 91, physics: 95 } }],
        },
        person,
      ).status,
      "applied",
    );
    equal(getNote(sql, containerId)?.class, "sensitive");

    // Draft claims resolve from the record root (matching checkDraft), not the Draft's own folder.
    const rootNote = ulid(T0 + 4);
    const localNote = ulid(T0 + 5);
    const scopedDraft = ulid(T0 + 6);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "shared.md",
          raw: `---\nid: ${rootNote}\ntype: Fact\ntitle: Root sensitive\n---\n`,
          class: "sensitive",
        },
        person,
      ).status,
      "applied",
    );
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "applications/tum-msc-informatics-2027/shared.md",
          raw: `---\nid: ${localNote}\ntype: Fact\ntitle: Folder normal\n---\n`,
          class: "normal",
        },
        person,
      ).status,
      "applied",
    );
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: "applications/tum-msc-informatics-2027/cv-root.md",
          raw: `---\nid: ${scopedDraft}\ntype: Draft\ntitle: CV root ref\nkind: cv\nclaims:\n  - {note: shared.md, field: title, value: Root sensitive}\n---\nRoot sensitive\n`,
          class: "sensitive",
        },
        person,
      ).status,
      "applied",
    );
    same(notePrivacy(sql, scopedDraft, {}), {
      class: "sensitive",
      folder: null,
      type: null,
      gradeFields: [],
      quotes: [{ id: rootNote, path: "shared.md", title: "Root sensitive" }],
      quotedBy: [],
    });
    same(notePrivacy(sql, rootNote, {}), {
      class: "sensitive",
      folder: null,
      type: null,
      gradeFields: [],
      quotes: [],
      quotedBy: [
        {
          id: scopedDraft,
          path: "applications/tum-msc-informatics-2027/cv-root.md",
          title: "CV root ref",
        },
      ],
    });
  },
};
