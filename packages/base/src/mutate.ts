import { createHash } from "node:crypto";

import {
  areaClass,
  breachesOf,
  bodyVerified,
  BUILT_IN_TYPES,
  deepEqual,
  findClash,
  GRADE_FIELDS,
  holdsGrades,
  isFields,
  startsSensitive,
  isRelationPath,
  isUlid,
  isYamlList,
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
  ruleIssues,
  rulesIn,
  ruleText,
  splitNote,
  str,
  ulid,
  validate,
  valueAt,
} from "@kipi/core";
import type { Breach, Diff, Fields, Issue, Path, PatchOp, PlanItem, Rule, YamlValue } from "@kipi/core";

import { pend, planOf, relationResolver, relationTarget, settle, wasAsked } from "./approvals.ts";
import type { Effect, Grant, NeedsApproval, Unsigned } from "./approvals.ts";
import { canSee, isCompany, isSeat, principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { PERSON, project } from "./project.ts";
import type { Principal } from "./project.ts";
import { diff, side, stateOf } from "./diff.ts";
import type { State } from "./diff.ts";
import { DAY_MS, holds, manifestOf, recordHeld } from "./hold.ts";
import type { Action, Proposed } from "./hold.ts";
import { enqueue } from "./jobs.ts";
import {
  attachmentPath,
  fieldsOf,
  filePaths,
  getNote,
  houseRules,
  notePaths,
  otherSidecars,
  putNote,
  toldOf,
  TOMBSTONE_MS,
  usedPaths,
} from "./notes.ts";
import type { NoteClass, NoteRow } from "./notes.ts";
import { changeTypes, brokenNotes, revertTypes } from "./organize.ts";
import type { TypeChange } from "./organize.ts";
import { overLimit } from "./plan.ts";
import { gainsGrades, resumeIssue } from "./privacy.ts";
import { chunkNote, putChunks, refreshChunks } from "./search.ts";
import { decodeLink, mapProseSpans, MARKDOWN_LINK } from "./markdown-links.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export interface Context extends Grant {
  readonly actor: string;
  readonly runId?: string;
  readonly now: number;
  readonly connection?: Connection;
  readonly reader?: Principal;
  readonly readOnly?: boolean;
}

export interface Forbidden {
  readonly status: "forbidden";
  readonly reason: string;
}

export type Mutation =
  | {
      readonly op: "create";
      readonly path: string;
      readonly raw: string;
      readonly class: NoteClass;
      readonly existingUpload?: true;
    }
  | {
      readonly op: "patch";
      readonly noteId: string;
      readonly baseRev: number;
      readonly ops: ReadonlyArray<PatchOp>;
    }
  | {
      readonly op: "put";
      readonly noteId: string;
      readonly baseRev: number;
      readonly raw: string;
      readonly path?: string;
    }
  | { readonly op: "delete"; readonly noteId: string; readonly baseRev: number }
  | { readonly op: "classify"; readonly noteId: string; readonly baseRev: number; readonly class: NoteClass }
  | { readonly op: "move"; readonly noteId: string; readonly baseRev: number; readonly path: string };

export type MutationResult =
  | {
      readonly status: "applied";
      readonly noteId: string;
      readonly rev: number;
      readonly seq: number;
      readonly runId: string;
    }
  | { readonly status: "conflict"; readonly noteId: string; readonly rev: number }
  | { readonly status: "invalid"; readonly issues: ReadonlyArray<Issue> }
  | NeedsApproval
  | Proposed
  | Forbidden;

interface Change<T> {
  readonly before?: T;
  readonly after?: T;
}

type Started = Map<string, NoteRow | undefined>;

type Invalid = Extract<MutationResult, { readonly status: "invalid" }>;

const effectOf = (items: ReadonlyArray<PlanItem>) =>
  fromJson(
    toJson(
      items.map((item) => ({ noteId: item.noteId, path: item.path, class: item.class, patch: item.patch })),
    ),
  );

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

const supersedesOf = (note: NoteRow | undefined): YamlValue | undefined =>
  note && note.deletedAt === null ? fieldsOf(note)["supersedes"] : undefined;

function blindEdge(sql: Sql, reader: Principal, { before, after }: Effect): boolean {
  const was = supersedesOf(before);
  const is = supersedesOf(after);
  if (deepEqual(was, is) && before?.path === after.path) return false;
  const blind = (from: NoteRow | undefined, relation: unknown) => {
    if (relation === undefined) return false;
    const target = relationTarget(sql, from, relation);
    return target
      ? !project(target, reader)
      : !reader.sensitive || reader.types !== undefined || !!reader.selection;
  };
  return blind(before, was) || blind(after, is);
}

