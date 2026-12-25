import { purgeFiles } from "./jobs.ts";
import { deepEqual, holdsGrades, NoteParseError, parseNote, patch, PatchError, splitNote } from "@kipi/core";
import type { Diff, Fields, PatchOp, PlanItem } from "@kipi/core";

import { BULK_DELETE, BULK_UPDATE } from "./approvals.ts";
import type { NeedsApproval } from "./approvals.ts";
import { memberName } from "./company.ts";
import { connectionName, connectionOf, isSeat, principalOf } from "./connections.ts";
import { diff, side, stateOf } from "./diff.ts";
import type { State } from "./diff.ts";
import { caughtUp, GITHUB_ACTOR } from "./github.ts";
import { companyBehind } from "./kept.ts";
import type { Action, Proposed } from "./hold.ts";
import { mutate, release, releaseBatch, releaseUndo, undoRun } from "./mutate.ts";
import type { BatchApplied, Context, Forbidden, MutationResult, UndoResult } from "./mutate.ts";
import { fieldsOf, getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { ORCID_ACTOR } from "./orcid.ts";
import { PERSON, project } from "./project.ts";
import type { Principal } from "./project.ts";
import { fromJson, toJson } from "./sql.ts";
import { currentSeq } from "./sync.ts";
import type { Json, Sql } from "./sql.ts";
import { forgetProposed } from "./vault.ts";

interface ProposalBase {
  readonly id: string;
  readonly noteId: string | null;
  readonly actor: string;
  readonly autoApplyAt: number | null;
  readonly status: "open" | "applied" | "rejected" | "withdrawn";
  readonly runId: string | null;
}

type ChangeProposalRow = ProposalBase & {
  readonly kind: "change";
  readonly patch: Json<ReadonlyArray<PlanItem>>;
  readonly action: Json<Action> | null;
};

type ConflictProposalRow = ProposalBase & {
  readonly kind: "conflict";
  readonly patch: Json<Diff>;
  readonly action: null;
};

type SchemaProposalRow = ProposalBase & {
  readonly kind: "schema";
  readonly patch: string;
  readonly action: null;
};

type ProposalRow = ChangeProposalRow | ConflictProposalRow | SchemaProposalRow;

export type Decided =
  | MutationResult
  | BatchApplied
  | UndoResult
  | NeedsApproval
  | Proposed
  | Forbidden
  | { readonly status: "rejected" | "withdrawn" };

const refused = (message: string): Decided => ({
  status: "invalid",
  issues: [{ field: "proposal", message }],
});

const openProposal = (sql: Sql, id: string) =>
  sql.all<ProposalRow>("SELECT * FROM proposals WHERE id = ? AND status = 'open'", id)[0];

const has = (data: object, key: string) => Object.hasOwn(data, key);

function at(now: State, d: Diff): boolean {
  const fields = Object.entries(d.fields).every(
    ([key, change]) =>
      has(now.data, key) === Object.hasOwn(change, "before") && deepEqual(now.data[key], change.before),
  );
  return fields && (!d.body || now.body === (d.body.before ?? "")) && (!d.live || now.live === d.live.before);
}

const towards = (now: State, d: Diff): Diff => ({
  fields: Object.fromEntries(
    Object.entries(d.fields).map(([key, change]) => [
      key,
      {
        ...side("before", has(now.data, key), now.data[key]),
        ...side("after", has(change, "after"), change.after),
      },
    ]),
  ),
  ...(d.body && { body: { before: now.body, after: d.body.after ?? "" } }),
  ...(d.live && { live: { before: now.live, after: d.live.after ?? false } }),
});

function rebases(note: NoteRow, ops: ReadonlyArray<PatchOp>, held: Diff): boolean {
  if (note.deletedAt !== null) return false;
  let raw: string;
  try {
    raw = patch(note.raw, ops);
    const data = fromJson(toJson(parseNote(raw).data));
    const after = diff(stateOf(note), { data, body: splitNote(raw).body, live: true });
    const { class: _class, ...edit } = held;
    return deepEqual(fromJson(toJson(after)), edit);
  } catch (error) {
    if (error instanceof PatchError || error instanceof NoteParseError) return false;
    throw error;
  }
}

function apply(sql: Sql, proposal: ChangeProposalRow, ctx: Context): Decided {
  return sql.transaction((): Decided => {
    if (proposal.action === null) return refused("This proposal has no action to apply.");
    const action = fromJson(proposal.action);
    const run: Context = { ...ctx, ...(proposal.runId !== null && { runId: proposal.runId }) };
    const items = fromJson(proposal.patch);
    let result: Decided;
    if (action.op === "undo") result = releaseUndo(sql, action, items, run);
    else if (action.op === "batch") result = releaseBatch(sql, action.mutations, items, run);
    else {
      let mutation = action;
      const note = mutation.op === "create" ? undefined : getNote(sql, mutation.noteId);
      if (note && mutation.op !== "create" && note.rev !== mutation.baseRev) {
        const d = items.find((item) => item.noteId === note.id)?.patch ?? { fields: {} };
        if (
          mutation.op === "classify" ||
          mutation.op === "move" ||
          (mutation.op === "patch" && rebases(note, mutation.ops, d))
        )
          mutation = { ...mutation, baseRev: note.rev };
        else {
          sql.all(
            "UPDATE proposals SET kind = 'conflict', noteId = ?, patch = ?, action = NULL, autoApplyAt = NULL WHERE id = ?",
            note.id,
            toJson(towards(stateOf(note), d)),
            proposal.id,
          );
          return { status: "conflict", noteId: note.id, rev: note.rev };
        }
      }
      result = release(sql, mutation, items, run);
    }
    if (result.status === "applied")
      sql.all("UPDATE proposals SET status = 'applied', autoApplyAt = NULL WHERE id = ?", proposal.id);
    return result;
  });
}

function pick(sql: Sql, proposal: ConflictProposalRow, ctx: Context): Decided {
  return sql.transaction((): Decided => {
    const note = proposal.noteId === null ? undefined : getNote(sql, proposal.noteId);
    if (!note) return refused("This conflict's note is gone.");
    const d = fromJson(proposal.patch);
    if (!at(stateOf(note), d)) return refused("The note changed since this conflict. Look at it again.");
    let result: MutationResult;
    if (d.live?.after === false)
      result = mutate(sql, { op: "delete", noteId: note.id, baseRev: note.rev }, ctx);
    else {
      let raw = patch(
        note.raw,
        Object.entries(d.fields).map(([key, change]) =>
          change.after !== undefined
            ? { op: "set", path: [key], value: change.after }
            : { op: "unset", path: [key] },
        ),
      );
      if (d.body) raw = raw.slice(0, splitNote(raw).bodyStart) + (d.body.after ?? "");
      result = mutate(sql, { op: "put", noteId: note.id, baseRev: note.rev, raw }, ctx);
    }
    if (result.status === "applied")
      sql.all("UPDATE proposals SET status = 'applied' WHERE id = ?", proposal.id);
    return result;
  });
}

export function decide(sql: Sql, proposalId: string, decision: "accept" | "reject", ctx: Context): Decided {
  if (ctx.connection) return { status: "forbidden", reason: "Only you decide proposals." };
  const proposal = openProposal(sql, proposalId);
  if (!proposal) return refused("No open proposal with that id.");
  if (decision === "reject")
    return sql.transaction(() => {
      sql.all("UPDATE proposals SET status = 'rejected', autoApplyAt = NULL WHERE id = ?", proposal.id);
      forgetProposed(sql, proposal.id);
      purgeFiles(sql, ctx.now);
      return { status: "rejected" };
    });
  if (proposal.kind === "change") {
    const result = apply(sql, proposal, ctx);
    if (result.status === "applied" && "noteId" in result) caughtUp(sql, result.noteId, ctx.now);
    return result;
  }
  if (proposal.kind === "conflict") return pick(sql, proposal, ctx);
  return refused("Schema proposals are decided in organize.");
}

export interface AcceptedAll {
  readonly accepted: number;
  readonly left: ReadonlyArray<{ readonly id: string; readonly why: string }>;
  /** What `undoAccepted` takes back, newest last. */
  readonly runs: ReadonlyArray<string>;
}

function whyLeft(result: Exclude<Decided, { readonly status: "applied" }>): string {
  switch (result.status) {
    case "needsApproval":
      return "This changes a value you verified, so accept it on its own with your passkey.";
    case "conflict":
      return "The note changed since this was proposed, so it's now a conflict for you to pick.";
    case "invalid":
      return result.issues.map((issue) => issue.message).join(" ");
    case "forbidden":
      return result.reason;
    case "proposed":
    case "rejected":
    case "withdrawn":
      return "This change is still waiting.";
  }
}

/**
 * Accepts each change on its own, so one that can't go in leaves the rest accepted. A conflict is the person's pick.
 * One press takes in any number of new notes, but it never deletes one, and it changes no more of the notes already
 * there than one change may without a passkey.
 */
export function acceptAll(sql: Sql, ids: ReadonlyArray<string>, ctx: Context): AcceptedAll | Forbidden {
  if (ctx.connection) return { status: "forbidden", reason: "Only you decide proposals." };
  let accepted = 0;
  let changed = 0;
  const runs = new Set<string>();
  const since = currentSeq(sql);
  const left: Array<{ id: string; why: string }> = [];
  for (const id of new Set(ids)) {
    const proposal = openProposal(sql, id);
    // Decided or withdrawn since the page showed it: nothing is left to say about it.
    if (!proposal) continue;
    if (proposal.kind !== "change") {
      left.push({ id, why: "Two versions disagree, so this one is yours to pick." });
      continue;
    }
    const items = fromJson(proposal.patch);
    if (items.some((item) => item.patch.live?.after === false)) {
      left.push({ id, why: "This deletes a note, so accept it on its own." });
      continue;
    }
    const existing = items.filter((item) => item.baseRev > 0).length;
    if (existing > 0 && changed + existing > BULK_UPDATE) {
      left.push({
        id,
        why: `Up to ${BULK_UPDATE} of the notes you have change at once. Look at what changed, then accept the rest.`,
      });
      continue;
    }
    try {
      const result = decide(sql, id, "accept", ctx);
      if (result.status === "applied") {
        accepted++;
        if ("runId" in result) runs.add(result.runId);
        changed += existing;
      } else left.push({ id, why: whyLeft(result) });
    } catch (error) {
      // oxlint-disable-next-line no-console -- the record's error log: Workers Logs.
      console.error("proposal failed to apply", id, error);
      left.push({ id, why: "This one didn't go through. Try it on its own." });
    }
  }
  // A run some of which was in the record already isn't this press's to take back.
  const mine = [...runs].filter(
    (run) =>
      sql.all(
        `SELECT 1 FROM revisions JOIN changes ON changes.noteId = revisions.noteId AND changes.rev = revisions.rev
         WHERE revisions.runId = ? AND changes.seq <= ? LIMIT 1`,
        run,
        since,
      ).length === 0,
  );
  return { accepted, left, runs: mine };
}

export interface UndoneAll {
  readonly undone: number;
  readonly left: number;
}

/**
 * Takes back what one press accepted, the newest first. A note it made is deleted, and one press deletes no more of
 * those than one change may without a passkey: the rest stay, for the person to delete themselves.
 */
export function undoAccepted(sql: Sql, runs: ReadonlyArray<string>, ctx: Context): UndoneAll | Forbidden {
  if (ctx.connection) return { status: "forbidden", reason: "Only you undo what you accepted." };
  let undone = 0;
  let left = 0;
  let deleted = 0;
  for (const run of new Set(runs.toReversed())) {
    const [{ made } = { made: 0 }] = sql.all<{ made: number }>(
      `SELECT count(*) AS made FROM revisions JOIN notes ON notes.id = revisions.noteId
       WHERE revisions.runId = ? AND revisions.rev = 1 AND notes.deletedAt IS NULL`,
      run,
    );
    if (made > 0 && deleted + made > BULK_DELETE) {
      left++;
      continue;
    }
    const result = undoRun(sql, run, ctx);
    if (result.status === "applied" && result.undone.length > 0 && result.conflicts.length === 0) {
      undone++;
      deleted += made;
    } else left++;
  }
  return { undone, left };
}

export function proposalNotes(
  sql: Sql,
  proposal:
    | Pick<ChangeProposalRow, "kind" | "patch" | "noteId">
    | Pick<ConflictProposalRow, "kind" | "patch" | "noteId">
    | Pick<SchemaProposalRow, "kind" | "patch" | "noteId">,
  reader: Principal,
): Array<string> | undefined {
  if (proposal.kind === "conflict") {
    if (reader.selection) return undefined;
    const note = proposal.noteId === null ? undefined : getNote(sql, proposal.noteId);
    return note && project({ ...note, class: conflictClass(note, fromJson(proposal.patch)) }, reader)
      ? [note.id]
      : undefined;
  }
  if (proposal.kind !== "change") return undefined;
  const items = fromJson(proposal.patch);
  const seen = items.every((item) => {
    const note = getNote(sql, item.noteId);
    if (reader.selection && item.baseRev > 0 && note?.rev !== item.baseRev) return false;
    const after = item.patch.fields["type"] ? item.patch.fields["type"].after : note?.type;
    const gone = note === undefined && item.baseRev > 0 && reader !== PERSON;
    return (
      !gone &&
      project(
        {
          id: item.noteId,
          path: item.patch.path?.after ?? item.path,
          class: item.class,
          type: typeof after === "string" ? after : null,
        },
        reader,
      ) &&
      (note === undefined || project(note, reader))
    );
  });
  return seen ? items.map((item) => item.noteId) : undefined;
}

export interface Pending {
  readonly id: string;
  readonly kind: "change" | "conflict";
  readonly by: string;
  /** Who sent it, whatever name they go by: two can share one. */
  readonly from: string;
  readonly items: ReadonlyArray<PlanItem>;
  readonly autoApplyAt: number | null;
}

function proposer(sql: Sql, actor: string): string {
  if (actor === GITHUB_ACTOR) return "GitHub";
  if (actor === ORCID_ACTOR) return "ORCID";
  const known = companyBehind(sql, actor) ?? memberName(sql, actor);
  if (known !== undefined) return known;
  if (!actor.startsWith("connection:")) return "You";
  const connection = connectionOf(sql, actor);
  return connection ? connectionName(connection) : "A connection you removed";
}

function conflictClass(note: NoteRow, kept: Diff): NoteRow["class"] {
  if (note.class === "sensitive") return "sensitive";
  const data = fieldsOf(note);
  const valuesOn = (key: "before" | "after"): Fields =>
    Object.fromEntries(
      Object.entries(kept.fields).flatMap(([field, c]) => (c[key] === undefined ? [] : [[field, c[key]]])),
    );
  return holdsGrades({ ...data, ...valuesOn("before") }) || holdsGrades({ ...data, ...valuesOn("after") })
    ? "sensitive"
    : "normal";
}

export function pending(sql: Sql, reader: Principal): Array<Pending> {
  return sql
    .all<ProposalRow>("SELECT * FROM proposals WHERE status = 'open' ORDER BY id")
    .flatMap((proposal): Array<Pending> => {
      if (proposal.kind === "schema" || !proposalNotes(sql, proposal, reader)) return [];
      let items: ReadonlyArray<PlanItem>;
      if (proposal.kind === "change") items = fromJson(proposal.patch);
      else {
        const note = proposal.noteId === null ? undefined : getNote(sql, proposal.noteId);
        if (!note) return [];
        const kept = fromJson(proposal.patch);
        const cls = conflictClass(note, kept);
        items = [{ noteId: note.id, baseRev: note.rev, path: note.path, class: cls, patch: kept }];
      }
      return [
        {
          id: proposal.id,
          kind: proposal.kind,
          by: proposer(sql, proposal.actor),
          from: proposal.actor,
          items,
          autoApplyAt: proposal.autoApplyAt,
        },
      ];
    });
}

export const proposalsRev = (sql: Sql): number => counter(sql, "proposals");

export const filesRev = (sql: Sql): number => counter(sql, "files");

const counter = (sql: Sql, key: "proposals" | "files") =>
  Number(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value ?? 0);

export function withdraw(sql: Sql, proposalId: string, ctx: Context): Decided {
  return sql.transaction((): Decided => {
    // A member's agents share their seat, so one that only reads, or can't see owners' notes, answers for no other.
    if (ctx.connection && isSeat(ctx.connection) && ctx.connection.level === "read")
      return refused("This agent can only read here.");
    if (ctx.connection && (ctx.connection.selection || isSeat(ctx.connection))) {
      const [proposal] = sql.all<ProposalRow>("SELECT * FROM proposals WHERE id=?", proposalId);
      if (!proposal || !proposalNotes(sql, proposal, principalOf(ctx.connection)))
        return refused("No open proposal of yours with that id.");
    }
    const [row] = sql.all<{ id: string }>(
      "UPDATE proposals SET status = 'withdrawn', autoApplyAt = NULL WHERE id = ? AND actor = ? AND status = 'open' RETURNING id",
      proposalId,
      ctx.actor,
    );
    if (!row) return refused("No open proposal of yours with that id.");
    forgetProposed(sql, row.id);
    purgeFiles(sql, ctx.now);
    return { status: "withdrawn" };
  });
}

export function releaseDue(sql: Sql, now: number): void {
  const due = sql.all<ChangeProposalRow>(
    `SELECT * FROM proposals WHERE status = 'open' AND kind = 'change' AND autoApplyAt <= ?
     ORDER BY autoApplyAt, id`,
    now,
  );
  for (const proposal of due) {
    const connection = connectionOf(sql, proposal.actor);
    let result: Decided | undefined;
    try {
      if (connection?.level === "write")
        result = apply(sql, proposal, { actor: proposal.actor, now, connection });
    } catch (error) {
      // oxlint-disable-next-line no-console -- the record's error log: Workers Logs, or the daemon's log on a laptop.
      console.error("held proposal failed to apply", proposal.id, error);
    }
    if (result?.status !== "applied" && result?.status !== "conflict")
      sql.all("UPDATE proposals SET autoApplyAt = NULL WHERE id = ?", proposal.id);
  }
}
