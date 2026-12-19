// Proposals (contract §3): held changes, a propose-level connection's changes, and conflicts. Only the person
// decides them; a connection may withdraw its own. A held change applies on its own once its hold runs out, if
// its connection still exists at write level; otherwise it waits for the person. Turning one down takes any secret
// it brought in (a passport's number) with it.
import { purgeFiles } from "./jobs.ts";
import {
  deepEqual,
  holdsGrades,
  NoteParseError,
  parseNote,
  patch,
  PatchError,
  splitNote,
} from "@brainiac/core";
import type { Diff, PatchOp, PlanItem, YamlValue } from "@brainiac/core";

import type { NeedsApproval } from "./approvals.ts";
import { connectionName, connectionOf, principalOf } from "./connections.ts";
import { diff, side, stateOf } from "./diff.ts";
import type { State } from "./diff.ts";
import { caughtUp, GITHUB_ACTOR } from "./github.ts";
import type { Action, Proposed } from "./hold.ts";
import { mutate, release, releaseBatch, releaseUndo } from "./mutate.ts";
import type { BatchApplied, Context, Forbidden, MutationResult, UndoResult } from "./mutate.ts";
import { getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { ORCID_ACTOR } from "./orcid.ts";
import { PERSON, project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";
import { forgetProposed } from "./vault.ts";

interface ProposalRow {
  readonly id: string;
  readonly noteId: string | null;
  /** A `change` proposal's plan (`PlanItem[]`); a `conflict` proposal's `Diff`. */
  readonly patch: string;
  readonly actor: string;
  readonly autoApplyAt: number | null;
  readonly status: "open" | "applied" | "rejected" | "withdrawn";
  readonly kind: "change" | "conflict" | "schema";
  readonly action: string | null;
  readonly runId: string | null;
}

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

/** Whether the note is still where `d` started: each field, the body and its existence as `d.before` has them. */
function at(now: State, d: Diff): boolean {
  const fields = Object.entries(d.fields).every(
    ([key, change]) =>
      has(now.data, key) === Object.hasOwn(change, "before") && deepEqual(now.data[key], change.before),
  );
  return fields && (!d.body || now.body === (d.body.before ?? "")) && (!d.live || now.live === d.live.before);
}

/** From the note as it is now to where `d` would take it: a conflict for the person to pick. */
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

/**
 * Whether a held field patch, replayed on the note as it is now, does exactly what was held. An op that did
 * nothing then (a field set to the value it had) may undo someone's edit now, so the whole effect must match.
 */
function rebases(note: NoteRow, ops: ReadonlyArray<PatchOp>, held: Diff): boolean {
  if (note.deletedAt !== null) return false;
  let raw: string;
  try {
    raw = patch(note.raw, ops);
    const data: unknown = JSON.parse(JSON.stringify(parseNote(raw).data));
    const after = diff(stateOf(note), { data: data as State["data"], body: splitNote(raw).body, live: true });
    // The class a write gives (grades made sensitive) isn't the patch's: `release` checks the whole effect.
    const { class: _class, ...edit } = held;
    return deepEqual(JSON.parse(JSON.stringify(after)), edit);
  } catch (error) {
    if (error instanceof PatchError || error instanceof NoteParseError) return false;
    throw error;
  }
}

/**
 * Runs a change proposal's action, as `ctx` (the person accepting it, or its connection when its hold ran out). A
 * note changed since the proposal was made takes it only if it is a field patch that still does exactly what was
 * held; otherwise the proposal becomes a conflict for the person.
 */
function apply(sql: Sql, proposal: ProposalRow, ctx: Context): Decided {
  return sql.transaction((): Decided => {
    const action: Action = JSON.parse(proposal.action ?? "null");
    const run: Context = { ...ctx, ...(proposal.runId !== null && { runId: proposal.runId }) };
    const items: Array<PlanItem> = JSON.parse(proposal.patch);
    let result: Decided;
    if (action.op === "undo") result = releaseUndo(sql, action, items, run);
    else if (action.op === "batch") result = releaseBatch(sql, action.mutations, items, run);
    else {
      let mutation = action;
      const note = mutation.op === "create" ? undefined : getNote(sql, mutation.noteId);
      if (note && mutation.op !== "create" && note.rev !== mutation.baseRev) {
        const d = items.find((item) => item.noteId === note.id)?.patch ?? { fields: {} };
        // A class change or a move doesn't depend on the text, so it goes onto the note as it is now, like a field
        // patch that still does what was held. A move whose rewrites came out differently then waits again.
        if (
          mutation.op === "classify" ||
          mutation.op === "move" ||
          (mutation.op === "patch" && rebases(note, mutation.ops, d))
        )
          mutation = { ...mutation, baseRev: note.rev };
        else {
          // Named by its note: a held change with the questions it tightens (`tightenGrades`) planned none.
          sql.all(
            "UPDATE proposals SET kind = 'conflict', noteId = ?, patch = ?, action = NULL, autoApplyAt = NULL WHERE id = ?",
            note.id,
            JSON.stringify(towards(stateOf(note), d)),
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

/** Writes a conflict's kept-out side (`after`) onto its note, if the note is still where the conflict left it. */
function pick(sql: Sql, proposal: ProposalRow, ctx: Context): Decided {
  return sql.transaction((): Decided => {
    const note = proposal.noteId === null ? undefined : getNote(sql, proposal.noteId);
    if (!note) return refused("This conflict's note is gone.");
    const d: Diff = JSON.parse(proposal.patch);
    if (!at(stateOf(note), d)) return refused("The note changed since this conflict. Look at it again.");
    let result: MutationResult;
    if (d.live?.after === false)
      result = mutate(sql, { op: "delete", noteId: note.id, baseRev: note.rev }, ctx);
    else {
      let raw = patch(
        note.raw,
        Object.entries(d.fields).map(([key, change]) =>
          has(change, "after")
            ? { op: "set", path: [key], value: change.after as YamlValue }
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

/**
 * The person accepts or rejects a proposal. Accepting applies it now as the person's own change, in its author's
 * run; the proposal keeps who made it. The approval list still binds: a `needsApproval` is signed (or covered by
 * the person's review session), then accepted again.
 * Accepting a conflict writes its kept-out side. No connection may decide.
 */
export function decide(sql: Sql, proposalId: string, decision: "accept" | "reject", ctx: Context): Decided {
  if (ctx.connection) return { status: "forbidden", reason: "Only you decide proposals." };
  const proposal = openProposal(sql, proposalId);
  if (!proposal) return refused("No open proposal with that id.");
  if (decision === "reject")
    return sql.transaction(() => {
      sql.all("UPDATE proposals SET status = 'rejected', autoApplyAt = NULL WHERE id = ?", proposal.id);
      forgetProposed(sql, proposal.id);
      // A re-upload's sidecar turned down after its file's last tombstone went: nothing else wakes the purge for it.
      purgeFiles(sql, ctx.now);
      return { status: "rejected" };
    });
  if (proposal.kind === "change") {
    const result = apply(sql, proposal, ctx);
    // A GitHub project accepted after its repo changed catches up to what GitHub said last.
    if (result.status === "applied" && "noteId" in result) caughtUp(sql, result.noteId, ctx.now);
    return result;
  }
  if (proposal.kind === "conflict") return pick(sql, proposal, ctx);
  return refused("Schema proposals are decided in organize.");
}

/**
 * The notes a proposal would change, if `reader` may see every one of them, as proposed and as it is now (a note
 * made sensitive since hides its proposals too); `undefined` otherwise, and for a schema proposal.
 */
export function proposalNotes(
  sql: Sql,
  proposal: Pick<ProposalRow, "kind" | "patch" | "noteId">,
  reader: Principal,
): Array<string> | undefined {
  if (proposal.kind === "conflict") {
    if (reader.selection) return undefined;
    const note = proposal.noteId === null ? undefined : getNote(sql, proposal.noteId);
    return note && project({ ...note, class: conflictClass(note, JSON.parse(proposal.patch)) }, reader)
      ? [note.id]
      : undefined;
  }
  if (proposal.kind !== "change") return undefined;
  const items: Array<PlanItem> = JSON.parse(proposal.patch);
  const seen = items.every((item) => {
    const note = getNote(sql, item.noteId);
    if (reader.selection && item.baseRev > 0 && note?.rev !== item.baseRev) return false;
    const after = item.patch.fields["type"] ? item.patch.fields["type"].after : note?.type;
    // A note gone from the record (purged after its 30 days) can't say who may read it now: only a note the
    // proposal creates is judged by its plan alone, or the person, who sees every class.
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

/** An open proposal as the person decides it on the site. */
export interface Pending {
  readonly id: string;
  readonly kind: "change" | "conflict";
  /** Who proposed it, in the person's words: GitHub, an agent's host, their laptop. */
  readonly by: string;
  /**
   * What accepting it does to each note, before and after. A conflict's is its kept-out side over the note as it is
   * now, at the note's current revision.
   */
  readonly items: ReadonlyArray<PlanItem>;
  /** When a held change applies on its own; null when it waits for the person. */
  readonly autoApplyAt: number | null;
}

/** Who made a proposal, from its actor, for the person to recognise. */
function proposer(sql: Sql, actor: string): string {
  if (actor === GITHUB_ACTOR) return "GitHub";
  if (actor === ORCID_ACTOR) return "ORCID";
  if (!actor.startsWith("connection:")) return "You";
  const connection = connectionOf(sql, actor);
  return connection ? connectionName(connection) : "A connection you removed";
}

/**
 * A conflict's class: its note's, or sensitive when either side of it holds grades (contract §5), since it shows
 * both. The note may still be normal: the grade it brought never landed.
 */
function conflictClass(note: NoteRow, kept: Diff): NoteRow["class"] {
  if (note.class === "sensitive") return "sensitive";
  const data = JSON.parse(note.fm);
  const valuesOn = (key: "before" | "after") =>
    Object.fromEntries(Object.entries(kept.fields).map(([field, c]) => [field, c[key]]));
  return holdsGrades({ ...data, ...valuesOn("before") }) || holdsGrades({ ...data, ...valuesOn("after") })
    ? "sensitive"
    : "normal";
}

/** Every open proposal `reader` may see, oldest first, with what it would change. Schema proposals are organize's. */
export function pending(sql: Sql, reader: Principal): Array<Pending> {
  return sql
    .all<ProposalRow>("SELECT * FROM proposals WHERE status = 'open' ORDER BY id")
    .flatMap((proposal): Array<Pending> => {
      if (proposal.kind === "schema" || !proposalNotes(sql, proposal, reader)) return [];
      let items: Array<PlanItem>;
      if (proposal.kind === "change") items = JSON.parse(proposal.patch);
      else {
        const note = proposal.noteId === null ? undefined : getNote(sql, proposal.noteId);
        if (!note) return [];
        const kept: Diff = JSON.parse(proposal.patch);
        const cls = conflictClass(note, kept);
        items = [{ noteId: note.id, baseRev: note.rev, path: note.path, class: cls, patch: kept }];
      }
      return [
        {
          id: proposal.id,
          kind: proposal.kind,
          by: proposer(sql, proposal.actor),
          items,
          autoApplyAt: proposal.autoApplyAt,
        },
      ];
    });
}

/** Counts every change to any proposal (a trigger keeps it): when it moves, the person's open lists are stale. */
export const proposalsRev = (sql: Sql): number => counter(sql, "proposals");

/** Counts every change to any file (a trigger keeps it): when it moves, the person's open file lists are stale. */
export const filesRev = (sql: Sql): number => counter(sql, "files");

const counter = (sql: Sql, key: "proposals" | "files") =>
  Number(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value ?? 0);

/** Withdraws one of the caller's own open proposals; nothing more is in an agent's hands. */
export function withdraw(sql: Sql, proposalId: string, ctx: Context): Decided {
  return sql.transaction((): Decided => {
    if (ctx.connection?.selection) {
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

/**
 * Applies held changes whose hold has run out, each with its connection's current grants. One whose connection
 * is gone or below write, or that can't apply as it stands, waits for the person instead.
 */
export function releaseDue(sql: Sql, now: number): void {
  const due = sql.all<ProposalRow>(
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
      // A bug, not a refusal: it rolled back. The person gets it rather than every alarm failing on it.
      // oxlint-disable-next-line no-console -- the record's error log: Workers Logs, or the daemon's log on a laptop.
      console.error("held proposal failed to apply", proposal.id, error);
    }
    if (result?.status !== "applied" && result?.status !== "conflict")
      sql.all("UPDATE proposals SET autoApplyAt = NULL WHERE id = ?", proposal.id);
  }
}