/** Whether a company keeps this kind of note for its owners to decide, like its goals. */
function forOwner(sql: Sql, { before, after }: Effect): boolean {
  const types = manifestOf(sql)?.types ?? {};
  return [before?.type, after.type].some((type) => type && Object.hasOwn(types, type) && types[type]?.owner);
}

const accountOf = (note: NoteRow | undefined) =>
  note?.type === "TeamMember" && note.deletedAt === null ? str(fieldsOf(note)["account"]) : undefined;

/**
 * Whether a member's change is to a teammate's own note, or to whose a note is. Who said what, and the address a form
 * about them takes, both follow that note, so only they and the owners write it.
 */
const anothers = (seat: Connection, { before, after }: Effect): boolean => {
  const [was, is] = [accountOf(before), accountOf(after)];
  return was !== is || (was !== undefined && was !== seat.id);
};

const SENT = new Set(["submitted", "interview", "decision"]);

function frozenBy(
  sql: Sql,
  { before, after }: Effect,
  started: Started,
  reader: Principal,
): NoteRow | undefined {
  if (!before || before.deletedAt !== null || before.type !== "Draft") return undefined;
  if (
    after.raw === before.raw &&
    after.path === before.path &&
    (after.class === before.class || after.class === "sensitive") &&
    after.deletedAt === null
  )
    return undefined;
  const beforeData = fieldsOf(before);
  const relation = beforeData["for"];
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
  if (reader.selection && !project(application, reader))
    throw new Held(invalid("note", "Cannot change this draft."));
  if (application?.type !== "Application" || !SENT.has(str(fieldsOf(application)["status"]) ?? ""))
    return undefined;
  const { for: was, ...rest } = beforeData;
  const { for: is, ...now } = fieldsOf(after);
  const followed =
    was !== is &&
    after.deletedAt === null &&
    after.path === before.path &&
    deepEqual(rest, now) &&
    splitNote(after.raw).body === splitNote(before.raw).body &&
    relationTarget(sql, after, is)?.id === application.id;
  return followed ? undefined : application;
}

const rulesOf = (note: NoteRow | undefined): Array<Rule> =>
  note && note.deletedAt === null ? rulesIn(fieldsOf(note)) : [];

/** Where a change writes what the person's rules never allow, and the note didn't already say it there. */
function newBreaches(sql: Sql, { before, after }: Effect): Array<Breach> {
  if (after.deletedAt !== null) return [];
  const rules = houseRules(sql).flatMap(rulesOf);
  if (rules.length === 0) return [];
  const manifest = manifestOf(sql);
  const had =
    before && before.deletedAt === null ? breachesOf(rules, fieldsOf(before), before.raw, manifest) : [];
  return breachesOf(rules, fieldsOf(after), after.raw, manifest).filter(
    (now) => !had.some((was) => was.field === now.field && was.rule.say === now.rule.say),
  );
}

function refusalOf(sql: Sql, { rule, field }: Breach, reader: Principal): string {
  const told = toldOf(sql, rule, reader);
  const why = told.because === undefined ? "" : ` (${told.because})`;
  return `${field === "body" ? "The text" : field} says ${ruleText(told)}, which the person's rules never allow${why}. Nothing was written. Say it another way or leave it out.`;
}

/** Whether a change takes away or weakens a rule, which is the person's alone to do. */
function loosensRules({ before, after }: Effect): boolean {
  const kept = rulesOf(after);
  return rulesOf(before).some(
    (rule) => !kept.some((now) => now.say === rule.say && now.unless === rule.unless),
  );
}

