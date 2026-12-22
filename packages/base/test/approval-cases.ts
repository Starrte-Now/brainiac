import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import { must, str, findClash, isFields, parseNote, resolveRelation, REVIEW_MS, ulid } from "@kipi/core";
import type { ClientMessage, Fields, Hello, PatchOp, YamlValue } from "@kipi/core";
import fc from "fast-check";

import {
  approvalsFor,
  currentSeq,
  decline,
  getNote,
  migrate,
  mutate,
  openReview,
  waitingPlans,
  PERSON,
  planHash,
  purge,
  recordApproval,
  serve,
  startReview,
  TOMBSTONE_MS,
  undoRun,
  unused,
} from "../src/index.ts";
import type { Context, Mutation, MutationResult, NeedsApproval, Signature, Sql } from "../src/index.ts";
import { fieldsOf } from "../src/notes.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const IELTS = "facts/tests/ielts-2026-11.md";
const TUM = "applications/tum-msc-informatics-2027/application.md";

const raw = (fixtures: ReadonlyArray<Fixture>, path: string) => {
  const found = fixtures.find((f) => f.path === path);
  ok(found, path);
  return found.raw;
};

let signatures = 0;
const signed = (): Signature => ({
  credentialId: "passkey-1",
  counter: ++signatures,
  assertion: `{"n":${signatures}}`,
});

const held = (result: MutationResult | ReturnType<typeof undoRun>): NeedsApproval => {
  equal(result.status, "needsApproval", JSON.stringify(result));
  ok(result.status === "needsApproval");
  return result;
};

const applied = (result: MutationResult) => {
  equal(result.status, "applied", JSON.stringify(result));
  ok(result.status === "applied");
  return result;
};

function approve(sql: Sql, verdict: Pick<NeedsApproval, "planHash" | "items">, now = T0): string {
  same(verdict.planHash, planHash(verdict.items));
  const approved = recordApproval(sql, verdict.items, signed(), now);
  ok("approvalId" in approved, JSON.stringify(approved));
  return approved.approvalId;
}

function withApproval(sql: Sql, mutation: Mutation, ctx: Context) {
  const approvalId = approve(sql, held(mutate(sql, mutation, ctx)), ctx.now);
  return applied(mutate(sql, mutation, { ...ctx, approvalId }));
}

const verifiedOf = (data: Fields) => {
  const verified = data["verified"];
  return isFields(verified) ? verified["fields"] : undefined;
};

const human = (now = T0): Context => ({ actor: "human", now });
const agent = (now = T0): Context => ({ actor: "connection:agent", now });

function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  const ielts = withApproval(
    sql,
    { op: "create", path: IELTS, raw: raw(fixtures, IELTS), class: "sensitive" },
    human(),
  );
  const tum = applied(
    mutate(sql, { op: "create", path: TUM, raw: raw(fixtures, TUM), class: "normal" }, human()),
  );
  return { ielts: ielts.noteId, tum: tum.noteId };
}

const set = (field: string, value: YamlValue): PatchOp => ({ op: "set", path: [field], value });
const unset = (field: string): PatchOp => ({ op: "unset", path: [field] });
const patchOf = (sql: Sql, noteId: string, ops: ReadonlyArray<PatchOp>): Mutation => ({
  op: "patch",
  noteId,
  baseRev: getNote(sql, noteId)?.rev ?? 0,
  ops,
});

function untouched(sql: Sql, run: () => MutationResult | ReturnType<typeof undoRun>) {
  const count = (table: string) => sql.all<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)[0]?.n;
  const used = () => sql.all("SELECT id FROM approvals WHERE usedAt IS NOT NULL");
  const before = [currentSeq(sql), count("revisions"), count("proposals"), count("jobs"), used()];
  const verdict = held(run());
  same([currentSeq(sql), count("revisions"), count("proposals"), count("jobs"), used()], before);
  return verdict;
}

function verifiedSet(sql: Sql) {
  const notes = sql.all<{ id: string; path: string; fm: string }>(
    "SELECT id, path, fm FROM notes WHERE deletedAt IS NULL ORDER BY id",
  );
  const checked = notes.filter(({ fm }) => Object.hasOwn(JSON.parse(fm), "verified"));
  const paths = checked.map((note) => note.path);
  const supersede = notes.flatMap(({ id, path, fm }) => {
    const target: unknown = JSON.parse(fm)["supersedes"];
    if (typeof target !== "string") return [];
    try {
      return findClash(paths, resolveRelation(path, target)) === undefined ? [] : [[id, target]];
    } catch {
      return [];
    }
  });
  return {
    supersede,
    notes: checked.map(({ id, path, fm }) => {
      const data = fieldsOf({ fm });
      const verified = data["verified"];
      ok(isFields(verified));
      const fields = verified["fields"];
      return {
        id,
        path,
        type: data["type"],
        verified,
        values: Array.isArray(fields) ? fields.map((field: string) => data[field]) : [],
      };
    }),
  };
}

const superseding = (supersedes: string) =>
  [
    "---",
    `id: ${ulid(T0)}`,
    "type: TestScore",
    "test: ielts-academic",
    "overall: 9",
    "date: 2026-12-01",
    `supersedes: ${supersedes}`,
    "---",
    "",
  ].join("\n");

const dotted = (fields: string) =>
  [
    "---",
    `id: ${ulid(T0)}`,
    "exam.score: 8",
    "exam: {score: 8}",
    `verified: {by: human, fields: [${fields}]}`,
    "---",
    "",
  ].join("\n");

