import { createHash } from "node:crypto";

import {
  areaClass,
  BUILT_IN_TYPES,
  deepEqual,
  findClash,
  GRADE_FIELDS,
  holdsGrades,
  isRelationPath,
  isUlid,
  NO_MANIFEST,
  NoteParseError,
  normalizePath,
  parseManifest,
  parseNote,
  patch,
  PatchError,
  PathError,
  pathKey,
  relationTo,
  resolveRelation,
  splitNote,
  ulid,
  validate,
} from "@brainiac/core";
import type { Diff, Issue, Path, PatchOp, PlanItem, YamlValue } from "@brainiac/core";

import { pend, planOf, relationResolver, relationTarget, settle } from "./approvals.ts";
import type { Effect, Grant, NeedsApproval, Unsigned } from "./approvals.ts";
import { canSee, principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { PERSON, project } from "./project.ts";
import type { Principal } from "./project.ts";
import { diff, side, stateOf } from "./diff.ts";
import type { State } from "./diff.ts";
import { DAY_MS, holds, manifestOf, recordHeld } from "./hold.ts";
import type { Action, Proposed } from "./hold.ts";
import { enqueue } from "./jobs.ts";
import { attachmentPath, getNote, otherSidecars, putNote, TOMBSTONE_MS } from "./notes.ts";
import type { NoteClass, NoteRow } from "./notes.ts";
import { changeTypes, brokenNotes, revertTypes } from "./organize.ts";
import type { TypeChange } from "./organize.ts";
import { overLimit } from "./plan.ts";
import { gainsGrades, resumeIssue } from "./privacy.ts";
import { chunkNote, putChunks, refreshChunks } from "./search.ts";
import type { Sql } from "./sql.ts";

/**
 * Who is changing the record, and when. Every mutation belongs to a run, so it can be undone with its run.
 * The grant (`approvalId`, `review`) is only a reference: it lets a change through only if a passkey signed
 * exactly its effect, or opened a review session over its notes.
 */
export interface Context extends Grant {
  /** For example `human` or `connection:<id>`; recorded on the revision and the change. */
  readonly actor: string;
  /** Groups the changes an agent or `organize` made together; a mutation without one is its own run. */
  readonly runId?: string;
  readonly now: number;
  /**
   * The connection a change comes through Brainiac's tools on, loaded by the record from its own table: its
   * level, sensitive scope and hold window apply. Absent for the person on the site, and for sync, whose file
   * edits are unattributed (contract §3): those skip the hold, never the approval list.
   */
  readonly connection?: Connection;
  /**
   * What the sender may read, for a sync edit (which carries no connection): it decides only what an answer may
   * say about notes the sender can't see, never the level or the hold.
   */
  readonly reader?: Principal;
  /**
   * For a sync edit: the socket speaks for a read-level connection, so the record refuses every change it sends.
   * Propose and write connections' file edits sync as unattributed ones, with no hold (contract §3).
   */
  readonly readOnly?: boolean;
}

/** The connection's level doesn't allow the change at all. */
export interface Forbidden {
  readonly status: "forbidden";
  readonly reason: string;
}

export type Mutation =
  /** A new note. Its ULID is the `id` in its front-matter. */
  | {
      readonly op: "create";
      readonly path: string;
      readonly raw: string;
      readonly class: NoteClass;
      /** A migration is giving bytes already in the record their first sidecar. */
      readonly existingUpload?: true;
    }
  | {
      readonly op: "patch";
      readonly noteId: string;
      readonly baseRev: number;
      readonly ops: ReadonlyArray<PatchOp>;
    }
  /** Sets a note's whole text, as a sync client sends it. On a deleted note it restores the note with that text. */
  | {
      readonly op: "put";
      readonly noteId: string;
      readonly baseRev: number;
      readonly raw: string;
      readonly path?: string;
    }
  /** Leaves a tombstone for 30 days; undoing the run restores it. */
  | { readonly op: "delete"; readonly noteId: string; readonly baseRev: number }
  /**
   * Sets a note's privacy class. Making it sensitive takes it out of the normal index in this transaction;
   * making it normal loosens privacy, which needs its own passkey signature (contract §4).
   */
  | { readonly op: "classify"; readonly noteId: string; readonly baseRev: number; readonly class: NoteClass }
  /**
   * Moves a note to `path`. Its own relative relations and body links, and every live note's that names it, are
   * rewritten in the same run so each still points where it did; a sidecar's file moves with it (`fileMove`).
   */
  | { readonly op: "move"; readonly noteId: string; readonly baseRev: number; readonly path: string };

export type MutationResult =
  | {
      readonly status: "applied";
      readonly noteId: string;
      readonly rev: number;
      readonly seq: number;
      readonly runId: string;
    }
  /** `baseRev` is not the note's current revision. */
  | { readonly status: "conflict"; readonly noteId: string; readonly rev: number }
  | { readonly status: "invalid"; readonly issues: ReadonlyArray<Issue> }
  /** Nothing was written: the effect needs a passkey signature over `planHash` (contract §4). */
  | NeedsApproval
  /** Nothing was written yet: the change waits as a proposal, held or for the person to decide. */
  | Proposed
  | Forbidden;

interface Change<T> {
  readonly before?: T;
  readonly after?: T;
}

/** The notes one transaction wrote, each as it started, for judging the transaction's effect at its end. */
type Started = Map<string, NoteRow | undefined>;

type Invalid = Extract<MutationResult, { readonly status: "invalid" }>;

/** What a plan does, whatever revision it started from: a rebased release starts from a later one. */
const effectOf = (items: ReadonlyArray<PlanItem>) =>
  JSON.parse(
    JSON.stringify(
      items.map((item) => ({ noteId: item.noteId, path: item.path, class: item.class, patch: item.patch })),
    ),
  );

/** Thrown to roll back a transaction whose effect needs an approval it doesn't have, or waits as a proposal. */
class Held extends Error {
  readonly verdict:
    | Unsigned
    | Invalid
    | { readonly autoApplyAt: number | null; readonly effects: Array<Effect> };
  constructor(verdict: Held["verdict"]) {
    super("held");
    this.verdict = verdict;
  }
}

const supersedesOf = (note: NoteRow | undefined): unknown =>
  note && note.deletedAt === null ? JSON.parse(note.fm)["supersedes"] : undefined;

/**
 * Whether an effect adds, redirects or removes a `supersedes` edge whose target `reader` can't see. For a reader
 * that can't see every note (no sensitive scope, or a type scope) a missing target counts too, so a hidden note there and none get the same answer,
 * never one that says the hidden note is verified or of a held type.
 */
function blindEdge(sql: Sql, reader: Principal, { before, after }: Effect): boolean {
  const was = supersedesOf(before);
  const is = supersedesOf(after);
  if (deepEqual(was, is) && before?.path === after.path) return false;
  const blind = (from: NoteRow | undefined, relation: unknown) => {
    if (relation === undefined) return false;
    const target = relationTarget(sql, from, relation);
    // A reader that can't see every note can't tell a hidden target from a missing one, so both are blind to it.
    return target
      ? !project(target, reader)
      : !reader.sensitive || reader.types !== undefined || !!reader.selection;
  };
  return blind(before, was) || blind(after, is);
}

/** An application's statuses once the portal has its files: the drafts sent with it stay as they were sent. */
const SENT = new Set(["submitted", "interview", "decision"]);

/**
 * The application a change to a Draft would alter after it was sent (docs/product/features/applications.md):
 * submitted versions are frozen. A new version is a new Draft; moving the application back to preparing thaws it.
 * The application is read as the run found it, so moving, changing or deleting it in the same run freezes as well.
 */
function frozenBy(
  sql: Sql,
  { before, after }: Effect,
  started: Started,
  reader: Principal,
): NoteRow | undefined {
  if (!before || before.deletedAt !== null || before.type !== "Draft") return undefined;
  // Unchanged, or only made more private: a sent version still says what it said.
  if (
    after.raw === before.raw &&
    after.path === before.path &&
    (after.class === before.class || after.class === "sensitive") &&
    after.deletedAt === null
  )
    return undefined;
  const relation: unknown = JSON.parse(before.fm)["for"];
  if (typeof relation !== "string") return undefined;
  let key: string | undefined;
  try {
    key = isUlid(relation) ? undefined : pathKey(resolveRelation(before.path, relation));
  } catch (error) {
    if (!(error instanceof PathError)) throw error;
  }
  const found = [...started.values()].find(
    (note) =>
      note !== undefined &&
      note.deletedAt === null &&
      (isUlid(relation) ? note.id === relation : key !== undefined && pathKey(note.path) === key),
  );
  const application = found ?? relationTarget(sql, before, relation);
  // Whether a linked application exists or was submitted is private too.
  if (reader.selection && !project(application, reader))
    throw new Held(invalid("note", "Cannot change this draft."));
  if (application?.type !== "Application" || !SENT.has(String(JSON.parse(application.fm)["status"])))
    return undefined;
  // A move of the application rewrites `for` to follow it: the draft still says what it said.
  const { for: was, ...rest } = JSON.parse(before.fm);
  const { for: is, ...now } = JSON.parse(after.fm);
  const followed =
    was !== is &&
    after.deletedAt === null &&
    after.path === before.path &&
    deepEqual(rest, now) &&
    splitNote(after.raw).body === splitNote(before.raw).body &&
    relationTarget(sql, after, is)?.id === application.id;
  return followed ? undefined : application;
}

/**
 * Runs `fn` in its own transaction (a savepoint inside the caller's), then judges what it did to each note it
 * wrote. Without the approval that effect needs, every write is rolled back and the result says what to sign.
 * A connection's change then waits as a proposal if its level or the hold window says so: rolled back too, and
 * recorded with the `action` that applies it once released. `released` is the plan of a proposal being applied:
 * the release applies exactly that, or nothing.
 */
function judged<T extends { readonly status: string }>(
  sql: Sql,
  ctx: Context,
  scope: "change" | "undo" | "organize",
  action: Action,
  released: ReadonlyArray<PlanItem> | undefined,
  fn: (started: Started) => T,
  /** What `fn` did besides notes, read once it's done: a manifest change, which the plan signs too. */
  extra: () => ReadonlyArray<PlanItem> = () => [],
): T | NeedsApproval | Proposed | Forbidden | Invalid {
  const { connection } = ctx;
  if (connection?.level === "read") return { status: "forbidden", reason: "This connection can only read." };
  // The proposal is recorded in the same transaction the change rolled back in, so a crash keeps neither or both.
  return sql.transaction(() => {
    try {
      return sql.transaction(() => {
        const started: Started = new Map();
        const result = fn(started);
        const effects: Array<Effect> = [...started].flatMap(([id, before]) => {
          const after = getNote(sql, id);
          return after ? [{ before, after }] : [];
        });
        const reader = connection ? principalOf(connection) : (ctx.reader ?? PERSON);
        // Check the whole effect, including link rewrites, implicit classifications and restores.
        // A client must never turn a guessed file path into an authorized sidecar.
        if (
          reader.selection &&
          (scope !== "change" ||
            effects.some(
              ({ before, after }) =>
                // Reclassification can implicitly rewrite Questions outside the selection.
                (before && (before.class !== after.class || !project(before, reader))) ||
                !project(after, reader) ||
                (before && attachmentPath(before)) !== attachmentPath(after) ||
                (attachmentPath(after) && before?.type !== after.type),
            ))
        )
          throw new Held({
            status: "invalid",
            issues: [{ field: "note", message: "This change is outside the connection’s selection." }],
          });
        // The record moved under a held change so that it would now do something else (an undo with fewer
        // conflicts than it had): the person looks again rather than the release doing what nobody saw.
        if (released && !deepEqual(effectOf(planOf(effects)), effectOf(released)))
          throw new Held({
            status: "invalid",
            issues: [
              {
                field: "proposal",
                message:
                  "The record changed since this was held. Reject it, and make the change again if it's still wanted.",
              },
            ],
          });
        for (const effect of effects) {
          if (effect.after.type === "Draft" && effect.after.deletedAt === null) {
            const message = resumeIssue(sql, effect.after, effect.before, reader);
            if (message) throw new Held({ status: "invalid", issues: [{ field: "claims", message }] });
          }
          // Two devices may pick opposite winners. Check the other side inside the same transaction.
          if (ctx.review && !connection) {
            const target = supersedesOf(effect.after);
            const expected = JSON.parse(effect.after.fm)["supersedes_rev"];
            const prior = JSON.parse(effect.before?.fm ?? "{}")["supersedes_rev"];
            // Undo of a reconfirmation restores an older, visibly unresolved decision.
            if (
              typeof target === "string" &&
              typeof expected === "number" &&
              (target !== supersedesOf(effect.before) || typeof prior !== "number" || expected > prior)
            ) {
              const other = relationTarget(sql, effect.after, target);
              if (
                !other ||
                other.rev !== expected ||
                other.class !== effect.after.class ||
                other.id === effect.after.id
              )
                throw new Held({
                  status: "invalid",
                  issues: [
                    { field: "supersedes", message: "The other note changed. Review both notes again." },
                  ],
                });
            }
          }
          const application = frozenBy(sql, effect, started, reader);
          if (application)
            throw new Held({
              status: "invalid",
              issues: [
                {
                  field: "status",
                  // Never the application's title: the caller may not see it (a sensitive application).
                  message: `${effect.before?.path} is the version sent with its application, so it stays as it was. Write a new version, or move the application back to preparing first.`,
                },
              ],
            });
        }
        if (reader !== PERSON && effects.some((effect) => blindEdge(sql, reader, effect)))
          throw new Held({
            status: "invalid",
            issues: [
              { field: "supersedes", message: "supersedes must name a note this connection can see." },
            ],
          });
        const verdict = settle(sql, effects, ctx, scope, extra());
        if (verdict === "signed" || !connection || released || effects.length === 0) {
          if (typeof verdict === "object") throw new Held(verdict);
          return result;
        }
        // A propose-level connection's every change waits for the person, who meets any approval it needs then.
        if (connection.level === "propose") throw new Held({ autoApplyAt: null, effects });
        if (verdict) throw new Held(verdict);
        if (connection.holdDays > 0) {
          const manifest = manifestOf(sql);
          if (effects.some((effect) => holds(sql, manifest, effect)))
            throw new Held({ autoApplyAt: ctx.now + connection.holdDays * DAY_MS, effects });
        }
        return result;
      });
    } catch (error) {
      if (!(error instanceof Held)) throw error;
      // The plan is kept for the person to sign on the site, wherever the change came from.
      if ("status" in error.verdict)
        return error.verdict.status === "needsApproval"
          ? pend(sql, error.verdict, ctx.actor, ctx.now)
          : error.verdict;
      return recordHeld(
        sql,
        action,
        planOf(error.verdict.effects),
        ctx,
        error.verdict.autoApplyAt,
        ulid(ctx.now),
      );
    }
  });
}

/**
 * Makes `note` sensitive, with the questions about it, when the write from `before` left it holding grades it
 * didn't (`gainsGrades`). A revision of its own, as every class change is, so undoing the run takes back the edit
 * and leaves the class (`undoing`). The last write's result, or none.
 */
function tightenGrades(
  sql: Sql,
  started: Started,
  ctx: Context,
  runId: string,
  noteId: string,
  before: NoteRow | undefined,
): Extract<MutationResult, { status: "applied" }> | undefined {
  const after = getNote(sql, noteId);
  const reader = ctx.reader ?? principalOf(ctx.connection);
  if (!after || !gainsGrades(sql, before, after, started, !!reader.selection)) return undefined;
  const result = write(sql, started, ctx, runId, after, { ...after, class: "sensitive" }, "classify");
  for (const question of questionsAbout(sql, after))
    write(sql, started, ctx, runId, question, { ...question, class: "sensitive" }, "classify");
  return result;
}

/** Whether a question is about a note that holds grades now: it stays as sensitive as that note. */
function aboutGrades(sql: Sql, question: NoteRow, data: Readonly<Record<string, unknown>>): boolean {
  const target = relationTarget(sql, question, data["about"]);
  return target !== undefined && holdsGrades(JSON.parse(target.fm));
}

/** The normal Question notes whose `about` names `note`, deleted ones too: a restore brings back their values. */
const questionsAbout = (sql: Sql, note: NoteRow) => {
  const resolve = relationResolver(sql);
  return sql
    .all<NoteRow>(`SELECT * FROM notes WHERE type = 'Question' AND class = 'normal'`)
    .filter((question) => resolve(question, JSON.parse(question.fm)["about"]) === note.id);
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const invalid = (field: string, message: string): Invalid => ({
  status: "invalid",
  issues: [{ field, message }],
});

/** The next `seq`. Kept in `meta` rather than read from `changes`, which is pruned. */
function nextSeq(sql: Sql): number {
  const [row] = sql.all<{ value: string }>(
    `INSERT INTO meta (key, value) VALUES ('seq', '1')
     ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`,
  );
  return Number(row?.value);
}

/**
 * Front-matter checks every write passes: an unchanged ULID id, and the note's type, built in or from the record's
 * manifest (its latest, or `manifest` when given). `was` is the note before this write, for one that changes a note.
 *
 * A type the record doesn't have has no schema to check. That passes while the record has no manifest (a vault
 * brought in with types of its own), and for a note that had the type already, so those notes stay editable after
 * the record's first manifest. Once there is a manifest, no write makes another: new types come through organize.
 */
function check(
  sql: Sql,
  raw: string,
  was?: Pick<NoteRow, "id" | "type">,
  manifest?: string | null,
): Array<Issue> | Readonly<Record<string, unknown>> {
  let data: Readonly<Record<string, unknown>>;
  try {
    data = parseNote(raw).data;
  } catch (error) {
    if (error instanceof NoteParseError) return [{ field: "front-matter", message: error.message }];
    throw error;
  }
  if (was !== undefined && data["id"] !== was.id)
    return [{ field: "id", message: "A note's id never changes." }];
  const [schema] =
    manifest === undefined
      ? sql.all<{ manifest: string }>("SELECT manifest FROM schema ORDER BY version DESC LIMIT 1")
      : manifest === null
        ? []
        : [{ manifest }];
  // shortcut: the manifest is parsed per write; cache it in the DO when profiles show it.
  const issues = validate(schema ? parseManifest(schema.manifest) : NO_MANIFEST, data, {
    undeclared: !schema || (was !== undefined && (was.type ?? undefined) === data["type"]),
  });
  return issues.length > 0 ? issues : data;
}

type Op = "create" | "update" | "delete" | "restore" | "classify" | "move";

/** Writes the next revision of a note: the row, its revision with the inverse patch, its change, its job. */
function write(
  sql: Sql,
  started: Started,
  ctx: Context,
  runId: string,
  prev: NoteRow | undefined,
  next: Pick<NoteRow, "id" | "path" | "raw" | "class" | "deletedAt">,
  op: Op,
): Extract<MutationResult, { status: "applied" }> {
  if (!started.has(next.id)) started.set(next.id, prev);
  const restored = prev && prev.deletedAt !== null && next.deletedAt === null;
  // A sidecar's file goes where its note goes; callers refuse a move whose file would land on another.
  const file =
    prev && !restored && prev.path !== next.path
      ? fileMove(sql, prev, next.path, JSON.stringify(parseNote(next.raw).data))
      : undefined;
  if (file === "taken") throw new Error(`${next.path}: its file's place is taken.`);
  if (file && file.from !== file.to)
    sql.all("UPDATE files SET path = ? WHERE sha256 = ?", file.to, file.sha256);
  let deletedFile: string | undefined;
  // A new note naming a hidden upload (an accepted re-upload's sidecar, say) brings it back, for a writer that may
  // see it, as a restore does.
  if (!prev && next.deletedAt === null) {
    const named = attachmentPath({ path: next.path, fm: JSON.stringify(parseNote(next.raw).data) });
    const key = named === undefined ? undefined : pathKey(named);
    const reader = ctx.reader ?? principalOf(ctx.connection);
    const hidden =
      key === undefined
        ? []
        : sql.all<{ sha256: string; path: string; class: string }>(
            "SELECT sha256, path, class FROM files WHERE path IS NOT NULL AND deletedBy IS NOT NULL",
          );
    for (const upload of hidden)
      if (pathKey(upload.path) === key && (reader.sensitive || upload.class === "normal"))
        sql.all("UPDATE files SET deletedBy = NULL WHERE sha256 = ?", upload.sha256);
  }
  if (prev && (prev.deletedAt === null) !== (next.deletedAt === null)) {
    const attachment = storedAttachment(sql, prev);
    const reader = ctx.reader ?? principalOf(ctx.connection);
    if (attachment && (reader.sensitive || attachment.class === "normal")) {
      if (restored) {
        const previous = JSON.parse(prev.fm)["file"];
        const raw = parseNote(next.raw).data;
        if (typeof previous === "string" && raw["file"] === previous) {
          const target = relationTo(next.path, attachment.path);
          const resolved = attachmentPath({ path: next.path, fm: prev.fm });
          if (resolved === undefined || pathKey(resolved) !== pathKey(attachment.path))
            next = { ...next, raw: patch(next.raw, [{ op: "set", path: ["file"], value: target }]) };
          sql.all(
            "UPDATE files SET deletedBy = NULL WHERE sha256 = ? AND deletedBy IS NOT NULL",
            attachment.sha256,
          );
        }
      } else {
        deletedFile = attachment.sha256;
        if (otherSidecars(sql, next.id, attachment.path).length === 0)
          sql.all(
            "UPDATE files SET deletedBy = ? WHERE sha256 = ? AND deletedBy IS NULL",
            next.id,
            attachment.sha256,
          );
      }
    }
  }
  const seq = nextSeq(sql);
  const rev = (prev?.rev ?? 0) + 1;
  // A tombstone reclassified (the grades migration) stays a tombstone: it keeps the upload its restore follows.
  const kept = prev && prev.deletedAt !== null && next.deletedAt !== null ? prev.deletedFile : null;
  putNote(sql, { ...next, rev, seq, hash: sha256(next.raw), deletedFile: deletedFile ?? kept });
  const stored = getNote(sql, next.id);
  sql.all(
    "INSERT INTO revisions (noteId, rev, raw, patch, actor, runId, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    next.id,
    rev,
    next.raw,
    JSON.stringify(diff(stateOf(prev), stateOf(stored))),
    ctx.actor,
    runId,
    ctx.now,
  );
  sql.all(
    "INSERT INTO changes (seq, noteId, rev, op, actor, at) VALUES (?, ?, ?, ?, ?, ?)",
    seq,
    next.id,
    rev,
    op,
    ctx.actor,
    ctx.now,
  );
  // A deleted note leaves the search index in this transaction. A live note that changed class, or already has
  // chunks, refreshes its FTS chunks synchronously while preserving vectors for unchanged chunks so edits,
  // moves and organize conversions are immediately searchable without losing vectors while the `index` job runs.
  if (next.deletedAt !== null) putChunks(sql, next.id, rev, []);
  else if (
    (prev && prev.class !== next.class) ||
    sql.all("SELECT 1 FROM chunks WHERE noteId = ? LIMIT 1", next.id).length > 0
  )
    refreshChunks(sql, next.id, rev, stored ? chunkNote(stored) : []);
  if (next.deletedAt === null) enqueue(sql, "index", next.id, rev);
  else sql.all("DELETE FROM jobs WHERE noteId = ?", next.id);
  return { status: "applied", noteId: next.id, rev, seq, runId };
}

/**
 * The one way a note changes: read its revision, validate, write, enqueue follow-up jobs, judge the effect,
 * commit, all in one transaction with no I/O, so the DO never interleaves another request inside it. Inside a
 * caller's transaction (the sync handler records the client's result in it too) it is a savepoint.
 */
export function mutate(sql: Sql, mutation: Mutation, ctx: Context): MutationResult {
  return judged(sql, ctx, "change", mutation, undefined, (started) => applyOne(sql, started, mutation, ctx));
}

/**
 * A migration for records from before grades were classified (contract §5): each normal note that holds grades
 * (core `holdsGrades`), tombstones too, becomes sensitive with the questions about it, each a classify of one note
 * through the mutation path, so the change feed takes it off every device and connection that can't see sensitive
 * notes, and none is a bulk change waiting for a passkey. Open proposals that make or edit one say so, so they
 * list as sensitive and still apply. A classify that doesn't apply fails the migration, to run again.
 */
export function classifyGrades(sql: Sql): void {
  const ctx = { actor: "migration", now: Date.now() };
  // A note that holds grades, or held them in any revision: undo and conflicts show a reader its history. Read
  // note by note, and only the revisions that name a grade at all, so a record with a long history opens.
  const graded = sql
    .all<Pick<NoteRow, "id" | "fm">>("SELECT id, fm FROM notes WHERE class = 'normal'")
    .filter(
      (note) =>
        holdsGrades(JSON.parse(note.fm)) ||
        sql
          .all<{ raw: string }>(
            `SELECT raw FROM revisions WHERE noteId = ? AND (${GRADE_WORDS.map(() => "instr(lower(raw), ?) > 0").join(" OR ")})`,
            note.id,
            ...GRADE_WORDS,
          )
          .some((revision) => rawHoldsGrades(revision.raw)),
    )
    .map((note) => note.id);
  const resolve = relationResolver(sql);
  const about = new Map<string, Array<string>>();
  for (const question of sql.all<Pick<NoteRow, "id" | "path" | "fm">>(
    "SELECT id, path, fm FROM notes WHERE type = 'Question' AND class = 'normal'",
  )) {
    const target = resolve(question, JSON.parse(question.fm)["about"]);
    if (target !== undefined) about.set(target, [...(about.get(target) ?? []), question.id]);
  }
  // Each note the migration classified, by the rev it had and the rev it has now.
  const classified = new Map<string, { readonly from: number; readonly to: number }>();
  for (const id of [...graded.flatMap((noteId) => about.get(noteId) ?? []), ...graded]) {
    const note = getNote(sql, id);
    if (!note || note.class !== "normal") continue;
    const result = mutate(sql, { op: "classify", noteId: id, baseRev: note.rev, class: "sensitive" }, ctx);
    if (result.status !== "applied") throw new Error(`grades migration: ${id}: ${JSON.stringify(result)}`);
    classified.set(id, { from: note.rev, to: result.rev });
  }
  // A held change on a note the migration classified still does what was held: the class changed, not a word.
  // A later step on the same note (its baseRev past `from`) moves by as much, keeping its place in the change.
  const moved = (noteId: string, baseRev: number) => {
    const bump = classified.get(noteId);
    return bump && baseRev >= bump.from ? baseRev + bump.to - bump.from : baseRev;
  };
  const rebased = (mutation: Mutation): Mutation =>
    "baseRev" in mutation ? { ...mutation, baseRev: moved(mutation.noteId, mutation.baseRev) } : mutation;
  for (const proposal of sql.all<{ id: string; patch: string; action: string | null }>(
    "SELECT id, patch, action FROM proposals WHERE status = 'open' AND kind = 'change'",
  )) {
    const items: Array<PlanItem> = JSON.parse(proposal.patch);
    const tightened = heldWithGrades(
      sql,
      items.map((item) => ({ ...item, baseRev: moved(item.noteId, item.baseRev) })),
      new Set(classified.keys()),
    );
    const action: Action | null = JSON.parse(proposal.action ?? "null");
    const actionNow =
      action === null || action.op === "undo"
        ? action
        : action.op === "batch"
          ? { ...action, mutations: action.mutations.map(rebased) }
          : rebased(action);
    if (!deepEqual(actionNow, action))
      sql.all("UPDATE proposals SET action = ? WHERE id = ?", JSON.stringify(actionNow), proposal.id);
    if (!deepEqual(tightened, items))
      sql.all("UPDATE proposals SET patch = ? WHERE id = ?", JSON.stringify(tightened), proposal.id);
  }
}

const makesSensitive = (item: PlanItem): PlanItem => ({
  ...item,
  class: "sensitive",
  patch: { ...item.patch, class: { before: "normal", after: "sensitive" } },
});

/**
 * A plan held before grades were sensitive, as the same change held today would plan it: a note the migration
 * made sensitive is planned so, and a change that gives a note grades makes it and the questions about it
 * sensitive (`tightenGrades`). A plan that changes a class itself is left as it is.
 */
function heldWithGrades(
  sql: Sql,
  items: ReadonlyArray<PlanItem>,
  classified: ReadonlySet<string>,
): Array<PlanItem> {
  const questions = new Map<string, NoteRow>();
  const planned = items.map((item): PlanItem => {
    if (item.class !== "normal" || item.patch.class) return item;
    if (classified.has(item.noteId)) return { ...item, class: "sensitive" };
    const note = getNote(sql, item.noteId);
    const after = Object.fromEntries(Object.entries(item.patch.fields).map(([field, c]) => [field, c.after]));
    if (!holdsGrades({ ...(note && JSON.parse(note.fm)), ...after })) return item;
    if (item.baseRev === 0 || !note) return { ...item, class: "sensitive" };
    for (const question of questionsAbout(sql, note)) questions.set(question.id, question);
    return makesSensitive(item);
  });
  return [
    ...planned.map((item) =>
      questions.has(item.noteId) && item.class === "normal" && !item.patch.class
        ? makesSensitive(item)
        : item,
    ),
    ...[...questions.values()]
      .filter((question) => !items.some((item) => item.noteId === question.id))
      .map((question): PlanItem => ({
        noteId: question.id,
        baseRev: question.rev,
        path: question.path,
        class: "sensitive",
        patch: diff(stateOf(question), stateOf({ ...question, class: "sensitive" })),
      })),
  ].toSorted((a, b) => (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0));
}

/** Words every note holding grades has in its text (`holdsGrades`): a cheap filter before parsing a revision. */
const GRADE_WORDS = ["education", ...GRADE_FIELDS];

function rawHoldsGrades(raw: string): boolean {
  try {
    return holdsGrades(parseNote(raw).data);
  } catch (error) {
    if (error instanceof NoteParseError) return false;
    throw error;
  }
}

/** Applies a released proposal's mutation, if it still does exactly what was held. The approval list still binds. */
export function release(
  sql: Sql,
  mutation: Mutation,
  plan: ReadonlyArray<PlanItem>,
  ctx: Context,
): MutationResult {
  return judged(sql, ctx, "change", mutation, plan, (started) => applyOne(sql, started, mutation, ctx));
}

/** A bulk update that applied: every note it changed, in one run. */
export interface BatchApplied {
  readonly status: "applied";
  readonly runId: string;
  readonly notes: ReadonlyArray<{ readonly noteId: string; readonly rev: number }>;
}

/** `at`: which of the batch's mutations refused, so its caller can name the note. */
export type BatchResult =
  | BatchApplied
  | (Exclude<MutationResult, { readonly status: "applied" }> & { readonly at?: number });

/** Thrown to roll back a whole batch when one of its mutations can't apply. */
class Refused extends Error {
  readonly result: Exclude<MutationResult, { readonly status: "applied" }>;
  readonly at: number | undefined;
  constructor(result: Refused["result"], at?: number) {
    super("refused");
    this.result = result;
    this.at = at;
  }
}

/**
 * Applies `mutations` as one change: one transaction and one run, judged as a whole, so a bulk update meets the
 * approval list and the hold once for everything it does. If any of them can't apply, none does.
 */
export function mutateAll(sql: Sql, mutations: ReadonlyArray<Mutation>, ctx: Context): BatchResult {
  return batch(sql, mutations, { ...ctx, runId: ctx.runId ?? ulid(ctx.now) }, undefined);
}

/**
 * Applies a released bulk proposal, only if it still does exactly what was held. A note that moved on since makes
 * the whole batch wait for the person: replaying part of it would do what nobody saw.
 */
export function releaseBatch(
  sql: Sql,
  mutations: ReadonlyArray<Mutation>,
  plan: ReadonlyArray<PlanItem>,
  ctx: Context,
): BatchResult {
  const result = batch(sql, mutations, { ...ctx, runId: ctx.runId ?? ulid(ctx.now) }, plan);
  if (result.status !== "conflict") return result;
  return {
    status: "invalid",
    issues: [{ field: "proposal", message: "A note in this change changed since it was held. Reject it." }],
  };
}

function batch(
  sql: Sql,
  mutations: ReadonlyArray<Mutation>,
  ctx: Context & { readonly runId: string },
  released: ReadonlyArray<PlanItem> | undefined,
): BatchResult {
  try {
    return judged(sql, ctx, "change", { op: "batch", mutations }, released, (started): BatchApplied => {
      const written = mutations.map((mutation, at) => {
        const result = applyOne(sql, started, mutation, ctx, true);
        if (result.status !== "applied") throw new Refused(result, at);
        return result.noteId;
      });
      // Grades tighten once every edit has landed: a question about a note, edited later in the batch, would
      // otherwise have moved on under it.
      for (const [noteId, before] of started) tightenGrades(sql, started, ctx, ctx.runId, noteId, before);
      const notes = written.map((noteId) => ({ noteId, rev: getNote(sql, noteId)?.rev ?? 0 }));
      return { status: "applied", runId: ctx.runId, notes };
    });
  } catch (error) {
    if (error instanceof Refused)
      return error.at === undefined ? error.result : { ...error.result, at: error.at };
    throw error;
  }
}

/** One note an organize run places: its edits (a new type, fields), then a move, as of `rev`. */
export interface Placement {
  readonly noteId: string;
  readonly rev: number;
  readonly ops: ReadonlyArray<PatchOp>;
  readonly path?: string;
}

export interface Organized {
  readonly status: "applied";
  readonly runId: string;
  readonly notes: ReadonlyArray<{ readonly noteId: string; readonly rev: number }>;
  /** The types the run added or changed. */
  readonly types: ReadonlyArray<string>;
}

/**
 * An organize run (contract §4): the type changes first, then each note's edits and move, as one run and one plan
 * the person signs whole, manifest included, so it applies only with an approval of exactly this. A note placed in
 * a sensitive area becomes sensitive in the run (core `areaClass`); the run never leaves a note failing its type.
 * Propose-level connections can't organize: there is no plan to propose short of the person signing it.
 */
export function organizeRun(
  sql: Sql,
  plan: { readonly types: ReadonlyArray<TypeChange>; readonly notes: ReadonlyArray<Placement> },
  ctx: Context,
):
  | Organized
  | NeedsApproval
  | Proposed
  | Forbidden
  | Invalid
  | Exclude<MutationResult, { status: "applied" }> {
  if (ctx.connection?.level === "propose")
    return { status: "forbidden", reason: "organize needs a write-level connection." };
  const run = { ...ctx, runId: ctx.runId ?? ulid(ctx.now) };
  let manifest: PlanItem | undefined;
  const action: Action = { op: "batch", mutations: [] };
  try {
    return judged(
      sql,
      run,
      "organize",
      action,
      undefined,
      (started): Organized => {
        const typed = changeTypes(sql, plan.types, run, run.runId);
        if ("issues" in typed) throw new Held({ status: "invalid", issues: typed.issues });
        manifest = typed.item;
        const step = (mutation: Mutation) => {
          const result = applyOne(sql, started, mutation, run, true);
          if (result.status !== "applied") throw new Refused(result);
          return result.rev;
        };
        const placed = plan.notes.map(({ noteId, rev, ops, path }) => {
          const at = ops.length > 0 ? step({ op: "patch", noteId, baseRev: rev, ops }) : rev;
          if (path !== undefined) step({ op: "move", noteId, baseRev: at, path });
          return noteId;
        });
        // Classified once every note is placed, each at its rev then: a note made sensitive earlier would refuse a
        // later move's rewrite of its links.
        for (const noteId of placed) {
          const note = getNote(sql, noteId);
          if (
            note &&
            note.class === "normal" &&
            (areaClass(note.path) === "sensitive" ||
              // Only a note the run wrote: one it left as it was keeps the class the person gave it.
              (started.has(noteId) && gainsGrades(sql, started.get(noteId), note, started)))
          )
            step({ op: "classify", noteId, baseRev: note.rev, class: "sensitive" });
        }
        const broken = brokenNotes(sql, typed, run.connection);
        if (broken.length > 0) throw new Held({ status: "invalid", issues: broken });
        // Each at its rev now: a later step (a link rewrite, a question tightened with its note) may have moved it.
        const notes = placed.map((noteId) => ({ noteId, rev: getNote(sql, noteId)?.rev ?? 0 }));
        return { status: "applied", runId: run.runId, notes, types: typed.types };
      },
      () => (manifest ? [manifest] : []),
    );
  } catch (error) {
    if (error instanceof Refused) return error.result;
    throw error;
  }
}

function applyOne(
  sql: Sql,
  started: Started,
  mutation: Mutation,
  ctx: Context,
  /** Leaves a grade tightening to the caller, which makes it once the whole run is placed. */
  deferClass = false,
): MutationResult {
  const runId = ctx.runId ?? ulid(ctx.now);
  if (mutation.op === "create") {
    let path: string;
    try {
      path = normalizePath(mutation.path);
    } catch (error) {
      if (error instanceof PathError) return invalid("path", error.message);
      throw error;
    }
    const reader = ctx.reader ?? principalOf(ctx.connection);
    const data = check(sql, mutation.raw, undefined, mutation.existingUpload ? null : undefined);
    if (Array.isArray(data))
      return reader.selection
        ? invalid("note", "Cannot create this note.")
        : { status: "invalid", issues: data };
    const id = String(data["id"]);
    if (reader.selection && !project({ id, path, class: mutation.class, type: String(data["type"]) }, reader))
      return invalid("note", "This change is outside the connection’s selection.");
    if (getNote(sql, id))
      return reader.selection
        ? invalid("note", "Cannot create this note.")
        : invalid("id", `A note with id ${id} already exists.`);
    const live = sql.all<{ path: string; class: NoteClass }>(
      "SELECT path, class FROM notes WHERE deletedAt IS NULL",
    );
    const clash = live.find((row) => findClash([row.path], path) !== undefined);
    // Never names the other note: it may be one the caller can't see, and a sync edit carries no connection.
    if (clash !== undefined)
      return reader.selection
        ? invalid("note", "Cannot create this note.")
        : invalid("path", `${path} is taken.`);
    const full = mutation.existingUpload ? undefined : overLimit(sql, ctx.now, { notes: 1 });
    if (full !== undefined) return invalid("plan", reader.selection ? "Cannot add this note." : full);
    return write(
      sql,
      started,
      ctx,
      runId,
      undefined,
      // Grades are sensitive whoever writes them (contract §5), so a note holding them never starts normal.
      {
        id,
        path,
        raw: mutation.raw,
        class: holdsGrades(data) ? "sensitive" : mutation.class,
        deletedAt: null,
      },
      "create",
    );
  }

  const note = getNote(sql, mutation.noteId);
  const deleted = note?.deletedAt !== null;
  // A note the connection can't see reads as no note at all: not its revision, its values or a failed check.
  if (
    !note ||
    // A tombstone may still be made sensitive: deleted-note lists and a restore show what it holds.
    (note.deletedAt !== null &&
      !(mutation.op === "classify" && mutation.class === "sensitive") &&
      (mutation.op !== "put" || note.deletedAt + TOMBSTONE_MS <= ctx.now)) ||
    !canSee(ctx.connection, note) ||
    !project(note, ctx.reader ?? PERSON)
  ) {
    return invalid("noteId", `No note with id ${mutation.noteId}.`);
  }
  if (note.rev !== mutation.baseRev) return { status: "conflict", noteId: note.id, rev: note.rev };
  // A move rewrites incoming links across the whole record. Even refusing only when a hidden
  // referrer exists discloses the link. Leave path changes to the owner on selected connections.
  const reader = ctx.reader ?? principalOf(ctx.connection);
  if (
    reader.selection &&
    (mutation.op === "move" ||
      (deleted && mutation.op === "put" && mutation.path !== undefined && mutation.path !== note.path))
  )
    return invalid("path", "Move this note on the site.");
  // Only the owner can rebind, remove or restore an upload. A second note may point at the same file.
  if (reader.selection && attachmentPath(note) && (deleted || mutation.op === "delete"))
    return invalid("note", "Manage attached files on the site.");
  if (mutation.op === "delete")
    return write(sql, started, ctx, runId, note, { ...note, deletedAt: ctx.now }, "delete");
  if (mutation.op === "classify") {
    if (mutation.class === note.class)
      return { status: "applied", noteId: note.id, rev: note.rev, seq: note.seq, runId };
    // Loosening is judged with the rest of the transaction's effect (approvals.ts).
    const result = write(sql, started, ctx, runId, note, { ...note, class: mutation.class }, "classify");
    // A question about a note holds its values (`was`, `suggested`, `answer`), so it is as private as the note.
    if (mutation.class === "sensitive")
      for (const question of questionsAbout(sql, note))
        write(sql, started, ctx, runId, question, { ...question, class: "sensitive" }, "classify");
    return result;
  }
  if (mutation.op === "move") return move(sql, started, ctx, runId, note, mutation.path);

  let raw: string;
  try {
    raw = mutation.op === "put" ? mutation.raw : patch(note.raw, mutation.ops);
  } catch (error) {
    if (error instanceof PatchError || error instanceof NoteParseError) return invalid("ops", error.message);
    throw error;
  }
  if (raw === note.raw && !deleted) {
    return { status: "applied", noteId: note.id, rev: note.rev, seq: note.seq, runId };
  }
  const path = mutation.op === "put" && deleted ? (mutation.path ?? note.path) : note.path;
  const paths = deleted ? livePaths(sql) : [];
  if (deleted && findClash(paths, path) !== undefined)
    return reader.selection
      ? invalid("note", "Cannot restore this note.")
      : invalid("path", `${path} is taken since this note was deleted.`);
  if (path !== note.path) {
    // The old path may now be another note's. Only the restored note's own links move with it.
    raw = movedText(raw, note.path, path, new Set(paths.map(pathKey)));
  }
  if (!deleted || raw !== note.raw) {
    const data = check(sql, raw, note);
    if (Array.isArray(data))
      return reader.selection
        ? invalid("note", "Cannot change this note.")
        : { status: "invalid", issues: data };
    // A claim's magnitude, units, attribution and evidence make one assertion. A laptop can edit any
    // of them while leaving the old check in the file. Removing it here also puts it in the approval plan.
    if (note.type === "ProjectClaim" && data["verified"] !== undefined) {
      const before = JSON.parse(note.fm);
      if (
        before.verified &&
        deepEqual(before.verified, data["verified"]) &&
        Object.keys(BUILT_IN_TYPES["ProjectClaim"]!.fields).some((key) => !deepEqual(before[key], data[key]))
      )
        raw = patch(raw, [{ op: "unset", path: ["verified"] }]);
    }
  }
  const full = deleted ? overLimit(sql, ctx.now, { notes: 1 }) : undefined;
  if (full !== undefined) return invalid("plan", reader.selection ? "Cannot add this note." : full);
  const result = write(
    sql,
    started,
    ctx,
    runId,
    note,
    { ...note, path, raw, deletedAt: null },
    deleted ? "restore" : "update",
  );
  // organize places the note first, then judges its class for the whole run (`organizeRun`).
  return (!deferClass && tightenGrades(sql, started, ctx, runId, note.id, note)) || result;
}

/**
 * Moves `note` to `to`, in one run: the note with its own relations rewritten for its new folder, then every live
 * note that names it, so no relation or body link ends up pointing elsewhere. A clash, or a sidecar whose file
 * would land on another file, moves nothing.
 */
function move(
  sql: Sql,
  started: Started,
  ctx: Context,
  runId: string,
  note: NoteRow,
  to: string,
): MutationResult {
  let path: string;
  try {
    path = normalizePath(to);
  } catch (error) {
    if (error instanceof PathError) return invalid("path", error.message);
    throw error;
  }
  if (!path.toLowerCase().endsWith(".md")) return invalid("path", `A note's path ends in .md (was ${to}).`);
  if (path === note.path) return { status: "applied", noteId: note.id, rev: note.rev, seq: note.seq, runId };
  // Only a change of case or Unicode form leaves a note's own path as the clash.
  const others = livePaths(sql).filter((p) => pathKey(p) !== pathKey(note.path));
  if (findClash(others, path) !== undefined) return invalid("path", `${path} is taken.`);
  const file = fileMove(sql, note, path);
  if (file === "taken")
    return invalid(
      "path",
      `This note's file would move beside it, onto a file already there. Pick another folder.`,
    );
  const live = new Set(others.map(pathKey));
  let raw = movedText(note.raw, note.path, path, live);
  if (file && attachmentPath({ path, fm: note.fm }) === undefined)
    raw = patch(raw, [{ op: "set", path: ["file"], value: relationTo(path, file.to) }]);
  const data = check(sql, raw, note);
  if (Array.isArray(data)) return { status: "invalid", issues: data };
  const sharing = file && file.from !== file.to ? otherSidecars(sql, note.id, file.from) : [];
  const shared = new Set(sharing.map((row) => row.id));
  const referrers = [...new Map([...namers(sql, note), ...sharing].map((row) => [row.id, row])).values()]
    .map((referrer) => {
      const text = renamedIn(referrer.raw, referrer.path, note.path, path);
      return {
        referrer,
        text:
          file && shared.has(referrer.id)
            ? patch(text, [{ op: "set", path: ["file"], value: relationTo(referrer.path, file.to) }])
            : text,
      };
    })
    // A relation is checked only as text, so a rewrite can't leave its note failing its type; checked anyway.
    .filter(({ referrer, text }) => text !== referrer.raw && !Array.isArray(check(sql, text, referrer)));
  // A connection never rewrites a note it can't see: the change, or the approval it needs, would show it. A sync
  // move carries no connection, only what its sender may read.
  const sees = (other: NoteRow) =>
    canSee(ctx.connection, other) && project(other, ctx.reader ?? PERSON) !== undefined;
  if (referrers.some(({ referrer }) => !sees(referrer)))
    return invalid("path", "Notes you can't see link to this note, so only the person can move it.");
  const moved = write(sql, started, ctx, runId, note, { ...note, path, raw }, "move");
  for (const { referrer, text } of referrers)
    write(sql, started, ctx, runId, referrer, { ...referrer, raw: text }, "update");
  return moved;
}

/**
 * Where a sidecar's file goes when the note moves to `to`: the path its unchanged `file:` resolves to from there,
 * so `file: files/x.jpg` keeps its file beside it in any folder. `taken` when another stored file is there;
 * `undefined` for a note that names no stored file.
 */
function fileMove(
  sql: Sql,
  note: Pick<NoteRow, "path" | "fm">,
  to: string,
  fm = note.fm,
): { readonly from: string; readonly to: string; readonly sha256: string } | "taken" | undefined {
  const from = attachmentPath(note);
  if (from === undefined) return undefined;
  const paths = sql.all<{ sha256: string; path: string }>(
    "SELECT sha256, path FROM files WHERE path IS NOT NULL",
  );
  const key = pathKey(from);
  const stored = paths.find((row) => pathKey(row.path) === key);
  if (stored === undefined) return undefined;
  // A path with too many `../` segments from the destination is rewritten to the upload's existing location.
  const dest = attachmentPath({ path: to, fm }) ?? stored.path;
  if (paths.some((row) => row !== stored && pathKey(row.path) === pathKey(dest))) return "taken";
  return { from: stored.path, to: dest, sha256: stored.sha256 };
}

/** A tombstone follows its upload by id even if a re-upload moved it to another folder. */
function storedAttachment(sql: Sql, note: NoteRow) {
  const columns = "SELECT sha256, path, class FROM files WHERE path IS NOT NULL";
  if (note.deletedAt !== null && note.deletedFile !== null)
    return sql.all<{ sha256: string; path: string; class: string }>(
      `${columns} AND sha256 = ?`,
      note.deletedFile,
    )[0];
  const path = attachmentPath(note);
  if (path === undefined) return undefined;
  const key = pathKey(path);
  return sql
    .all<{ sha256: string; path: string; class: string }>(columns)
    .find((file) => pathKey(file.path) === key);
}

/** Front-matter keys a move never rewrites: the id, and `file:`, whose file moves with its note. */
const UNMOVED = new Set(["id", "file"]);

/** Every relation-like text value in front-matter (a relative `.md` path), with where it sits. */
function relationsIn(value: unknown, at: ReadonlyArray<string | number>): Array<{ at: Path; value: string }> {
  if (typeof value === "string") return isRelationPath(value) ? [{ at, value }] : [];
  if (Array.isArray(value)) return value.flatMap((item, i) => relationsIn(item, [...at, i]));
  if (typeof value === "object" && value !== null)
    return Object.entries(value).flatMap(([key, item]) =>
      at.length === 0 && UNMOVED.has(key) ? [] : relationsIn(item, [...at, key]),
    );
  return [];
}

/**
 * A body link to a note: `[text](../people/dr-okafor.md)`, `[text](<Rôles/Stage 2024.md>)`, with an optional
 * `#heading` and optional link title `"Title"` (as search reads them). Case-insensitive on `.md`.
 */
const LINK =
  /(\]\((?:<)?)(?:([^<>#\r\n]+?\.md)((?:#[^<>#\r\n]*)?>)|([^()<>\s#]+?\.md)((?:#[^()<>\s]*)?))((?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\)))?\))/gi;

/** CommonMark fenced code block transition for one line (matches `search.ts` and `patch.ts`). */
function nextFence(
  line: string,
  fence: { readonly char: string; readonly length: number } | undefined,
): { readonly char: string; readonly length: number } | undefined {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return fence;
  const mark = match[1]!;
  const rest = match[2] ?? "";
  if (fence) {
    return mark[0] === fence.char && mark.length >= fence.length && rest.trim() === "" ? undefined : fence;
  }
  if (mark[0] === "`" && rest.includes("`")) return undefined;
  return { char: mark[0]!, length: mark.length };
}

/** Rewrites body links outside fenced code blocks and inline code spans. */
function rewriteProseLinks(body: string, replace: (text: string) => string): string {
  const lines = body.split("\n");
  let fence: { readonly char: string; readonly length: number } | undefined;
  return lines
    .map((line) => {
      const next = nextFence(line, fence);
      if (next !== fence) {
        fence = next;
        return line;
      }
      if (fence) return line;
      let out = "";
      let plainStart = 0;
      for (let i = 0; i < line.length;) {
        if (line[i] !== "`") {
          i++;
          continue;
        }
        let ticks = 0;
        while (line[i + ticks] === "`") ticks++;
        const close = line.indexOf("`".repeat(ticks), i + ticks);
        if (close < 0) {
          i += ticks;
          continue;
        }
        out += replace(line.slice(plainStart, i));
        out += line.slice(i, close + ticks);
        i = close + ticks;
        plainStart = i;
      }
      return out + replace(line.slice(plainStart));
    })
    .join("\n");
}

const resolved = (from: string, relation: string): string | undefined => {
  try {
    return resolveRelation(from, relation);
  } catch (error) {
    if (error instanceof PathError) return undefined;
    throw error;
  }
};

/** A link's path with `%20` and the like decoded, as Obsidian writes a space; one that doesn't decode, as it is. */
const decoded = (link: string) => {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
};

/**
 * `raw` with each relative relation and body link that `retarget` maps to a new target rewritten from `from` (where
 * the note is) to point there. Values only, through `patch`, so the rest of the text is untouched.
 */
function rewritten(raw: string, from: string, retarget: (target: string) => string | undefined): string {
  const { data } = parseNote(raw);
  const ops: Array<PatchOp> = relationsIn(data, []).flatMap(({ at, value }) => {
    const target = resolved(from, value);
    const next = target === undefined ? undefined : retarget(target);
    return next === undefined ? [] : [{ op: "set", path: at, value: next }];
  });
  const text = ops.length > 0 ? patch(raw, ops) : raw;
  const start = splitNote(text).bodyStart;
  const body = rewriteProseLinks(text.slice(start), (segment) =>
    segment.replaceAll(
      LINK,
      (
        link,
        open: string,
        anglePath: string | undefined,
        angleClose: string | undefined,
        plainPath: string | undefined,
        plainAnchor: string | undefined,
        tail: string,
      ) => {
        const path = anglePath ?? plainPath ?? "";
        const close = `${angleClose ?? plainAnchor ?? ""}${tail}`;
        const target = resolved(from, decoded(path));
        const next = target === undefined ? undefined : retarget(target);
        if (next === undefined) return link;
        const angle = anglePath !== undefined;
        // Angle-bracketed destinations allow spaces as-is; bare destinations encode whitespace.
        const formatted = angle || (decoded(path) === path && !/\s/.test(next)) ? next : encodeURI(next);
        return `${open}${formatted}${close}`;
      },
    ),
  );
  return text.slice(0, start) + body;
}

/**
 * A note's text once it moves from `from` to `to`: its relations and links to live notes (`live`, by `pathKey`)
 * and to itself still reach them. Text that names no note (a `.md` filename in a title) is left as it is.
 */
function movedText(raw: string, from: string, to: string, live: ReadonlySet<string>): string {
  const self = pathKey(from);
  return rewritten(raw, from, (target) => {
    const key = pathKey(target);
    if (key === self) return relationTo(to, to);
    return live.has(key) ? relationTo(to, target) : undefined;
  });
}

/** A note's text once the note at `from` moves to `to`: what named it names it at `to`. */
const renamedIn = (raw: string, at: string, from: string, to: string): string =>
  rewritten(raw, at, (target) => (pathKey(target) === pathKey(from) ? relationTo(at, to) : undefined));

/**
 * The live notes besides `note` whose relations or body links could name it: a relative one ends with its file
 * name, as written or as a link encodes it (URI, component, or NFD percent-encoded). A relation by id needs no rewriting.
 */
function namers(sql: Sql, note: NoteRow): Array<NoteRow> {
  const rawName = note.path.split("/").at(-1) ?? note.path;
  const nfc = rawName.normalize("NFC");
  const nfd = rawName.normalize("NFD");
  const forms = [
    ...new Set([
      nfc.toLowerCase(),
      encodeURI(nfc).toLowerCase(),
      encodeURIComponent(nfc).toLowerCase(),
      encodeURI(nfd).toLowerCase(),
      encodeURIComponent(nfd).toLowerCase(),
    ]),
  ];
  return sql
    .all<NoteRow>("SELECT * FROM notes WHERE deletedAt IS NULL AND id != ? ORDER BY path", note.id)
    .filter((row) => {
      const text = row.raw.normalize("NFC").toLowerCase();
      return forms.some((form) => text.includes(form));
    });
}

/** Records a conflict proposal: `change` goes from the note as it is (`before`) to the side it kept out (`after`). */
export function propose(sql: Sql, noteId: string, change: Diff, ctx: Context): string {
  // The same side kept out again (an undo or a sync edit retried) is the conflict already waiting, not another.
  const [waiting] = sql.all<{ id: string }>(
    "SELECT id FROM proposals WHERE status = 'open' AND kind = 'conflict' AND noteId = ? AND actor = ? AND patch = ?",
    noteId,
    ctx.actor,
    JSON.stringify(change),
  );
  if (waiting) return waiting.id;
  const id = ulid(ctx.now);
  sql.all(
    "INSERT INTO proposals (id, noteId, patch, actor, status, kind) VALUES (?, ?, ?, ?, 'open', 'conflict')",
    id,
    noteId,
    JSON.stringify(change),
    ctx.actor,
  );
  return id;
}

export interface UndoConflict {
  readonly noteId: string;
  /** The conflict proposal holding the undo's side, for the person to pick. */
  readonly proposalId: string;
  /** From the note's current value (`before`) to what undoing would set (`after`). */
  readonly diff: Diff;
}

export interface UndoResult {
  readonly status: "applied";
  /** The undo's own run, so it can be undone too. */
  readonly runId: string;
  readonly undone: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<UndoConflict>;
}

/** What undoing `d` would do, from the note as it is now: kept on a conflict proposal for the person to pick. */
function inverseFrom(now: State, d: Diff): Diff {
  const fields = Object.fromEntries(
    Object.entries(d.fields).map(([key, change]) => [
      key,
      {
        ...side("before", Object.hasOwn(now.data, key), now.data[key]),
        ...side("after", Object.hasOwn(change, "before"), change.before),
      },
    ]),
  );
  return {
    fields,
    ...(d.body && { body: { before: now.body, after: d.body.before ?? "" } }),
    ...(d.live && { live: { before: now.live, after: d.live.before ?? false } }),
  };
}

/**
 * The first move in a run that can't go back whole, if any: the note must still be live where the run put it, and
 * its old place (and its file's) free. A move goes back with the links the run rewrote to follow it, or none of it
 * does, so links never point at a place the note isn't.
 */
function movesBack(
  sql: Sql,
  revisions: ReadonlyArray<{ readonly noteId: string; readonly patch: string }>,
): { readonly before: string; readonly after: string } | undefined {
  for (const revision of revisions) {
    const { path, live, fields } = JSON.parse(revision.patch) as Diff;
    if (!path || live?.before === false) continue;
    const note = getNote(sql, revision.noteId);
    if (note?.deletedAt !== null || note.path !== path.after) return path;
    const file = fields["file"];
    const current = JSON.parse(note.fm)["file"];
    const fm =
      typeof file?.before === "string" && current === file.after
        ? JSON.stringify({ file: file.before })
        : note.fm;
    const back =
      findClash(
        livePaths(sql).filter((p) => pathKey(p) !== pathKey(note.path)),
        path.before,
      ) === undefined && fileMove(sql, note, path.before, fm) !== "taken";
    if (!back) return path;
  }
  return undefined;
}

const livePaths = (sql: Sql) =>
  sql.all<{ path: string }>("SELECT path FROM notes WHERE deletedAt IS NULL").map((row) => row.path);

/**
 * Undoes every change a run made by applying the inverse patch of each of its revisions, newest first
 * across the whole run, so a later edit by anyone else is never rolled back with it. Values go back as
 * values, so a restored number is written in YAML's canonical form (`8.0` comes back as `8`). What can't go
 * back becomes a conflict proposal and the note keeps its current value: a field edited since, a note the
 * run created and someone edited since, a deleted note whose path is taken, a note deleted since, or an
 * undo that would leave the note failing its type. A class goes back only while the note is live and still
 * has the one the run gave it; putting a note back to normal loosens privacy, so that undo needs a signature.
 */
export function undoRun(
  sql: Sql,
  runId: string,
  ctx: Context,
): UndoResult | NeedsApproval | Proposed | Forbidden | Invalid {
  const [seq] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'seq'");
  return undoing(sql, { op: "undo", runId, upTo: Number(seq?.value ?? 0) }, ctx, undefined);
}

/** Applies a released proposal's undo: only the part of the run that was held, and only as it was held. */
export const releaseUndo = (
  sql: Sql,
  action: Extract<Action, { op: "undo" }>,
  plan: ReadonlyArray<PlanItem>,
  ctx: Context,
) => undoing(sql, action, ctx, plan);

function undoing(
  sql: Sql,
  action: Extract<Action, { op: "undo" }>,
  ctx: Context,
  released: ReadonlyArray<PlanItem> | undefined,
): UndoResult | NeedsApproval | Proposed | Forbidden | Invalid {
  const { runId, upTo } = action;
  // An undo is a run of its own, so it can be undone too; never inside the run it undoes.
  const undoRunId = ctx.runId !== undefined && ctx.runId !== runId ? ctx.runId : ulid(ctx.now);
  const undo = { ...ctx, runId: undoRunId };
  let manifest: PlanItem | undefined;
  return judged(
    sql,
    undo,
    "undo",
    action,
    released,
    (started): UndoResult | Forbidden | Invalid => {
      // shortcut: revisions expire one by one after 30 days, so a run older than that undoes only its newer
      // part; keep whole runs if people undo month-old runs.
      const revisions = sql.all<{ noteId: string; patch: string; raw: string }>(
        `SELECT revisions.noteId, revisions.patch, revisions.raw FROM revisions
       JOIN changes ON changes.noteId = revisions.noteId AND changes.rev = revisions.rev
       WHERE revisions.runId = ? AND changes.seq <= ? ORDER BY changes.seq DESC`,
        runId,
        upTo,
      );
      // Its conflicts would show the note's current values: a connection can't undo into a note it can't see.
      const hidden = revisions.some((revision) => {
        const note = getNote(sql, revision.noteId);
        return note !== undefined && !canSee(ctx.connection, note);
      });
      if (hidden) return { status: "forbidden", reason: "This run changed notes this connection can't see." };
      // The run made a note sensitive for the grades it held, so the questions it tightened went with that note
      // (`tightenGrades`), whatever the note holds now.
      // A note made sensitive that holds grades now, too: it stays sensitive, so its questions do.
      const tightenedForGrades = revisions.some((revision) => {
        const d: Diff = JSON.parse(revision.patch);
        const now = getNote(sql, revision.noteId);
        return (
          d.class?.after === "sensitive" &&
          (rawHoldsGrades(revision.raw) || (now !== undefined && holdsGrades(JSON.parse(now.fm))))
        );
      });
      const stuck = movesBack(sql, revisions);
      if (stuck)
        return {
          status: "invalid",
          issues: [
            {
              field: "run",
              message: `Nothing was undone: this run moved a note to ${stuck.after}, and it can't go back to ${stuck.before} now (that place is taken, or the note moved or was deleted since).`,
            },
          ],
        };
      // The run's types go back first, so its notes go back to what their types were. Each step may still meet the
      // types as the run left them (a note leaving a type the run added), and every note of a type it changed must
      // meet the restored one at the end.
      const [left] = sql.all<{ manifest: string }>(
        "SELECT manifest FROM schema ORDER BY version DESC LIMIT 1",
      );
      const typed = revertTypes(sql, runId, undo, undoRunId);
      if ("issues" in typed) throw new Held({ status: "invalid", issues: typed.issues });
      manifest = typed.item;
      const fails = (raw: string, id: string) => {
        const was = getNote(sql, id);
        return (
          Array.isArray(check(sql, raw, was)) &&
          (!typed.item || !left || Array.isArray(check(sql, raw, was, left.manifest)))
        );
      };
      const undone = new Set<string>();
      // Notes the run created or restored: undoing deletes them, so their class stays as it is (a sensitive one
      // stays so, never a normal tombstone made from it).
      const created = new Set(
        revisions.filter((r) => (JSON.parse(r.patch) as Diff).live?.before === false).map((r) => r.noteId),
      );
      // One pending conflict per note. Once a field, the body or the note's existence is in it, older steps
      // only move the conflict's target back; they never touch the note, so no later edit is rolled back.
      const pending = new Map<
        string,
        { fields: Record<string, Change<unknown>>; body?: Change<string>; live?: Change<boolean> }
      >();
      const hold = (noteId: string, d: Diff) => {
        const p = pending.get(noteId) ?? { fields: {} };
        for (const [key, change] of Object.entries(d.fields)) {
          const held = p.fields[key];
          p.fields[key] = held
            ? {
                ...side("before", Object.hasOwn(held, "before"), held.before),
                ...side("after", Object.hasOwn(change, "after"), change.after),
              }
            : change;
        }
        if (d.body) p.body = { before: (p.body ?? d.body).before ?? "", after: d.body.after ?? "" };
        if (d.live) p.live = { before: (p.live ?? d.live).before ?? false, after: d.live.after ?? false };
        pending.set(noteId, p);
      };

      for (const revision of revisions) {
        const note = getNote(sql, revision.noteId);
        if (!note) continue; // purged with its tombstone
        const d: Diff = JSON.parse(revision.patch);
        const now = stateOf(note);
        const held = pending.get(note.id);

        // A class change (it is a revision of its own): a class set since is newer intent, and stays. A note made
        // sensitive for the grades it held stays sensitive: grades are (contract §5), and undoing makes no loosening.
        if (d.class) {
          const data = parseNote(revision.raw).data;
          const grades =
            d.class.after === "sensitive" &&
            (holdsGrades(data) ||
              holdsGrades(JSON.parse(note.fm)) ||
              (data["type"] === "Question" && (tightenedForGrades || aboutGrades(sql, note, data))));
          if (!grades && now.live && note.class === d.class.after && !created.has(note.id)) {
            write(sql, started, undo, undoRunId, note, { ...note, class: d.class.before }, "classify");
            undone.add(note.id);
          }
          continue;
        }

        // Created by the run: undoing deletes it, unless it was edited since.
        if (d.live?.before === false) {
          // Already gone: whatever undoing the run's later steps asked of this note is moot.
          if (!now.live) {
            pending.delete(note.id);
            continue;
          }
          const then = parseNote(revision.raw);
          if (!held && deepEqual(now.data, then.data) && now.body === then.body) {
            write(sql, started, undo, undoRunId, note, { ...note, deletedAt: ctx.now }, "delete");
            undone.add(note.id);
          } else hold(note.id, inverseFrom(now, d));
          continue;
        }

        // Deleted by the run: undoing restores it, if its path is still free.
        if (d.live?.before === true) {
          if (now.live && !held?.live) continue;
          // A taken path, or a plan with no room for it, makes it the person's call.
          if (
            held?.live ||
            findClash(livePaths(sql), note.path) !== undefined ||
            overLimit(sql, ctx.now, { notes: 1 }) !== undefined
          )
            hold(note.id, inverseFrom(now, d));
          else {
            write(sql, started, undo, undoRunId, note, { ...note, deletedAt: null }, "restore");
            tightenGrades(sql, started, undo, undoRunId, note.id, note);
            undone.add(note.id);
          }
          continue;
        }

        // Changed by the run, deleted since: nothing to put the values back on.
        if (!now.live || held?.live) {
          hold(note.id, inverseFrom(now, d));
          continue;
        }

        const ops: Array<PatchOp> = [];
        const clash: Diff = { fields: {} };
        const into = (key: string, change: Change<unknown>) =>
          Object.assign(clash.fields, {
            [key]: {
              ...side("before", Object.hasOwn(now.data, key), now.data[key]),
              ...side("after", Object.hasOwn(change, "before"), change.before),
            },
          });
        for (const [key, change] of Object.entries(d.fields)) {
          const has = Object.hasOwn(now.data, key);
          const atAfter = has === Object.hasOwn(change, "after") && deepEqual(now.data[key], change.after);
          if (held?.fields[key] || !atAfter) into(key, change);
          else {
            ops.push(
              Object.hasOwn(change, "before")
                ? { op: "set", path: [key], value: change.before as YamlValue }
                : { op: "unset", path: [key] },
            );
          }
        }
        let raw = patch(note.raw, ops);
        // A move always goes back: `movesBack` checked before anything was undone.
        const path = d.path ? d.path.before : note.path;
        const bodyClash = d.body && (held?.body !== undefined || now.body !== d.body.after);
        if (d.body && !bodyClash) raw = raw.slice(0, splitNote(raw).bodyStart) + (d.body.before ?? "");
        // Part of an undo can leave a note failing its type (a required field removed while the field that made
        // it required stays): the whole step's values then wait for the person instead.
        const failing = raw !== note.raw && fails(raw, note.id);
        if (failing) {
          hold(note.id, inverseFrom(now, d));
          raw = note.raw;
        }
        if (raw !== note.raw || path !== note.path) {
          write(
            sql,
            started,
            undo,
            undoRunId,
            note,
            { ...note, raw, path },
            path !== note.path ? "move" : "update",
          );
          tightenGrades(sql, started, undo, undoRunId, note.id, note);
          undone.add(note.id);
        }
        if (failing) continue;
        const body = bodyClash ? { before: now.body, after: d.body?.before ?? "" } : undefined;
        if (Object.keys(clash.fields).length > 0 || body) hold(note.id, { ...clash, ...(body && { body }) });
      }

      const broken = brokenNotes(sql, typed, ctx.connection);
      if (broken.length > 0) throw new Held({ status: "invalid", issues: broken });

      // A conflict whose target is where the note already is (undoing a run twice) asks nothing of the person
      // and is dropped.
      const conflicts: Array<UndoConflict> = [];
      for (const [noteId, p] of pending) {
        const same = <T>(c: Change<T>) =>
          Object.hasOwn(c, "before") === Object.hasOwn(c, "after") && deepEqual(c.before, c.after);
        const fields = Object.fromEntries(Object.entries(p.fields).filter(([, c]) => !same(c)));
        const d: Diff = {
          fields,
          ...(p.body && !same(p.body) && { body: p.body }),
          ...(p.live && !same(p.live) && { live: p.live }),
        };
        if (Object.keys(fields).length === 0 && !d.body && !d.live) continue;
        conflicts.push({ noteId, proposalId: propose(sql, noteId, d, ctx), diff: d });
      }
      return { status: "applied", runId: undoRunId, undone: [...undone], conflicts };
    },
    () => (manifest ? [manifest] : []),
  );
}