function judged<T extends { readonly status: string }>(
  sql: Sql,
  ctx: Context,
  scope: "change" | "undo" | "organize",
  action: Action,
  released: ReadonlyArray<PlanItem> | undefined,
  fn: (started: Started) => T,
  extra: () => ReadonlyArray<PlanItem> = () => [],
): T | NeedsApproval | Proposed | Forbidden | Invalid {
  const { connection } = ctx;
  if (connection?.level === "read") return { status: "forbidden", reason: "This connection can only read." };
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
        if (
          reader.selection &&
          (scope !== "change" ||
            effects.some(
              ({ before, after }) =>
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
          if (ctx.review && !connection) {
            const target = supersedesOf(effect.after);
            const expected = fieldsOf(effect.after)["supersedes_rev"];
            const prior = effect.before ? fieldsOf(effect.before)["supersedes_rev"] : undefined;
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
                  message: `${effect.before?.path} is the version sent with its application, so it stays as it was. Write a new version, or move the application back to preparing first.`,
                },
              ],
            });
        }
        // The person may write what they like about themselves, and review tells them. No agent may write it for them. A
        // connector only passes on what GitHub or ORCID calls something. A held change applying by itself is still the
        // agent's: one that breaks a rule made since stays for the person.
        if (connection && connection.kind !== "connector") {
          const breach = effects.flatMap((effect) => newBreaches(sql, effect))[0];
          if (breach) throw new Held(invalid(breach.field, refusalOf(sql, breach, reader)));
        }
        if (reader !== PERSON && effects.some((effect) => blindEdge(sql, reader, effect)))
          throw new Held({
            status: "invalid",
            issues: [
              { field: "supersedes", message: "supersedes must name a note this connection can see." },
            ],
          });
        if (connection && isSeat(connection) && effects.some((effect) => anothers(connection, effect)))
          throw new Held({
            status: "invalid",
            issues: [
              {
                field: "account",
                message: "Whose note this is, only they or an owner of the company change.",
              },
            ],
          });
        const verdict = settle(sql, effects, ctx, scope, extra());
        if (verdict === "signed" || !connection || released || effects.length === 0) {
          if (typeof verdict === "object") throw new Held(verdict);
          return result;
        }
        if (
          connection.level === "propose" ||
          effects.some((effect) => forOwner(sql, effect) || loosensRules(effect))
        )
          throw new Held({ autoApplyAt: null, effects });
        if (verdict) throw new Held(verdict);
        if (connection.holdDays > 0) {
          const manifest = manifestOf(sql);
          if (effects.some((effect) => holds(sql, manifest, effect)))
            throw new Held({
              // A company can't see its members' agents cut off or narrowed in their own records, so what one left
              // held there never applies by itself: an owner decides it.
              autoApplyAt: isSeat(connection) ? null : ctx.now + connection.holdDays * DAY_MS,
              effects,
            });
        }
        return result;
      });
    } catch (error) {
      if (!(error instanceof Held)) throw error;
      if ("status" in error.verdict) {
        if (error.verdict.status !== "needsApproval") return error.verdict;
        // Asking again by itself would put back what the person just turned down.
        if (ctx.connection && ctx.approvalId !== undefined && !wasAsked(sql, ctx.approvalId))
          return {
            status: "forbidden",
            reason:
              "Nothing changed: the person turned this down, or didn't answer in time. Ask them before you send it again, without approval_id.",
          };
        return pend(sql, error.verdict, ctx.actor, ctx.now);
      }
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

function aboutGrades(sql: Sql, question: NoteRow, data: Fields): boolean {
  const target = relationTarget(sql, question, data["about"]);
  return target !== undefined && holdsGrades(fieldsOf(target));
}

const questionsAbout = (sql: Sql, note: NoteRow) => {
  const resolve = relationResolver(sql);
  return sql
    .all<NoteRow>(`SELECT * FROM notes WHERE type = 'Question' AND class = 'normal'`)
    .filter((question) => resolve(question, fieldsOf(question)["about"]) === note.id);
};

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const invalid = (field: string, message: string): Invalid => ({
  status: "invalid",
  issues: [{ field, message }],
});

function nextSeq(sql: Sql): number {
  const [row] = sql.all<{ value: string }>(
    `INSERT INTO meta (key, value) VALUES ('seq', '1')
     ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`,
  );
  return Number(row?.value);
}

function check(
  sql: Sql,
  raw: string,
  was?: Pick<NoteRow, "id" | "type">,
  manifest?: string | null,
): Array<Issue> | Fields {
  let data: Fields;
  try {
    data = parseNote(raw).data;
  } catch (error) {
    if (error instanceof NoteParseError) return [{ field: "front-matter", message: error.message }];
    throw error;
  }
  if (was !== undefined && data["id"] !== was.id)
    return [{ field: "id", message: "A note's id never changes." }];
  const parsed =
    manifest === undefined ? manifestOf(sql) : manifest === null ? undefined : parseManifest(manifest);
  const issues = [
    ...validate(parsed ?? NO_MANIFEST, data, {
      undeclared: !parsed || (was !== undefined && (was.type ?? undefined) === data["type"]),
    }),
    ...ruleIssues(data).map((message) => ({ field: "never", message })),
  ];
  return issues.length > 0 ? issues : data;
}

function syncRestoredAttachment(
  sql: Sql,
  prev: NoteRow,
  next: Pick<NoteRow, "id" | "path" | "raw" | "class" | "deletedAt">,
  attachment: { readonly sha256: string; readonly path: string },
): Pick<NoteRow, "id" | "path" | "raw" | "class" | "deletedAt"> {
  const previous = fieldsOf(prev)["file"];
  const raw = parseNote(next.raw).data;
  if (typeof previous !== "string" || raw["file"] !== previous) return next;
  const target = relationTo(next.path, attachment.path);
  const resolved = attachmentPath({ path: next.path, fm: prev.fm });
  const updated =
    resolved === undefined || pathKey(resolved) !== pathKey(attachment.path)
      ? { ...next, raw: patch(next.raw, [{ op: "set", path: ["file"], value: target }]) }
      : next;
  sql.all("UPDATE files SET deletedBy = NULL WHERE sha256 = ? AND deletedBy IS NOT NULL", attachment.sha256);
  return updated;
}

/** `raw` without its stale checks: a check covers the values and body in `was`, the note as the person checked it, never
 * what replaced them. An edit that sets the check itself keeps it, and so does a move, which only rewrites links. */
function retireChecks(was: { readonly data: Fields; readonly body: string }, raw: string): string {
  const before = was.data;
  const after = parseNote(raw).data;
  const block = before["verified"];
  if (block === undefined || !deepEqual(block, after["verified"])) return raw;
  const sameBody = was.body === splitNote(raw).body;
  const same = (key: string) =>
    deepEqual(before[key], after[key]) && deepEqual(valueAt(before, key), valueAt(after, key));
  const dropped = () => patch(raw, [{ op: "unset", path: ["verified"] }]);
  const claim = before["type"] === "ProjectClaim" ? BUILT_IN_TYPES["ProjectClaim"] : undefined;
  if (claim && !Object.keys(claim.fields).every(same)) return dropped();
  const checked = isFields(block) ? block["fields"] : undefined;
  if (!isYamlList(checked))
    return sameBody && Object.keys({ ...before, ...after }).every(same) ? raw : dropped();
  const kept = checked.filter((field) => typeof field === "string" && same(field));
  const body = bodyVerified(before);
  if (kept.length === checked.length && (sameBody || !body)) return raw;
  if (kept.length === 0 && !(body && sameBody)) return dropped();
  return patch(raw, [
    { op: "set", path: ["verified", "fields"], value: kept },
    ...(body && !sameBody ? [{ op: "unset", path: ["verified", "body"] } as const] : []),
  ]);
}

type Op = "create" | "update" | "delete" | "restore" | "classify" | "move";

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
  const file =
    prev && !restored && prev.path !== next.path
      ? fileMove(sql, prev, next.path, JSON.stringify(parseNote(next.raw).data))
      : undefined;
  if (file === "taken") throw new Error(`${next.path}: its file's place is taken.`);
  if (file && file.from !== file.to)
    sql.all("UPDATE files SET path = ? WHERE sha256 = ?", file.to, file.sha256);
  let deletedFile: string | undefined;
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
        next = syncRestoredAttachment(sql, prev, next, attachment);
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
  const kept = prev && prev.deletedAt !== null && next.deletedAt !== null ? prev.deletedFile : null;
  putNote(sql, { ...next, rev, seq, hash: sha256(next.raw), deletedFile: deletedFile ?? kept });
  const stored = getNote(sql, next.id);
  sql.all(
    "INSERT INTO revisions (noteId, rev, raw, patch, actor, runId, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    next.id,
    rev,
    next.raw,
    toJson(diff(stateOf(prev), stateOf(stored))),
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
  if (next.deletedAt !== null) putChunks(sql, next.id, rev, []);
  else if (
    (prev && prev.class !== next.class) ||
    sql.all("SELECT 1 FROM chunks WHERE noteId = ? LIMIT 1", next.id).length > 0
  )
    refreshChunks(sql, next.id, rev, stored ? chunkNote(stored) : []);
  if (next.deletedAt === null) enqueue(sql, "index", next.id, rev);
  else sql.all("DELETE FROM jobs WHERE noteId = ?", next.id);
  if (next.deletedAt === null && stored?.type === "Project" && isCompany(sql))
    enqueue(sql, "project", next.id, rev);
  return { status: "applied", noteId: next.id, rev, seq, runId };
}

export function mutate(sql: Sql, mutation: Mutation, ctx: Context): MutationResult {
  return judged(sql, ctx, "change", mutation, undefined, (started) => applyOne(sql, started, mutation, ctx));
}

/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment -- Migration 31 pins the function source, including its JSON.parse calls. */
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
/* oxlint-enable typescript/no-unsafe-argument, typescript/no-unsafe-member-access, typescript/no-unsafe-assignment */

/** Tightens the notes from before sensitive areas and test scores were enforced on create, and the changes held on
 * them. A note the person loosened with a passkey stays loosened: used approvals are never purged. */
export function classifyAreas(sql: Sql): void {
  const loosened = new Set(
    sql
      .all<{ items: Json<ReadonlyArray<PlanItem>> }>("SELECT items FROM approvals WHERE usedAt IS NOT NULL")
      .flatMap(({ items }) => fromJson(items))
      .filter((item) => item.patch.class?.after === "normal")
      .map((item) => item.noteId),
  );
  const found = sql
    .all<NoteRow>("SELECT * FROM notes WHERE class = 'normal'")
    .filter((note) => !loosened.has(note.id) && startsSensitive(fieldsOf(note), note.path));
  const ids = new Set([...found.flatMap((note) => questionsAbout(sql, note)), ...found].map(({ id }) => id));
  const classified = new Map<string, { readonly from: number; readonly to: number }>();
  for (const id of ids) {
    const note = getNote(sql, id);
    if (note?.class !== "normal") continue;
    const result = mutate(
      sql,
      { op: "classify", noteId: id, baseRev: note.rev, class: "sensitive" },
      { actor: "migration", now: Date.now() },
    );
    if (result.status !== "applied") throw new Error(`areas migration: ${id}: ${JSON.stringify(result)}`);
    classified.set(id, { from: note.rev, to: result.rev });
  }
  const rebased = <T extends { readonly noteId: string; readonly baseRev: number }>(step: T): T => {
    const bump = classified.get(step.noteId);
    return bump && step.baseRev >= bump.from
      ? { ...step, baseRev: step.baseRev + bump.to - bump.from }
      : step;
  };
  const moved = (mutation: Mutation): Mutation => ("baseRev" in mutation ? rebased(mutation) : mutation);
  for (const proposal of sql.all<{
    id: string;
    patch: Json<ReadonlyArray<PlanItem>>;
    action: Json<Action> | null;
  }>("SELECT id, patch, action FROM proposals WHERE status = 'open' AND kind = 'change'")) {
    const items = fromJson(proposal.patch);
    const patched = heldWithGrades(sql, items.map(rebased), new Set(classified.keys()));
    if (deepEqual(patched, items)) continue;
    const action = proposal.action === null ? null : fromJson(proposal.action);
    const actionNow =
      action === null || action.op === "undo"
        ? action
        : action.op === "batch"
          ? { ...action, mutations: action.mutations.map(moved) }
          : moved(action);
    sql.all(
      "UPDATE proposals SET patch = ?, action = ? WHERE id = ?",
      toJson(patched),
      actionNow && toJson(actionNow),
      proposal.id,
    );
  }
}

const makesSensitive = (item: PlanItem): PlanItem => ({
  ...item,
  class: "sensitive",
  patch: { ...item.patch, class: { before: "normal", after: "sensitive" } },
});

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
    const after: Fields = Object.fromEntries(
      Object.entries(item.patch.fields).flatMap(([field, c]) =>
        c.after === undefined ? [] : [[field, c.after]],
      ),
    );
    if (item.baseRev === 0 || !note)
      return startsSensitive(after, item.path) ? { ...item, class: "sensitive" } : item;
    const now = fieldsOf(note);
    // Still normal while it holds grades: the person loosened it, and an edit that adds none keeps that.
    if (holdsGrades(now) || !holdsGrades({ ...now, ...after })) return item;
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

const GRADE_WORDS = ["education", ...GRADE_FIELDS];

function rawHoldsGrades(raw: string): boolean {
  try {
    return holdsGrades(parseNote(raw).data);
  } catch (error) {
    if (error instanceof NoteParseError) return false;
    throw error;
  }
}

export function release(
  sql: Sql,
  mutation: Mutation,
  plan: ReadonlyArray<PlanItem>,
  ctx: Context,
): MutationResult {
  return judged(sql, ctx, "change", mutation, plan, (started) => applyOne(sql, started, mutation, ctx));
}

export interface BatchApplied {
  readonly status: "applied";
  readonly runId: string;
  readonly notes: ReadonlyArray<{ readonly noteId: string; readonly rev: number }>;
}

export type BatchResult =
  | BatchApplied
  | (Exclude<MutationResult, { readonly status: "applied" }> & { readonly at?: number });

class Refused extends Error {
  readonly result: Exclude<MutationResult, { readonly status: "applied" }>;
  readonly at: number | undefined;
  constructor(result: Refused["result"], at?: number) {
    super("refused");
    this.result = result;
    this.at = at;
  }
}

export function mutateAll(sql: Sql, mutations: ReadonlyArray<Mutation>, ctx: Context): BatchResult {
  return batch(sql, mutations, { ...ctx, runId: ctx.runId ?? ulid(ctx.now) }, undefined);
}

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
  readonly types: ReadonlyArray<string>;
}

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
        for (const noteId of placed) {
          const note = getNote(sql, noteId);
          if (
            note &&
            note.class === "normal" &&
            (areaClass(note.path) === "sensitive" ||
              (started.has(noteId) && gainsGrades(sql, started.get(noteId), note, started)))
          )
            step({ op: "classify", noteId, baseRev: note.rev, class: "sensitive" });
        }
        const broken = brokenNotes(sql, typed, run.connection);
        if (broken.length > 0) throw new Held({ status: "invalid", issues: broken });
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
    const id = str(data["id"]) ?? "";
    if (
      reader.selection &&
      !project({ id, path, class: mutation.class, type: str(data["type"]) ?? null }, reader)
    )
      return invalid("note", "This change is outside the connection’s selection.");
    if (getNote(sql, id))
      return reader.selection
        ? invalid("note", "Cannot create this note.")
        : invalid("id", `A note with id ${id} already exists.`);
    if (findClash(usedPaths(sql), path) !== undefined)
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
      {
        id,
        path,
        raw: mutation.raw,
        class: startsSensitive(data, path) ? "sensitive" : mutation.class,
        deletedAt: null,
      },
      "create",
    );
  }

  const note = getNote(sql, mutation.noteId);
  const deleted = note?.deletedAt !== null;
  if (
    !note ||
    (note.deletedAt !== null &&
      !(mutation.op === "classify" && mutation.class === "sensitive") &&
      (mutation.op !== "put" || note.deletedAt + TOMBSTONE_MS <= ctx.now)) ||
    !canSee(ctx.connection, note) ||
    !project(note, ctx.reader ?? PERSON)
  ) {
    return invalid("noteId", `No note with id ${mutation.noteId}.`);
  }
  if (note.rev !== mutation.baseRev) return { status: "conflict", noteId: note.id, rev: note.rev };
  const reader = ctx.reader ?? principalOf(ctx.connection);
  if (
    reader.selection &&
    (mutation.op === "move" ||
      (deleted && mutation.op === "put" && mutation.path !== undefined && mutation.path !== note.path))
  )
    return invalid("path", "Move this note on the site.");
  if (reader.selection && attachmentPath(note) && (deleted || mutation.op === "delete"))
    return invalid("note", "Manage attached files on the site.");
  if (mutation.op === "delete")
    return write(sql, started, ctx, runId, note, { ...note, deletedAt: ctx.now }, "delete");
  if (mutation.op === "classify") {
    if (mutation.class === note.class)
      return { status: "applied", noteId: note.id, rev: note.rev, seq: note.seq, runId };
    const result = write(sql, started, ctx, runId, note, { ...note, class: mutation.class }, "classify");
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
  const paths = deleted ? notePaths(sql) : [];
  if (deleted && findClash([...paths, ...filePaths(sql)], path) !== undefined)
    return reader.selection
      ? invalid("note", "Cannot restore this note.")
      : invalid("path", `${path} is taken since this note was deleted.`);
  if (path !== note.path) {
    raw = movedText(raw, note.path, path, new Set(paths.map(pathKey)));
  }
  if (!deleted || raw !== note.raw) {
    const data = check(sql, raw, note);
    if (Array.isArray(data))
      return reader.selection
        ? invalid("note", "Cannot change this note.")
        : { status: "invalid", issues: data };
    raw = retireChecks({ data: fieldsOf(note), body: splitNote(note.raw).body }, raw);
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
  return (!deferClass && tightenGrades(sql, started, ctx, runId, note.id, note)) || result;
}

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
  const others = notePaths(sql).filter((p) => pathKey(p) !== pathKey(note.path));
  if (findClash([...others, ...filePaths(sql)], path) !== undefined)
    return invalid("path", `${path} is taken.`);
  const file = fileMove(sql, note, path);
  if (file === "taken")
    return invalid(
      "path",
      `This note's file would move beside it, onto a file or note already there. Pick another folder.`,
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
    .filter(({ referrer, text }) => text !== referrer.raw && !Array.isArray(check(sql, text, referrer)));
  const sees = (other: NoteRow) =>
    canSee(ctx.connection, other) && project(other, ctx.reader ?? PERSON) !== undefined;
  if (referrers.some(({ referrer }) => !sees(referrer)))
    return invalid("path", "Notes you can't see link to this note, so only the person can move it.");
  const moved = write(sql, started, ctx, runId, note, { ...note, path, raw }, "move");
  for (const { referrer, text } of referrers)
    write(sql, started, ctx, runId, referrer, { ...referrer, raw: text }, "update");
  return moved;
}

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
  const dest = attachmentPath({ path: to, fm }) ?? stored.path;
  if (paths.some((row) => row !== stored && pathKey(row.path) === pathKey(dest))) return "taken";
  if (pathKey(dest) !== key && findClash(notePaths(sql), dest) !== undefined) return "taken";
  return { from: stored.path, to: dest, sha256: stored.sha256 };
}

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