const hello = (attempt: number): Hello => ({
  type: "hello",
  clientId: "laptop",
  cursor: null,
  lastAssigned: 1,
  ackedUpTo: attempt === 0 ? 0 : 1,
  schemaVersion: 0,
  appVersion: "t",
  attempt,
});

export const approvalCases: Record<string, Case> = {
  "a laptop changing a checked project result or unlinking its source needs approval and retires the check": (
    sql,
  ) => {
    migrate(sql);
    const id = ulid();
    const text = `---
id: ${id}
type: ProjectClaim
project: ${ulid()}
attribution: team
claim: Stale marker reports
value: 12
unit: reports per week
source: ${ulid()}
verified: {by: human, rev: 1, fields: [value]}
---
`;
    withApproval(
      sql,
      { op: "create", path: "facts/projects/claims/reports.md", class: "normal", raw: text },
      human(),
    );
    held(mutate(sql, { op: "patch", noteId: id, baseRev: 1, ops: [unset("source")] }, human()));
    equal(getNote(sql, id)?.raw, text);
    withApproval(
      sql,
      { op: "put", noteId: id, baseRev: 1, raw: text.replace("value: 12", "value: 10") },
      human(),
    );
    const saved = getNote(sql, id);
    ok(saved);
    equal(parseNote(saved.raw).data["verified"], undefined);
    equal(parseNote(saved.raw).data["value"], 10);
  },
  "a change that sets verification is held, and lands with an approval for its exact plan": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    const create: Mutation = { op: "create", path: IELTS, raw: raw(fixtures, IELTS), class: "sensitive" };
    const verdict = untouched(sql, () => mutate(sql, create, human()));
    const id = must(str(parseNote(raw(fixtures, IELTS)).data["id"]), "fixture field");
    same(
      verdict.items.map(({ noteId, baseRev, path, patch }) => [noteId, baseRev, path, patch.live]),
      [[id, 0, IELTS, { before: false, after: true }]],
    );
    const approvalId = approve(sql, verdict);
    const created = applied(mutate(sql, create, { ...human(), approvalId }));
    same(sql.all("SELECT planHash, usedAt FROM approvals WHERE id = ?", approvalId), [
      { planHash: verdict.planHash, usedAt: T0 },
    ]);
    equal(getNote(sql, created.noteId)?.rev, 1);
  },

  "an approval is used once, and only for the plan it signed": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const first = patchOf(sql, ielts, [set("overall", 8.5)]);
    const approvalId = approve(sql, held(mutate(sql, first, agent())));
    untouched(sql, () => mutate(sql, patchOf(sql, ielts, [set("overall", 9)]), { ...agent(), approvalId }));
    applied(mutate(sql, first, { ...agent(), approvalId }));
    // The first edit retired the check on overall; sections is still checked.
    const writing = () => patchOf(sql, ielts, [{ op: "set", path: ["sections", "writing"], value: 6 }]);
    untouched(sql, () => mutate(sql, writing(), { ...agent(), approvalId }));
    const again = held(mutate(sql, writing(), agent())).items;
    const lost = recordApproval(sql, again, signed(), T0);
    same(recordApproval(sql, again, signed(), T0), lost);
    ok("approvalId" in lost);
    applied(mutate(sql, writing(), { ...agent(), approvalId: lost.approvalId }));
    same(recordApproval(sql, again, signed(), T0), { error: "This plan was already applied." });
    const recheck = set("verified", { by: "human", fields: ["overall"] });
    const other = held(mutate(sql, patchOf(sql, ielts, [recheck]), agent())).items;
    same(recordApproval(sql, other, { ...signed(), counter: 1 }, T0), {
      error: "This passkey signature was already used.",
    });
  },

  "edits to what isn't verified pass; verified values, the verification, the type and deleting are held": (
    sql,
    fixtures,
  ) => {
    const { ielts } = record(sql, fixtures);
    applied(mutate(sql, patchOf(sql, ielts, [set("expires", "2028-12-01"), set("title", "IELTS")]), agent()));
    applied(
      mutate(sql, patchOf(sql, ielts, [{ op: "section", heading: "Notes", content: "Retook.\n" }]), agent()),
    );
    for (const ops of [
      [set("overall", 8.5)],
      [{ op: "set", path: ["sections", "writing"], value: 7.5 } as const],
      [unset("sections")],
      [set("verified", { by: "agent", fields: ["overall"] })],
      [{ op: "append", path: ["verified", "fields"], value: "date" } as const],
      [set("type", "Award")],
    ]) {
      untouched(sql, () => mutate(sql, patchOf(sql, ielts, ops), agent()));
    }
    untouched(sql, () =>
      mutate(sql, { op: "delete", noteId: ielts, baseRev: getNote(sql, ielts)?.rev ?? 0 }, human()),
    );
  },

  "clearing the verification first is held, alone or with the edit": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    untouched(sql, () => mutate(sql, patchOf(sql, ielts, [unset("verified")]), agent()));
    untouched(sql, () => mutate(sql, patchOf(sql, ielts, [unset("verified"), set("overall", 9)]), agent()));
    const note = getNote(sql, ielts);
    ok(note);
    const cleared = note.raw.replace(/^verified:.*\n/m, "").replace("overall: 8.0", "overall: 9");
    untouched(sql, () => mutate(sql, { op: "put", noteId: ielts, baseRev: note.rev, raw: cleared }, agent()));
  },

  "a note that supersedes a verified one is held; one that supersedes an unverified one is not": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    untouched(sql, () =>
      mutate(
        sql,
        {
          op: "create",
          path: "facts/tests/ielts-2027.md",
          raw: superseding("ielts-2026-11.md"),
          class: "sensitive",
        },
        agent(),
      ),
    );
    applied(
      mutate(
        sql,
        {
          op: "create",
          path: "facts/tests/ielts-2027.md",
          raw: superseding("ielts-2025-03.md"),
          class: "sensitive",
        },
        agent(),
      ),
    );
  },

  "an undo that would move a verified value is held, and lands with an approval or a review session": (
    sql,
    fixtures,
  ) => {
    const { ielts } = record(sql, fixtures);
    const fix = withApproval(sql, patchOf(sql, ielts, [set("overall", 8.5)]), { ...human(), runId: "fix" });
    const verdict = untouched(sql, () => undoRun(sql, fix.runId, agent()));
    same(
      verdict.items.map((item) => [item.noteId, item.baseRev]),
      [[ielts, 2]],
    );
    const approvalId = approve(sql, verdict);
    const undone = undoRun(sql, fix.runId, { ...agent(), approvalId });
    ok(undone.status === "applied");
    same(undone.undone, [ielts]);
    equal(parseNote(getNote(sql, ielts)?.raw ?? "").data["overall"], 8);
  },

  "an edit drops only the checks it made stale, and an undo never leaves a check on a value nobody checked": (
    sql,
    fixtures,
  ) => {
    const { ielts } = record(sql, fixtures);
    const checked = () => verifiedOf(parseNote(getNote(sql, ielts)?.raw ?? "").data);
    const fix = withApproval(sql, patchOf(sql, ielts, [set("overall", 8.5)]), { ...human(), runId: "fix" });
    same(checked(), ["sections"]);
    const verdict = held(undoRun(sql, fix.runId, human()));
    undoRun(sql, fix.runId, { ...human(), approvalId: approve(sql, verdict) });
    same(checked(), ["overall", "sections"]);

    const later = applied(
      mutate(sql, patchOf(sql, ielts, [set("date", "2026-11-03")]), { ...human(), runId: "later" }),
    );
    withApproval(
      sql,
      patchOf(sql, ielts, [{ op: "append", path: ["verified", "fields"], value: "date" }]),
      human(),
    );
    same(checked(), ["overall", "sections", "date"]);
    const back = held(undoRun(sql, later.runId, human()));
    undoRun(sql, later.runId, { ...human(), approvalId: approve(sql, back) });
    same(
      [parseNote(getNote(sql, ielts)?.raw ?? "").data["date"], checked()],
      ["2026-11-02", ["overall", "sections"]],
    );
  },

  "undoing an edit doesn't put its old check on a value someone wrote since": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const now = () => parseNote(getNote(sql, ielts)?.raw ?? "").data;
    const undo = (runId: string) => {
      const verdict = undoRun(sql, runId, human());
      const done =
        verdict.status === "needsApproval"
          ? undoRun(sql, runId, { ...human(), approvalId: approve(sql, held(verdict)) })
          : verdict;
      equal(done.status, "applied", JSON.stringify(done));
    };
    const fix = withApproval(sql, patchOf(sql, ielts, [set("overall", 8.5)]), { ...human(), runId: "fix" });
    applied(mutate(sql, patchOf(sql, ielts, [set("overall", 9)]), agent()));
    undo(fix.runId);
    same([now()["overall"], verifiedOf(now())], [9, ["sections"]]);

    const cleared = withApproval(sql, patchOf(sql, ielts, [unset("verified")]), {
      ...human(),
      runId: "clear",
    });
    applied(mutate(sql, patchOf(sql, ielts, [set("sections", { writing: 9 })]), agent()));
    undo(cleared.runId);
    same([now()["sections"], now()["verified"]], [{ writing: 9 }, undefined]);
  },

  "a review session covers verify, fix and undo on the notes it showed, for ten minutes": (sql, fixtures) => {
    const { ielts, tum } = record(sql, fixtures);
    const nonce = startReview(sql, [ielts], "human", T0);
    const fix = (field: string, value: YamlValue, now: number) =>
      mutate(sql, patchOf(sql, ielts, [set(field, value)]), { ...human(now), review: nonce });
    untouched(sql, () => fix("overall", 8.5, T0));
    ok("review" in openReview(sql, nonce, "human", signed(), T0 + 1));
    ok("error" in openReview(sql, nonce, "human", signed(), T0 + 2));
    applied(fix("overall", 8.5, T0 + 2));
    applied(
      mutate(sql, patchOf(sql, ielts, [{ op: "append", path: ["verified", "fields"], value: "date" }]), {
        ...human(T0 + 3),
        review: nonce,
      }),
    );
    untouched(sql, () =>
      mutate(sql, patchOf(sql, tum, [set("verified", { by: "human", fields: ["deadline"] })]), {
        ...human(T0 + 3),
        review: nonce,
      }),
    );
    untouched(sql, () =>
      mutate(
        sql,
        { op: "delete", noteId: ielts, baseRev: getNote(sql, ielts)?.rev ?? 0 },
        { ...human(T0 + 4), review: nonce },
      ),
    );
    untouched(sql, () => fix("sections", { writing: 6 }, T0 + 1 + REVIEW_MS));
  },

  "a sync edit to a verified value is held, uses up its number, and lands when resent with the approval": (
    sql,
    fixtures,
  ) => {
    const { ielts } = record(sql, fixtures);
    const note = getNote(sql, ielts);
    ok(note);
    const mutateMessage = (clientSeq: number, changeId: string, approvalId?: string): ClientMessage => ({
      type: "mutate",
      clientId: "laptop",
      clientSeq,
      changeId,
      ackedUpTo: 0,
      noteId: ielts,
      baseRev: note.rev,
      change: { kind: "put", base: note.raw, raw: note.raw.replace("overall: 8.0", "overall: 8.5") },
      ...(approvalId !== undefined && { approvalId }),
    });
    const ctx = { actor: "client:laptop", now: T0 };
    serve(
      sql,
      {
        type: "hello",
        clientId: "laptop",
        cursor: null,
        lastAssigned: 0,
        ackedUpTo: 0,
        schemaVersion: 0,
        appVersion: "t",
        attempt: 0,
      },
      ctx,
      PERSON,
    );
    const first = serve(sql, mutateMessage(1, "c1"), ctx, PERSON);
    const [result] = first.replies;
    ok(result?.type === "result" && result.needsApproval, JSON.stringify(result));
    equal(result.ok, false);
    equal(first.push, undefined);
    const selected = { sensitive: true, selection: { notes: [ielts], folders: [], types: [] } };
    const other = { ...ctx, actor: "connection:second" };
    const duplicate = { ...mutateMessage(1, "duplicate"), clientId: "second" };
    const [waiting] = serve(sql, duplicate, other, selected).replies;
    ok(waiting?.type === "result" && waiting.needsApproval);
    const approvalId = approve(sql, result.needsApproval);
    same(approvalsFor(sql, other.actor, selected), [{ approvalId, planHash: result.needsApproval.planHash }]);
    same(approvalsFor(sql, "connection:unrelated", selected), []);
    const late = serve(
      sql,
      { ...mutateMessage(1, "third"), clientId: "third" },
      { ...ctx, actor: "connection:third" },
      selected,
    ).replies;
    same(
      late.map((reply) => reply.type),
      ["result", "approved"],
    );
    same(late[1], { type: "approved", approvals: [{ approvalId, planHash: result.needsApproval.planHash }] });
    const second = serve(sql, mutateMessage(2, "c2", approvalId), ctx, PERSON);
    same(
      second.replies.map((r) => r.type === "result" && [r.ok, r.rev]),
      [[true, note.rev + 1]],
    );
    const draft = superseding("ielts-2026-11.md");
    const reader = { sensitive: true, selection: { folders: ["facts/tests"], notes: [], types: [] } };
    const [created] = serve(
      sql,
      {
        type: "mutate",
        clientId: "laptop",
        clientSeq: 3,
        changeId: "c3",
        ackedUpTo: 2,
        noteId: must(str(parseNote(draft).data["id"]), "fixture field"),
        baseRev: 0,
        change: { kind: "create", path: "facts/tests/ielts-2027.md", raw: draft, class: "sensitive" },
      },
      ctx,
      reader,
    ).replies;
    ok(created?.type === "result" && created.needsApproval, JSON.stringify(created));
  },

  "a held change's plan waits in the record under one id, lets nothing through until signed, then lands once":
    (sql, fixtures) => {
      const { ielts } = record(sql, fixtures);
      const change = patchOf(sql, ielts, [set("overall", 8.5)]);
      const first = held(mutate(sql, change, agent()));
      same(held(mutate(sql, change, agent())).approvalId, first.approvalId);
      same(
        waitingPlans(sql).map(({ approvalId, planHash: hash, items, stale }) => [
          approvalId,
          hash,
          items,
          stale,
        ]),
        [[first.approvalId, first.planHash, first.items, false]],
      );
      same(waitingPlans(sql, first.approvalId).length, 1);
      same(
        untouched(sql, () => mutate(sql, change, { ...agent(), approvalId: first.approvalId })).approvalId,
        first.approvalId,
      );
      same(unused(sql), []);
      same(recordApproval(sql, first.items, signed(), T0 + 1), { approvalId: first.approvalId });
      same(waitingPlans(sql), []);
      same(unused(sql), [{ planHash: first.planHash, approvalId: first.approvalId }]);
      applied(mutate(sql, change, { ...agent(), approvalId: first.approvalId }));
      same(unused(sql), []);
      const old = held(mutate(sql, patchOf(sql, ielts, [set("sections", { writing: 6 })]), agent()));
      applied(mutate(sql, patchOf(sql, ielts, [set("title", "IELTS")]), agent()));
      same(
        waitingPlans(sql, old.approvalId).map((p) => p.stale),
        [true],
      );
      equal(decline(sql, old.approvalId), true);
      equal(decline(sql, old.approvalId), false);
      equal(waitingPlans(sql, old.approvalId).length, 0);
    },

  "a laptop's blocked edit is told at its next hello that the person approved its plan": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const note = getNote(sql, ielts);
    ok(note);
    const ctx = { actor: "client:laptop", now: T0 };
    serve(sql, { ...hello(0), lastAssigned: 0 }, ctx, PERSON);
    const [result] = serve(
      sql,
      {
        type: "mutate",
        clientId: "laptop",
        clientSeq: 1,
        changeId: "c1",
        ackedUpTo: 0,
        noteId: ielts,
        baseRev: note.rev,
        change: { kind: "put", base: note.raw, raw: note.raw.replace("overall: 8.0", "overall: 8.5") },
      },
      ctx,
      PERSON,
    ).replies;
    ok(result?.type === "result" && result.needsApproval, JSON.stringify(result));
    equal(
      serve(sql, hello(1), ctx, PERSON).replies.some((m) => m.type === "approved"),
      false,
    );
    const [plan] = waitingPlans(sql);
    ok(plan);
    const approvalId = approve(sql, plan);
    same(serve(sql, hello(2), ctx, PERSON).replies.at(-1), {
      type: "approved",
      approvals: [{ planHash: plan.planHash, approvalId }],
    });
  },

  "a plan nobody signed goes with the tombstones; a signed one stays": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const asked = held(mutate(sql, patchOf(sql, ielts, [set("overall", 8.5)]), agent()));
    const kept = sql.all<{ id: string }>("SELECT id FROM approvals WHERE assertion != ''");
    purge(sql, T0 + TOMBSTONE_MS - 1);
    same(waitingPlans(sql, asked.approvalId).length, 1);
    purge(sql, T0 + TOMBSTONE_MS);
    same(waitingPlans(sql), []);
    same(sql.all<{ id: string }>("SELECT id FROM approvals WHERE assertion != ''"), kept);
  },

  "a used approval outlives the purge, so its signature can't bring a purged note back": (sql, fixtures) => {
    migrate(sql);
    // Many passkeys never count: a counter of 0 can't tell a replay from a new signature.
    const passkey = { credentialId: "passkey-uncounted", counter: 0, assertion: "{}" };
    const create: Mutation = { op: "create", path: IELTS, raw: raw(fixtures, IELTS), class: "sensitive" };
    const plan = held(mutate(sql, create, human()));
    const approved = recordApproval(sql, plan.items, passkey, T0);
    ok("approvalId" in approved);
    const { noteId } = applied(mutate(sql, create, { ...human(), approvalId: approved.approvalId }));
    withApproval(sql, { op: "delete", noteId, baseRev: 1 }, human());

    const later = T0 + TOMBSTONE_MS;
    purge(sql, later);
    equal(getNote(sql, noteId), undefined);
    const again = held(mutate(sql, create, { ...human(later), approvalId: approved.approvalId }));
    equal(again.planHash, plan.planHash);
    same(recordApproval(sql, again.items, passkey, later), { error: "This plan was already applied." });
    held(mutate(sql, create, { ...human(later), approvalId: approved.approvalId }));
  },

  "a verified field named with a dot is covered, whether it is a path or a literal name": (sql) => {
    migrate(sql);
    const { noteId } = withApproval(
      sql,
      { op: "create", path: "a.md", raw: dotted("exam.score"), class: "normal" },
      human(),
    );
    untouched(sql, () => mutate(sql, patchOf(sql, noteId, [set("exam.score", 999)]), agent()));
    untouched(sql, () =>
      mutate(sql, patchOf(sql, noteId, [{ op: "set", path: ["exam", "score"], value: 999 }]), agent()),
    );
  },

  "front-matter can't name a field __proto__, so no comparison or plan can lose it": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const note = getNote(sql, ielts);
    ok(note);
    for (const line of ["__proto__: {score: 9}", "sections: {__proto__: {}}"]) {
      const result = mutate(
        sql,
        {
          op: "put",
          noteId: ielts,
          baseRev: note.rev,
          raw: note.raw.replace("---\n## Notes", `${line}\n---\n## Notes`),
        },
        agent(),
      );
      equal(result.status, "invalid", JSON.stringify(result));
    }
  },

  "an approval covers the privacy class it was signed for": (sql, fixtures) => {
    migrate(sql);
    const checked = raw(fixtures, IELTS)
      .replace("type: TestScore", "type: Fact")
      .replace("fields: [overall, sections]", "fields: [test]");
    const sensitive: Mutation = { op: "create", path: "facts/ielts.md", raw: checked, class: "sensitive" };
    const approvalId = approve(sql, held(mutate(sql, sensitive, human())));
    untouched(sql, () => mutate(sql, { ...sensitive, class: "normal" }, { ...human(), approvalId }));
    applied(mutate(sql, sensitive, { ...human(), approvalId }));
  },

  "a review session is its opener's alone, and never covers deleting more than five notes": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    const ids = Array.from({ length: 6 }, (_, i) => {
      const created = withApproval(
        sql,
        {
          op: "create",
          path: `facts/tests/ielts-${i}.md`,
          raw: raw(fixtures, IELTS).replace(/^id: .*$/m, `id: ${ulid(T0 + i)}`),
          class: "sensitive",
        },
        { ...human(), runId: "import" },
      );
      return created.noteId;
    });
    const nonce = startReview(sql, ids, "human", T0);
    ok("review" in openReview(sql, nonce, "human", signed(), T0));
    const [first] = ids;
    ok(first);
    untouched(sql, () =>
      mutate(sql, patchOf(sql, first, [set("overall", 9)]), { ...agent(), review: nonce }),
    );
    untouched(sql, () => undoRun(sql, "import", { ...human(), review: nonce }));
    applied(mutate(sql, patchOf(sql, first, [set("overall", 9)]), { ...human(), review: nonce }));
  },

  "front-matter refuses values JSON can't keep, like .inf and .nan": (sql, fixtures) => {
    const { tum } = record(sql, fixtures);
    const note = getNote(sql, tum);
    ok(note);
    for (const value of [".inf", "-.inf", ".nan"]) {
      const text: string = note.raw.replace("status: preparing", `status: preparing\nscore: ${value}`);
      equal(
        mutate(sql, { op: "put", noteId: tum, baseRev: note.rev, raw: text }, agent()).status,
        "invalid",
        value,
      );
    }
  },

  "front-matter refuses what JSON would blur: tagged collections and integers past 2^53": (sql, fixtures) => {
    const { tum } = record(sql, fixtures);
    const note = getNote(sql, tum);
    ok(note);
    for (const value of ["!!omap [{writing: 7.5}]", "!!set {a, b}", "2612345678901234567"]) {
      const text: string = note.raw.replace("status: preparing", `status: preparing\nscore: ${value}`);
      equal(
        mutate(sql, { op: "put", noteId: tum, baseRev: note.rev, raw: text }, agent()).status,
        "invalid",
        value,
      );
    }
    const quoted: string = note.raw.replace(
      "status: preparing",
      'status: preparing\nscore: "2612345678901234567"',
    );
    applied(mutate(sql, { op: "put", noteId: tum, baseRev: note.rev, raw: quoted }, agent()));
  },

  "front-matter is read as YAML 1.2 core, with no tags and no keys that read alike": (sql, fixtures) => {
    const { tum } = record(sql, fixtures);
    const note = getNote(sql, tum);
    ok(note);
    const put = (yaml: string) =>
      mutate(
        sql,
        { op: "put", noteId: tum, baseRev: note.rev, raw: note.raw.replace("status: preparing", yaml) },
        agent(),
      ).status;
    for (const yaml of [
      "status: preparing\nscore: !!timestamp 2026-11-02T10:00:00.0001Z",
      "status: preparing\nscore: !!binary SGVsbG8=",
      "status: preparing\nscore: !custom x",
      'status: preparing\n1: a\n"1": b',
      "&k status: preparing\n*k : submitted",
      'status: preparing\n~: a\n"": b',
      "status: preparing\n? [a]\n: 1",
      "status: preparing\nscore: -0",
      "status: preparing\n9007199254740993: x",
    ]) {
      equal(put(yaml), "invalid", yaml);
    }
  },

  "a verified block whose fields aren't a list of names covers every field and the body": (sql) => {
    migrate(sql);
    const text = [
      "---",
      `id: ${ulid(T0)}`,
      "overall: 8",
      "verified: {by: human, fields: overall}",
      "---",
      "",
    ].join("\n");
    const { noteId } = withApproval(sql, { op: "create", path: "a.md", raw: text, class: "normal" }, human());
    untouched(sql, () => mutate(sql, patchOf(sql, noteId, [set("overall", 9)]), agent()));
    untouched(sql, () => mutate(sql, patchOf(sql, noteId, [set("title", "x")]), agent()));
    untouched(sql, () =>
      mutate(sql, patchOf(sql, noteId, [{ op: "section", heading: "Notes", content: "x\n" }]), agent()),
    );
  },

  "a checked body is held like a checked value; an empty list written before guards no body": (sql) => {
    migrate(sql);
    const fact = (path: string, verified: string, body = "Distinction, 2024.") =>
      withApproval(
        sql,
        {
          op: "create",
          path,
          raw: [
            "---",
            `id: ${ulid(T0)}`,
            "type: Fact",
            "title: Grade 8 piano",
            "tags: [music]",
            `verified: {by: human, at: 2026-11-15, rev: 1, ${verified}}`,
            "---",
            body,
            "",
          ].join("\n"),
          class: "normal",
        },
        human(),
      ).noteId;
    const rewrite = (noteId: string): Mutation => {
      const note = getNote(sql, noteId);
      ok(note);
      return { op: "put", noteId, baseRev: note.rev, raw: note.raw.replace("Distinction", "Merit") };
    };
    const checked = fact("facts/piano.md", "fields: [], body: true");
    untouched(sql, () => mutate(sql, rewrite(checked), agent()));
    untouched(sql, () =>
      mutate(sql, patchOf(sql, checked, [{ op: "section", heading: "Notes", content: "x\n" }]), agent()),
    );
    applied(mutate(sql, patchOf(sql, checked, [{ op: "append", path: ["tags"], value: "exam" }]), agent()));
    const old = fact("facts/piano-old.md", "fields: []");
    applied(mutate(sql, rewrite(old), agent()));
    const named = fact("facts/piano-named.md", "fields: [body]");
    applied(mutate(sql, rewrite(named), agent()));
    const dated = fact("facts/piano-dated.md", "fields: [date], body: true");
    untouched(sql, () => mutate(sql, rewrite(dated), agent()));
    const cert = applied(
      mutate(
        sql,
        {
          op: "create",
          path: "documents/piano-cert.md",
          raw: `---\nid: ${ulid(T0)}\n---\n`,
          class: "normal",
        },
        human(),
      ),
    ).noteId;
    fact(
      "facts/piano-linked.md",
      "fields: [], body: true",
      "Distinction: [certificate](../documents/piano-cert.md)",
    );
    untouched(sql, () =>
      mutate(sql, { op: "move", noteId: cert, baseRev: 1, path: "documents/certificate.md" }, agent()),
    );
  },

  "adding, removing or redirecting an edge into a verified note is held, whatever the path's case": (
    sql,
    fixtures,
  ) => {
    const { ielts } = record(sql, fixtures);
    untouched(sql, () => mutate(sql, patchOf(sql, ielts, [unset("supersedes")]), agent()));
    withApproval(
      sql,
      {
        op: "create",
        path: "facts/tests/ielts-2025-03.md",
        raw: superseding("x.md").replace("supersedes: x.md\n", "verified: {by: human, fields: [overall]}\n"),
        class: "sensitive",
      },
      human(),
    );
    untouched(sql, () => mutate(sql, patchOf(sql, ielts, [unset("supersedes")]), agent()));
    untouched(sql, () => mutate(sql, patchOf(sql, ielts, [set("supersedes", "x.md")]), agent()));
    const next = {
      op: "create",
      path: "facts/tests/ielts-2027.md",
      raw: superseding("IELTS-2025-03.md"),
      class: "sensitive",
    } as const;
    untouched(sql, () => mutate(sql, next, agent()));
    const { noteId } = withApproval(sql, next, human());
    untouched(sql, () => mutate(sql, patchOf(sql, noteId, [unset("supersedes")]), agent()));
    untouched(sql, () =>
      mutate(sql, { op: "delete", noteId, baseRev: getNote(sql, noteId)?.rev ?? 0 }, agent()),
    );
  },

  "deleting more than five notes in one change is held, verified or not": (sql, fixtures) => {
    migrate(sql);
    for (let i = 0; i < 6; i++) {
      applied(
        mutate(
          sql,
          {
            op: "create",
            path: `facts/roles/r-${i}.md`,
            raw: raw(fixtures, TUM).replace(/^id: .*$/m, `id: ${ulid(T0 + i)}`),
            class: "normal",
          },
          { ...agent(), runId: "import" },
        ),
      );
    }
    const nonce = startReview(sql, [], "human", T0);
    ok("review" in openReview(sql, nonce, "human", signed(), T0));
    untouched(sql, () => undoRun(sql, "import", agent()));
    untouched(sql, () => undoRun(sql, "import", { ...human(), review: nonce }));
  },

  "a review session can't move an edge into a verified note it didn't show": (sql, fixtures) => {
    record(sql, fixtures);
    withApproval(
      sql,
      {
        op: "create",
        path: "facts/tests/ielts-2025-03.md",
        raw: superseding("x.md").replace("supersedes: x.md\n", "verified: {by: human, fields: [overall]}\n"),
        class: "sensitive",
      },
      human(),
    );
    const old = getNote(
      sql,
      sql.all<{ id: string }>("SELECT id FROM notes WHERE path = 'facts/tests/ielts-2025-03.md'")[0]?.id ??
        "",
    );
    ok(old);
    const draft = applied(
      mutate(
        sql,
        { op: "create", path: "facts/tests/draft.md", raw: superseding("x.md"), class: "sensitive" },
        human(),
      ),
    );
    const point = (review: string) =>
      mutate(sql, patchOf(sql, draft.noteId, [set("supersedes", "ielts-2025-03.md")]), {
        ...human(),
        review,
      });
    const only = startReview(sql, [draft.noteId], "human", T0);
    ok("review" in openReview(sql, only, "human", signed(), T0));
    untouched(sql, () => point(only));
    const both = startReview(sql, [draft.noteId, old.id], "human", T0);
    ok("review" in openReview(sql, both, "human", signed(), T0));
    applied(point(both));
    const confirm = patchOf(sql, draft.noteId, [set("supersedes_rev", old.rev)]);
    untouched(sql, () => mutate(sql, confirm, human()));
    untouched(sql, () => mutate(sql, confirm, { ...human(), review: only }));
    applied(mutate(sql, confirm, { ...human(), review: both }));
    const reverse = mutate(
      sql,
      patchOf(sql, old.id, [set("supersedes", draft.noteId), set("supersedes_rev", 1)]),
      { ...human(), review: both },
    );
    equal(reverse.status, "invalid");
    equal(getNote(sql, old.id)?.rev, old.rev);
  },

  "only whoever started a review session can open it": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const nonce = startReview(sql, [ielts], "connection:agent", T0);
    same(openReview(sql, nonce, "human", signed(), T0), {
      error: "This review session can't be opened. Start a new one.",
    });
  },

  "no sequence of changes without an approval moves a verified value or lets a held change land": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    const LATER = T0 + 60 * 60 * 1000;
    let round = 0;
    const actions = fc.array(
      fc.record({
        target: fc.constantFrom("ielts", "tum", "bridge"),
        actor: fc.constantFrom("human", "connection:agent", "client:laptop"),
        grant: fc.constantFrom(
          "none",
          "bogus",
          "spent",
          "other-plan",
          "unsigned-review",
          "other-review",
          "expired-review",
          "someone-elses-review",
        ),
        action: fc.oneof(
          fc.record({
            kind: fc.constant("patch" as const),
            ops: fc.array(
              fc.oneof(
                fc.record({
                  op: fc.constant("set" as const),
                  path: fc.constantFrom(
                    ["overall"],
                    ["sections", "writing"],
                    ["verified"],
                    ["verified", "fields"],
                    ["type"],
                    ["title"],
                    ["expires"],
                    ["status"],
                    ["supersedes"],
                  ),
                  value: fc.oneof(
                    fc.integer({ min: 0, max: 9 }),
                    fc.constantFrom(
                      "Award",
                      "x",
                      ["overall"],
                      { by: "agent" },
                      "ielts-2025-03.md",
                      "IELTS-2025-03.md",
                      "x.md",
                    ),
                  ),
                }),
                fc.record({
                  op: fc.constant("unset" as const),
                  path: fc.constantFrom(
                    ["overall"],
                    ["sections"],
                    ["verified"],
                    ["verified", "fields"],
                    ["type"],
                    ["title"],
                    ["supersedes"],
                  ),
                }),
                fc.record({
                  op: fc.constant("section" as const),
                  heading: fc.constant("Notes"),
                  content: fc.constantFrom("a\n", "b\n"),
                }),
              ),
              { minLength: 1, maxLength: 3 },
            ),
          }),
          fc.record({ kind: fc.constant("delete" as const) }),
          fc.record({ kind: fc.constant("restore" as const) }),
          fc.record({
            kind: fc.constantFrom(
              "create-verified" as const,
              "create-superseding" as const,
              "create-plain" as const,
            ),
          }),
          fc.record({ kind: fc.constant("undo" as const), pick: fc.nat() }),
        ),
      }),
      { maxLength: 12 },
    );

    fc.assert(
      fc.property(actions, (steps) => {
        const dir = `r${++round}/`;
        const ids = {
          ielts: ulid(T0 + round * 3),
          tum: ulid(T0 + round * 3 + 1),
          bridge: ulid(T0 + round * 3 + 2),
        };
        const ieltsRaw = raw(fixtures, IELTS).replace(/^id: .*$/m, `id: ${ids.ielts}`);
        const tumRaw = raw(fixtures, TUM).replace(/^id: .*$/m, `id: ${ids.tum}`);
        const ieltsPath = `${dir}${IELTS}`;
        withApproval(
          sql,
          {
            op: "create",
            path: `${dir}facts/tests/ielts-2025-03.md`,
            raw: [
              "---",
              `id: ${ulid(LATER)}`,
              "type: TestScore",
              "test: ielts-academic",
              "overall: 7",
              "date: 2025-03-08",
              "verified: {by: human, fields: [overall]}",
              "---",
              "",
            ].join("\n"),
            class: "sensitive",
          },
          human(LATER),
        );
        const created = withApproval(
          sql,
          { op: "create", path: ieltsPath, raw: ieltsRaw, class: "sensitive" },
          { ...human(LATER), runId: `${dir}verify` },
        );
        applied(
          mutate(sql, { op: "create", path: `${dir}${TUM}`, raw: tumRaw, class: "normal" }, human(LATER)),
        );
        withApproval(
          sql,
          {
            op: "create",
            path: `${dir}facts/tests/bridge.md`,
            raw: [
              "---",
              `id: ${ids.bridge}`,
              "type: TestScore",
              "test: ielts-academic",
              "overall: 6",
              "date: 2025-09-13",
              "supersedes: IELTS-2025-03.md",
              "---",
              "",
            ].join("\n"),
            class: "sensitive",
          },
          human(LATER),
        );
        const runs = [created.runId];
        const spent = approve(
          sql,
          held(mutate(sql, patchOf(sql, ids.ielts, [set("overall", 1)]), agent(LATER))),
        );
        mutate(sql, patchOf(sql, ids.ielts, [set("overall", 1)]), { ...agent(LATER), approvalId: spent });
        withApproval(
          sql,
          patchOf(sql, ids.ielts, [
            set("overall", 8),
            set("verified", { by: "human", fields: ["overall", "sections"] }),
          ]),
          agent(LATER),
        );
        const otherPlan = approve(
          sql,
          held(mutate(sql, patchOf(sql, ids.ielts, [set("overall", 2.5)]), agent(LATER))),
        );
        const unsignedReview = startReview(sql, [ids.ielts, ids.tum], "human", LATER);
        const otherReview = startReview(sql, [ulid(LATER)], "human", LATER);
        ok("review" in openReview(sql, otherReview, "human", signed(), LATER));
        const expiredReview = startReview(sql, [ids.ielts], "human", LATER - REVIEW_MS - 2);
        ok("review" in openReview(sql, expiredReview, "human", signed(), LATER - REVIEW_MS - 1));
        const sitesReview = startReview(sql, [ids.ielts, ids.tum], "client:site", LATER);
        ok("review" in openReview(sql, sitesReview, "client:site", signed(), LATER));
        const grants = {
          none: {},
          bogus: { approvalId: "made-up" },
          spent: { approvalId: spent },
          "other-plan": { approvalId: otherPlan },
          "unsigned-review": { review: unsignedReview },
          "other-review": { review: otherReview },
          "expired-review": { review: expiredReview },
          "someone-elses-review": { review: sitesReview },
        };

        let made = 0;
        const before = verifiedSet(sql);
        for (const step of steps) {
          const ctx: Context = { actor: step.actor, now: LATER, ...grants[step.grant] };
          const noteId = ids[step.target];
          const note = getNote(sql, noteId);
          ok(note);
          const { action } = step;
          const fresh = (lines: Array<string>) =>
            [
              "---",
              `id: ${ulid(LATER)}`,
              ...lines,
              "test: ielts-academic",
              "date: 2026-12-01",
              "---",
              "",
            ].join("\n");
          const path = `${dir}facts/tests/new-${++made}.md`;
          const mutation: Mutation | undefined =
            action.kind === "patch"
              ? { op: "patch", noteId, baseRev: note.rev, ops: action.ops }
              : action.kind === "delete"
                ? { op: "delete", noteId, baseRev: note.rev }
                : action.kind === "restore"
                  ? { op: "put", noteId, baseRev: note.rev, raw: note.raw }
                  : action.kind === "create-verified"
                    ? {
                        op: "create",
                        path,
                        raw: fresh([
                          "type: TestScore",
                          "overall: 9",
                          "verified: {by: agent, fields: [overall]}",
                        ]),
                        class: "sensitive",
                      }
                    : action.kind === "create-superseding"
                      ? {
                          op: "create",
                          path,
                          raw: fresh(["type: TestScore", "overall: 9", "supersedes: ielts-2026-11.md"]),
                          class: "sensitive",
                        }
                      : action.kind === "create-plain"
                        ? {
                            op: "create",
                            path,
                            raw: fresh(["type: TestScore", "overall: 9"]),
                            class: "sensitive",
                          }
                        : undefined;
          const count = () => sql.all<{ n: number }>("SELECT count(*) AS n FROM proposals")[0]?.n;
          const seq = currentSeq(sql);
          const proposals = count();
          const result =
            mutation !== undefined
              ? mutate(sql, mutation, ctx)
              : undoRun(sql, runs[action.kind === "undo" ? action.pick % runs.length : 0] ?? "", ctx);
          if (result.status === "needsApproval") {
            same([currentSeq(sql), count()], [seq, proposals]);
          } else if ("runId" in result) runs.push(result.runId);
          same(verifiedSet(sql), before, JSON.stringify(step));
        }
      }),
      { numRuns: 40, includeErrorInReport: true },
    );
  },
};
