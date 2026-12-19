// Why a note is sensitive, which other sensitive notes quote it, and whether an edit to a loosened note adds a
// new grade trigger that must tighten it again (contract §4, §5).
import {
  deepEqual,
  gradeFields,
  gradeOccurrences,
  holdsGrades,
  isUlid,
  normalizePath,
  PathError,
  pathKey,
  resolveRelation,
  sensitiveArea,
} from "@brainiac/core";

import { relationResolver } from "./approvals.ts";
import type { Connection } from "./connections.ts";
import type { Forbidden } from "./mutate.ts";
import { getNote } from "./notes.ts";
import type { NoteClass, NoteRow } from "./notes.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";

/** Another live note linked to this one's privacy: quoted by it, or quoting it. */
export interface PrivacyNoteRef {
  readonly id: string;
  readonly path: string;
  readonly title: string;
}

/**
 * Why a note is sensitive and which other sensitive notes quote it (they stay sensitive when this one is loosened).
 * Only for the person on the site: it names sensitive notes and their fields.
 */
export interface NotePrivacy {
  readonly class: NoteClass;
  /** The sensitive folder the note sits in (`sensitiveArea`), if any. */
  readonly folder: string | null;
  /** The note's type when that type is always sensitive (`Education`), else null. */
  readonly type: string | null;
  /** Grade fields the note's front-matter holds (`gradeFields`). */
  readonly gradeFields: ReadonlyArray<string>;
  /** Live sensitive notes this note quotes (Draft `claims`, Question `about`). */
  readonly quotes: ReadonlyArray<PrivacyNoteRef>;
  /** Live sensitive notes that quote this note: loosening this one leaves them sensitive. */
  readonly quotedBy: ReadonlyArray<PrivacyNoteRef>;
}

interface LiveRef {
  readonly id: string;
  readonly path: string;
  readonly title: string | null;
  readonly class: NoteClass;
}

/**
 * Builds pre- or post-transaction resolvers for Draft claims (ULID or root-relative path) and Question `about`
 * relations (ULID or note-relative path). When `started` is passed, notes modified in the transaction resolve
 * against their pre-transaction paths so moving a note in a batch doesn't make an existing relation look new.
 */
function targetResolvers(sql: Sql, started?: ReadonlyMap<string, NoteRow | undefined>) {
  let byKey: Map<string, LiveRef> | undefined;
  let byId: Map<string, LiveRef> | undefined;
  const load = () => {
    if (byKey && byId) return { byKey, byId };
    byId = new Map<string, LiveRef>();
    for (const row of sql.all<LiveRef>("SELECT id, path, title, class FROM notes WHERE deletedAt IS NULL"))
      byId.set(row.id, row);
    if (started) {
      for (const [id, prev] of started) {
        if (prev && prev.deletedAt === null)
          byId.set(id, { id: prev.id, path: prev.path, title: prev.title, class: prev.class });
        else byId.delete(id);
      }
    }
    byKey = new Map([...byId.values()].map((row) => [pathKey(row.path), row]));
    return { byKey, byId };
  };
  const claim = (from: Pick<NoteRow, "id" | "path">, ref: unknown): LiveRef | undefined => {
    if (typeof ref !== "string") return undefined;
    let found: LiveRef | undefined;
    if (isUlid(ref)) {
      if (started?.has(ref)) {
        const prev = started.get(ref);
        if (prev && prev.deletedAt === null)
          found = { id: prev.id, path: prev.path, title: prev.title, class: prev.class };
      } else {
        const note = getNote(sql, ref);
        if (note && note.deletedAt === null)
          found = { id: note.id, path: note.path, title: note.title, class: note.class };
      }
    } else {
      const { byKey: map } = load();
      // Resolve from the record root first (matching checkDraft), then note-relative (`../../facts/...`).
      try {
        found = map.get(pathKey(normalizePath(ref)));
      } catch (error) {
        if (!(error instanceof PathError)) throw error;
      }
      if (!found) {
        try {
          found = map.get(pathKey(resolveRelation(from.path, ref)));
        } catch (error) {
          if (!(error instanceof PathError)) throw error;
        }
      }
    }
    return found && found.id !== from.id ? found : undefined;
  };
  const relation = (from: Pick<NoteRow, "id" | "path">, ref: unknown): string | undefined => {
    if (!started) return relationResolver(sql)(from, ref);
    if (typeof ref !== "string") return undefined;
    let id: string | undefined;
    if (isUlid(ref)) {
      if (started.has(ref)) id = started.get(ref)?.deletedAt === null ? ref : undefined;
      else id = getNote(sql, ref)?.deletedAt === null ? ref : undefined;
    } else {
      try {
        id = load().byKey.get(pathKey(resolveRelation(from.path, ref)))?.id;
      } catch (error) {
        if (!(error instanceof PathError)) throw error;
      }
    }
    return id === from.id ? undefined : id;
  };
  return { claim, relation };
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Draft `claims` entries that name a note. */
function claimsOf(data: Readonly<Record<string, unknown>>): Array<Readonly<Record<string, unknown>>> {
  const claims = data["claims"];
  if (!Array.isArray(claims)) return [];
  return claims.filter(
    (entry): entry is Readonly<Record<string, unknown>> =>
      isRecord(entry) && typeof entry["note"] === "string",
  );
}

/** Reject unsafe citations in the same transaction, before the draft reaches the change feed.
 * Missing and private references give the same error. Older resumes can still be read or moved. */
export function resumeIssue(
  sql: Sql,
  note: NoteRow,
  before: NoteRow | undefined,
  reader: Principal,
): string | undefined {
  const data = JSON.parse(note.fm);
  if (data.kind !== "resume") return;
  const prior = before && JSON.parse(before.fm);
  const changed = prior?.kind !== "resume" || !deepEqual(prior.claims, data.claims);
  const targets = targetResolvers(sql);
  for (const claim of claimsOf(data)) {
    if (changed && !Number.isInteger(claim["rev"]))
      return "Include the source revision (rev) in each resume claim.";
    const target = targets.claim(note, claim["note"]);
    const source = target && project(getNote(sql, target.id), reader);
    if (!source || (note.class === "normal" && source.class !== "normal"))
      return "Check that cited sources are available. A normal resume needs normal sources.";
  }
}

const bump = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);