const UNMOVED = new Set(["id", "file"]);

function relationsIn(value: unknown, at: ReadonlyArray<string | number>): Array<{ at: Path; value: string }> {
  if (typeof value === "string") return isRelationPath(value) ? [{ at, value }] : [];
  if (Array.isArray(value)) return value.flatMap((item, i) => relationsIn(item, [...at, i]));
  if (typeof value === "object" && value !== null)
    return Object.entries(value).flatMap(([key, item]) =>
      at.length === 0 && UNMOVED.has(key) ? [] : relationsIn(item, [...at, key]),
    );
  return [];
}

const resolved = (from: string, relation: string): string | undefined => {
  try {
    return resolveRelation(from, relation);
  } catch (error) {
    if (error instanceof PathError) return undefined;
    throw error;
  }
};

function rewritten(raw: string, from: string, retarget: (target: string) => string | undefined): string {
  const { data } = parseNote(raw);
  const ops: Array<PatchOp> = relationsIn(data, []).flatMap(({ at, value }) => {
    const target = resolved(from, value);
    const next = target === undefined ? undefined : retarget(target);
    return next === undefined ? [] : [{ op: "set", path: at, value: next }];
  });
  const text = ops.length > 0 ? patch(raw, ops) : raw;
  const start = splitNote(text).bodyStart;
  const body = mapProseSpans(text.slice(start), (segment) =>
    segment.replaceAll(
      MARKDOWN_LINK,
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
        const target = resolved(from, decodeLink(path));
        const next = target === undefined ? undefined : retarget(target);
        if (next === undefined) return link;
        const angle = anglePath !== undefined;
        // Angle-bracketed destinations allow spaces as-is; bare destinations encode whitespace.
        const formatted = angle || (decodeLink(path) === path && !/\s/.test(next)) ? next : encodeURI(next);
        return `${open}${formatted}${close}`;
      },
    ),
  );
  return text.slice(0, start) + body;
}

function movedText(raw: string, from: string, to: string, live: ReadonlySet<string>): string {
  const self = pathKey(from);
  return rewritten(raw, from, (target) => {
    const key = pathKey(target);
    if (key === self) return relationTo(to, to);
    return live.has(key) ? relationTo(to, target) : undefined;
  });
}

const renamedIn = (raw: string, at: string, from: string, to: string): string =>
  rewritten(raw, at, (target) => (pathKey(target) === pathKey(from) ? relationTo(at, to) : undefined));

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

export function propose(sql: Sql, noteId: string, change: Diff, ctx: Context): string {
  const [waiting] = sql.all<{ id: string }>(
    "SELECT id FROM proposals WHERE status = 'open' AND kind = 'conflict' AND noteId = ? AND actor = ? AND patch = ?",
    noteId,
    ctx.actor,
    toJson(change),
  );
  if (waiting) return waiting.id;
  const id = ulid(ctx.now);
  sql.all(
    "INSERT INTO proposals (id, noteId, patch, actor, status, kind) VALUES (?, ?, ?, ?, 'open', 'conflict')",
    id,
    noteId,
    toJson(change),
    ctx.actor,
  );
  return id;
}

export interface UndoConflict {
  readonly noteId: string;
  readonly proposalId: string;
  readonly diff: Diff;
}