/**
 * Counts every grade trigger a note currently matches: `type:Education`, each grade occurrence and value slot
 * (`gradeOccurrences`), and (for Draft claims and graded Questions) the cited note they match on. Using counts
 * preserves a person's passkey loosening through edits to existing fields while re-tightening if a new grade field,
 * another graded array item or container entry, a new Question value slot, or a newly quoted grade is added.
 */
function gradeTriggers(
  note: Pick<NoteRow, "id" | "path">,
  data: Readonly<Record<string, unknown>>,
  targets: ReturnType<typeof targetResolvers> | undefined,
): Map<string, number> {
  const triggers = new Map<string, number>();
  if (data["type"] === "Education") bump(triggers, "type:Education");
  const occurrences = gradeOccurrences(data);
  for (const occurrence of occurrences) bump(triggers, `field:${occurrence}`);
  for (const claim of claimsOf(data)) {
    const slots = gradeOccurrences(claim);
    if (slots.length === 0) continue;
    const rawNote = String(claim["note"]);
    const target = targets ? (targets.claim(note, rawNote)?.id ?? rawNote.toLowerCase()) : rawNote;
    for (const slot of slots) bump(triggers, `claim:${target}:${slot}`);
  }
  if (data["type"] === "Question" && typeof data["about"] === "string" && occurrences.length > 0) {
    const target = targets
      ? (targets.relation(note, data["about"]) ?? data["about"].toLowerCase())
      : data["about"];
    bump(triggers, `about:${target}`);
  }
  return triggers;
}

/**
 * Whether a write that took a note from `before` to `after` must make it sensitive (contract §5): it holds grades
 * (core `holdsGrades`) and is new, restored from deleted, or gained a grade trigger it didn't already hold. A live
 * note loosened by the person stays normal through edits that add no new grade trigger.
 */
export function gainsGrades(
  sql: Sql,
  before: NoteRow | undefined,
  after: NoteRow,
  started?: ReadonlyMap<string, NoteRow | undefined>,
  literalLinks = false,
): boolean {
  if (after.class !== "normal") return false;
  const afterData: Readonly<Record<string, unknown>> = JSON.parse(after.fm);
  if (!holdsGrades(afterData)) return false;
  if (before === undefined || before.deletedAt !== null) return true;
  // Selected connections cannot move notes. Compare link text exactly so changing an id to a
  // path cannot confirm the two name the same hidden grade.
  const beforeTriggers = gradeTriggers(
    before,
    JSON.parse(before.fm),
    literalLinks ? undefined : targetResolvers(sql, started),
  );
  const afterTriggers = gradeTriggers(after, afterData, literalLinks ? undefined : targetResolvers(sql));
  for (const [trigger, count] of afterTriggers) {
    if (count > (beforeTriggers.get(trigger) ?? 0)) return true;
  }
  return false;
}

const toRef = (row: Pick<LiveRef, "id" | "path" | "title">): PrivacyNoteRef => ({
  id: row.id,
  path: row.path,
  title: row.title ?? row.path,
});

/** For the person only: why a note is sensitive, and which other sensitive notes quote it. */
export function notePrivacy(
  sql: Sql,
  noteId: string,
  ctx: { readonly connection?: Connection | undefined },
): NotePrivacy | Forbidden | { readonly error: string } {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you see this." };
  const note = getNote(sql, noteId);
  if (!note || note.deletedAt !== null) return { error: "No such note." };
  const data: Readonly<Record<string, unknown>> = JSON.parse(note.fm);
  const { claim: claimTarget, relation: resolveRel } = targetResolvers(sql);

  const quoted = new Map<string, PrivacyNoteRef>();
  if (data["type"] === "Draft") {
    for (const claim of claimsOf(data)) {
      const target = claimTarget(note, claim["note"]);
      if (target && target.class === "sensitive") quoted.set(target.id, toRef(target));
    }
  } else if (data["type"] === "Question") {
    const targetId = resolveRel(note, data["about"]);
    const target = targetId === undefined ? undefined : getNote(sql, targetId);
    if (target && target.deletedAt === null && target.class === "sensitive")
      quoted.set(target.id, toRef(target));
  }

  const quoting: Array<PrivacyNoteRef> = [];
  for (const other of sql.all<Pick<NoteRow, "id" | "path" | "title" | "fm" | "type">>(
    `SELECT id, path, title, fm, type FROM notes
     WHERE deletedAt IS NULL AND class = 'sensitive' AND id != ? AND type IN ('Draft', 'Question')
     ORDER BY path`,
    note.id,
  )) {
    const otherData: Readonly<Record<string, unknown>> = JSON.parse(other.fm);
    const cites =
      other.type === "Draft"
        ? claimsOf(otherData).some((claim) => claimTarget(other, claim["note"])?.id === note.id)
        : resolveRel(other, otherData["about"]) === note.id;
    if (cites) quoting.push(toRef(other));
  }

  return {
    class: note.class,
    folder: sensitiveArea(note.path) ?? null,
    type: data["type"] === "Education" ? "Education" : null,
    gradeFields: gradeFields(data),
    quotes: [...quoted.values()].toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    quotedBy: quoting,
  };
}