export interface UndoResult {
  readonly status: "applied";
  readonly runId: string;
  readonly undone: ReadonlyArray<string>;
  readonly conflicts: ReadonlyArray<UndoConflict>;
}

/** The note as it was before the revision that left `raw`. */
function stateBefore(raw: string, d: Diff): { readonly data: Fields; readonly body: string } {
  const data = new Map(Object.entries(parseNote(raw).data));
  for (const [key, { before }] of Object.entries(d.fields))
    if (before === undefined) data.delete(key);
    else data.set(key, before);
  return { data: Object.fromEntries(data), body: d.body ? (d.body.before ?? "") : splitNote(raw).body };
}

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

function movesBack(
  sql: Sql,
  revisions: ReadonlyArray<{ readonly noteId: string; readonly patch: Json<Diff> }>,
): { readonly before: string; readonly after: string } | undefined {
  for (const revision of revisions) {
    const { path, live, fields } = fromJson(revision.patch);
    if (!path || live?.before === false) continue;
    const note = getNote(sql, revision.noteId);
    if (note?.deletedAt !== null || note.path !== path.after) return path;
    const file = fields["file"];
    const current = fieldsOf(note)["file"];
    const fm =
      typeof file?.before === "string" && current === file.after
        ? JSON.stringify({ file: file.before })
        : note.fm;
    const back =
      findClash(
        usedPaths(sql).filter((p) => pathKey(p) !== pathKey(note.path)),
        path.before,
      ) === undefined && fileMove(sql, note, path.before, fm) !== "taken";
    if (!back) return path;
  }
  return undefined;
}

export function undoRun(
  sql: Sql,
  runId: string,
  ctx: Context,
): UndoResult | NeedsApproval | Proposed | Forbidden | Invalid {
  const [seq] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'seq'");
  return undoing(sql, { op: "undo", runId, upTo: Number(seq?.value ?? 0) }, ctx, undefined);
}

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
      const revisions = sql.all<{ noteId: string; patch: Json<Diff>; raw: string }>(
        `SELECT revisions.noteId, revisions.patch, revisions.raw FROM revisions
       JOIN changes ON changes.noteId = revisions.noteId AND changes.rev = revisions.rev
       WHERE revisions.runId = ? AND changes.seq <= ? ORDER BY changes.seq DESC`,
        runId,
        upTo,
      );
      const hidden = revisions.some((revision) => {
        const note = getNote(sql, revision.noteId);
        return note !== undefined && !canSee(ctx.connection, note);
      });
      if (hidden) return { status: "forbidden", reason: "This run changed notes this connection can't see." };
      const tightenedForGrades = revisions.some((revision) => {
        const d = fromJson(revision.patch);
        const now = getNote(sql, revision.noteId);
        return (
          d.class?.after === "sensitive" &&
          (rawHoldsGrades(revision.raw) || (now !== undefined && holdsGrades(fieldsOf(now))))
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
      const created = new Set(
        revisions.filter((r) => fromJson(r.patch).live?.before === false).map((r) => r.noteId),
      );
      const pending = new Map<
        string,
        { fields: Record<string, Change<YamlValue>>; body?: Change<string>; live?: Change<boolean> }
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
        if (!note) continue;
        const d = fromJson(revision.patch);
        const now = stateOf(note);
        const held = pending.get(note.id);

        if (d.class) {
          const data = parseNote(revision.raw).data;
          const grades =
            d.class.after === "sensitive" &&
            (holdsGrades(data) ||
              holdsGrades(fieldsOf(note)) ||
              (data["type"] === "Question" && (tightenedForGrades || aboutGrades(sql, note, data))));
          if (!grades && now.live && note.class === d.class.after && !created.has(note.id)) {
            write(sql, started, undo, undoRunId, note, { ...note, class: d.class.before }, "classify");
            undone.add(note.id);
          }
          continue;
        }

        if (d.live?.before === false) {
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

        if (d.live?.before === true) {
          if (now.live && !held?.live) continue;
          if (
            held?.live ||
            findClash(usedPaths(sql), note.path) !== undefined ||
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

        if (!now.live || held?.live) {
          hold(note.id, inverseFrom(now, d));
          continue;
        }

        const ops: Array<PatchOp> = [];
        const clash: Diff = { fields: {} };
        const into = (key: string, change: Change<YamlValue>) =>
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
              change.before !== undefined
                ? { op: "set", path: [key], value: change.before }
                : { op: "unset", path: [key] },
            );
          }
        }
        let raw = patch(note.raw, ops);
        const path = d.path ? d.path.before : note.path;
        const bodyClash = d.body && (held?.body !== undefined || now.body !== d.body.after);
        if (d.body && !bodyClash) raw = raw.slice(0, splitNote(raw).bodyStart) + (d.body.before ?? "");
        const failing = raw !== note.raw && fails(raw, note.id);
        if (failing) {
          hold(note.id, inverseFrom(now, d));
          raw = note.raw;
        } else {
          const restored = d.fields["verified"] !== undefined && clash.fields["verified"] === undefined;
          raw = retireChecks(restored ? stateBefore(revision.raw, d) : now, raw);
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
        const body = bodyClash ? { before: now.body, after: d.body.before ?? "" } : undefined;
        if (Object.keys(clash.fields).length > 0 || body) hold(note.id, { ...clash, ...(body && { body }) });
      }

      const broken = brokenNotes(sql, typed, ctx.connection);
      if (broken.length > 0) throw new Held({ status: "invalid", issues: broken });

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
