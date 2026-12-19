// Approvals (contract §4): a change whose effect alters, clears or deletes a verified value or a checked body, or
// sets verification, lands only with the person's approval of its plan hash, or inside a review session they
// opened. Loosening privacy (a sensitive note made normal) needs its own approval. An approval is a `Signature`:
// the Worker's proof that the person's session checked a passkey for that one plan, which it takes so the check
// counts once (apps/worker/src/auth/approval-passkeys.ts `approvalOf`). This
// module judges effects, hashes plans and keeps each approval to one use, in the mutation's own transaction, so
// cloud and local judge alike.
import { createHash, randomBytes } from "node:crypto";

import {
  bodyVerified,
  deepEqual,
  isUlid,
  PathError,
  pathKey,
  resolveRelation,
  splitNote,
} from "@brainiac/core";
import type { PlanItem } from "@brainiac/core";

import { connectionName, connectionOf } from "./connections.ts";
import { diff, stateOf } from "./diff.ts";
import { getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { MANIFEST, manifestVersion } from "./organize.ts";
import type { Sql } from "./sql.ts";

/** How long a review session lasts after its signature, and how long its nonce waits to be signed. */
export const REVIEW_MS = 10 * 60 * 1000;
/** Deleting more notes than this in one change always needs its own plan-hash signature (contract §4). */
const BULK_DELETE = 5;
/** An update that changes more notes than this needs a signature (contract §4). */
const BULK_UPDATE = 20;
/** A connection's deletes add up over this long: six one-note deletes in a day are a bulk delete too. */
const DELETES_MS = 24 * 60 * 60_000;

/** What one transaction did to one note: the note as it started and as it ended. */
export interface Effect {
  readonly before: NoteRow | undefined;
  readonly after: NoteRow;
}

/** What a change needs signed before it may land. */
export interface Unsigned {
  readonly status: "needsApproval";
  /** What the person approves: base64url SHA-256 over `items`. */
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
}

/**
 * A change held for the person's passkey, with the plan the record keeps for it (`pend`): the id names that plan
 * on the site, and the change cites it once the person signed it there.
 */
export interface NeedsApproval extends Unsigned {
  readonly approvalId: string;
}

/** JSON with object keys sorted, so equal plans hash equally whatever order their fields were built in. */
export const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : typeof value === "object" && value !== null
      ? `{${Object.keys(value)
          .toSorted()
          .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
          .join(",")}}`
      : JSON.stringify(value);

export const planHash = (items: ReadonlyArray<PlanItem>): string =>
  createHash("sha256").update(canonical(items)).digest("base64url");

const liveData = (note: NoteRow | undefined): Readonly<Record<string, unknown>> | undefined =>
  note && note.deletedAt === null ? JSON.parse(note.fm) : undefined;

/**
 * The top-level fields a note's `verified` block covers. `sections.writing` covers `sections`, and also a
 * top-level field literally named `sections.writing`, since front-matter allows both. A block whose `fields` isn't
 * a list of names covers every field and the body (`needsApproval`): when it's unclear what was verified,
 * everything is.
 */
function verifiedFields(verified: unknown): Array<string> | "all" {
  const fields =
    typeof verified === "object" && verified !== null && "fields" in verified ? verified.fields : undefined;
  if (!Array.isArray(fields) || !fields.every((f) => typeof f === "string")) return "all";
  return fields.flatMap((f: string) => [f, f.split(".")[0] ?? f]);
}

/**
 * The live note a relation (a path relative to the note, or an id) names, if any. Paths match as the record
 * matches them, whatever their case or Unicode form, as a Mac or Obsidian would open them. Anything else that
 * reads `supersedes` (an edges table, a "current score" query) must resolve it exactly like this, or a form it
 * accepts and this doesn't would carry an edge past approvals and the hold.
 */
export function relationTarget(sql: Sql, from: NoteRow | undefined, relation: unknown): NoteRow | undefined {
  const id = from && relationResolver(sql)(from, relation);
  return id === undefined ? undefined : getNote(sql, id);
}

/**
 * `relationTarget` for many relations: the id of the live note each relation names, if any. The live paths are
 * read once, on the first path relation, so an id or no relation at all costs no scan of the record. Search's
 * graph hop follows edges with it, so it reads them exactly as approvals do.
 */
export function relationResolver(
  sql: Sql,
): (from: Pick<NoteRow, "id" | "path">, relation: unknown) => string | undefined {
  let byKey: Map<string, string> | undefined;
  return (from, relation) => {
    if (typeof relation !== "string") return undefined;
    let id: string | undefined;
    if (isUlid(relation)) id = getNote(sql, relation)?.deletedAt === null ? relation : undefined;
    else {
      let key: string;
      try {
        key = pathKey(resolveRelation(from.path, relation));
      } catch (error) {
        if (error instanceof PathError) return undefined;
        throw error;
      }
      // The record refuses two live paths that differ only in case or Unicode form, so a key names one note.
      byKey ??= new Map(
        sql
          .all<{ id: string; path: string }>("SELECT id, path FROM notes WHERE deletedAt IS NULL")
          .map((note) => [pathKey(note.path), note.id]),
      );
      id = byKey.get(key);
    }
    return id === from.id ? undefined : id;
  };
}

/** The live verified note a `supersedes` relation names, if any. */
function verifiedTarget(sql: Sql, from: NoteRow | undefined, relation: unknown): string | undefined {
  const target = relationTarget(sql, from, relation);
  return target && Object.hasOwn(liveData(target) ?? {}, "verified") ? target.id : undefined;
}

/**
 * A sensitive note the effect leaves normal: privacy loosened (contract §4). Live or not, since a deleted note
 * comes back with a plain edit, so a normal tombstone made from a sensitive note is as loose as a live one.
 */
const loosens = ({ before, after }: Effect) =>
  before !== undefined && before.class !== "normal" && after.class === "normal";

/** The verified notes an effect adds, moves or removes a `supersedes` edge into. */
function edgesMoved(sql: Sql, { before, after }: Effect): Array<string> {
  const previous = liveData(before);
  const current = liveData(after);
  const was = previous?.["supersedes"];
  const is = current?.["supersedes"];
  const from = previous?.["supersedes_rev"];
  const to = current?.["supersedes_rev"];
  // A relative relation reads from its note's path, so the same text on a moved note can point elsewhere.
  if (deepEqual(was, is) && deepEqual(from, to) && before?.path === after.path) return [];
  // A review decision signs both revisions, even when neither claim was previously checked.
  if (typeof from === "number" || typeof to === "number")
    return [relationTarget(sql, before, was)?.id, relationTarget(sql, after, is)?.id].filter(
      (id) => id !== undefined,
    );
  return [verifiedTarget(sql, before, was), verifiedTarget(sql, after, is)].filter((id) => id !== undefined);
}

/**
 * Whether an effect needs an approval: it sets verification, or it changes a verified note's verification,
 * one of its verified values, its checked body, its type, its path or whether it exists, or it points
 * `supersedes` at a verified note. Judged on the note as the transaction found it and left it, so clearing
 * `verified` first and editing after, in one transaction or two, is caught at the first step.
 */
function needsApproval(sql: Sql, { before, after }: Effect): boolean {
  const was = liveData(before);
  const is = liveData(after);
  if (!deepEqual(was?.["supersedes_rev"], is?.["supersedes_rev"])) return true;
  // Adding, moving or removing an edge into a verified note changes which verified value is current.
  if (edgesMoved(sql, { before, after }).length > 0) return true;
  if (!was || !Object.hasOwn(was, "verified")) return is !== undefined && Object.hasOwn(is, "verified");
  if (!is || before?.path !== after.path) return true;
  const fields = verifiedFields(was["verified"]);
  // `body: true` (core `bodyVerified`) checked the markdown body, byte for byte.
  const bodyGuarded = fields === "all" || bodyVerified(was);
  if (bodyGuarded && splitNote(before?.raw ?? "").body !== splitNote(after.raw).body) return true;
  const guarded = fields === "all" ? [...Object.keys(was), ...Object.keys(is)] : fields;
  return ["verified", "type", "supersedes", ...guarded].some(
    (key) => Object.hasOwn(was, key) !== Object.hasOwn(is, key) || !deepEqual(was[key], is[key]),
  );
}

interface ApprovalRow {
  readonly id: string;
  readonly planHash: string;
  readonly items: string;
  /** Empty while the plan waits for the person: nobody signed it yet. */
  readonly assertion: string;
  readonly actor: string;
  readonly requesters: string;
  readonly at: number;
  readonly usedAt: number | null;
}

interface ReviewRow {
  readonly actor: string;
  readonly items: string;
  readonly assertion: string;
  readonly expiresAt: number;
}

/** What the caller holds: an approval for this exact plan, or a review session. Never from a request body alone. */
export interface Grant {
  readonly approvalId?: string;
  readonly review?: string;
}

/** What a transaction's effects come to, note by note, in a stable order: what a passkey signs. */
export const planOf = (effects: ReadonlyArray<Effect>): Array<PlanItem> =>
  effects
    .map(({ before, after }): PlanItem => ({
      noteId: after.id,
      baseRev: before?.rev ?? 0,
      path: after.path,
      class: after.class,
      patch: diff(stateOf(before), stateOf(after)),
    }))
    .toSorted((a, b) => (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0));

/**
 * Lets a transaction's effects stand, or says what must be signed. An approval covers one plan once: it is used
 * up here, in the transaction that applies it. A review session covers edits (and, for an undo, restores and
 * deletes) to the notes it showed, until it expires. `signed` means the person's signature let it through, which
 * also releases it from the hold window. `extra` is what the transaction did besides notes (a manifest change,
 * organize.ts): it always needs its own plan-hash signature, and so does every `organize` run (contract §4).
 */
export function settle(
  sql: Sql,
  effects: ReadonlyArray<Effect>,
  ctx: Grant & { readonly actor: string; readonly now: number; readonly connection?: object },
  scope: "change" | "undo" | "organize",
  extra: ReadonlyArray<PlanItem> = [],
): Unsigned | "signed" | undefined {
  const deleting = effects.filter(({ before, after }) => liveData(before) && !liveData(after));
  // A connection's deletes over the last day count together, so deleting one note per call doesn't get around the
  // limit. The count includes this transaction's own, which are written by now. Sync edits carry no connection: a
  // folder removed on disk is judged as one change.
  const [recent] =
    ctx.connection && deleting.length > 0
      ? sql.all<{ n: number }>(
          "SELECT count(*) AS n FROM changes WHERE actor = ? AND op = 'delete' AND at > ?",
          ctx.actor,
          ctx.now - DELETES_MS,
        )
      : [];
  // Deleting more than five notes needs a signature whatever they hold, and no review session covers it.
  const bulk = deleting.length > 0 && Math.max(deleting.length, recent?.n ?? 0) > BULK_DELETE;
  // Loosening privacy, like a bulk delete, always needs its own signature: no review session covers it.
  const loosening = effects.some(loosens);
  // A change to more than 20 notes needs a signature too; a review session that showed them all covers it.
  const wide = scope === "change" && effects.length > BULK_UPDATE;
  // A structural change (an organize run, a manifest change) is signed whole, and no review session covers it.
  const structural = scope === "organize" || extra.length > 0;
  const needing =
    bulk || loosening || wide || structural
      ? effects
      : effects.filter((effect) => needsApproval(sql, effect));
  if (needing.length === 0 && extra.length === 0) return undefined;
  const items = [...planOf(effects), ...extra];
  const hash = planHash(items);
  if (ctx.approvalId !== undefined) {
    const [approval] = sql.all<ApprovalRow>("SELECT * FROM approvals WHERE id = ?", ctx.approvalId);
    // A plan still waiting for the person has no signature: citing it lets nothing through.
    if (approval && approval.planHash === hash && approval.assertion !== "" && approval.usedAt === null) {
      sql.all("UPDATE approvals SET usedAt = ? WHERE id = ?", ctx.now, approval.id);
      return "signed";
    }
  }
  if (ctx.review !== undefined) {
    const [review] = sql.all<ReviewRow>("SELECT * FROM review_runs WHERE nonce = ?", ctx.review);
    // The session is the person's own, not a bearer token: its nonce in anyone else's hands does nothing.
    if (
      review &&
      review.actor === ctx.actor &&
      review.assertion !== "" &&
      review.expiresAt > ctx.now &&
      !bulk &&
      !loosening &&
      !structural
    ) {
      const shown = new Set<string>(JSON.parse(review.items));
      // The edges an edit moves count as items too: a session can't redirect one into a note it didn't show.
      const covered = needing.every(
        ({ before, after }) =>
          shown.has(after.id) &&
          edgesMoved(sql, { before, after }).every((id) => shown.has(id)) &&
          (scope === "undo" ||
            (liveData(before) !== undefined && liveData(after) !== undefined && before?.path === after.path)),
      );
      if (covered) return "signed";
    }
  }
  return { status: "needsApproval", planHash: hash, items };
}

/**
 * Proof the person checked a passkey for one approval, as the Worker made it from their session: the session it
 * was (`credentialId`), a counter (0: the rows below keep each approval to one use), and what was checked, kept
 * with the approval as its record (`assertion`).
 */
export interface Signature {
  readonly credentialId: string;
  readonly counter: number;
  readonly assertion: string;
}

/** The highest counter the record has seen from this credential. */
export function lastCounter(sql: Sql, credentialId: string): number {
  const [row] = sql.all<{ counter: number }>(
    "SELECT counter FROM passkey_keys WHERE credentialId = ?",
    credentialId,
  );
  return row?.counter ?? 0;
}

/**
 * Takes a credential's counter forward, or refuses a proof that doesn't move it. A proof from a session always
 * reports 0 and relies on the one-use rows instead; the counter is for a credential that keeps one.
 */
function advance(sql: Sql, signature: Signature): boolean {
  const last = lastCounter(sql, signature.credentialId);
  if ((signature.counter > 0 || last > 0) && signature.counter <= last) return false;
  sql.all(
    `INSERT INTO passkey_keys (credentialId, publicKey, counter) VALUES (?, '', ?)
     ON CONFLICT (credentialId) DO UPDATE SET counter = excluded.counter`,
    signature.credentialId,
    signature.counter,
  );
  return true;
}

/**
 * Advances a credential's counter and records its signature with the change it approved, used at once so nothing
 * can cite it as an unused approval (contract §4). False when the passkey's counter doesn't move forward.
 */
export function recordCheck(
  sql: Sql,
  challenge: string,
  change: Readonly<Record<string, unknown>>,
  signature: Signature,
  now: number,
): boolean {
  if (!advance(sql, signature)) return false;
  sql.all(
    `INSERT INTO approvals (id, planHash, items, assertion, credentialId, at, usedAt, actor)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'human')`,
    randomBytes(16).toString("base64url"),
    challenge,
    canonical(change),
    signature.assertion,
    signature.credentialId,
    now,
    now,
  );
  return true;
}

export type Approved = { readonly approvalId: string } | { readonly error: string };
export type Opened = { readonly review: string } | { readonly error: string };

/**
 * Keeps the plan a held change needs signed, so the person can see and sign it on the site whoever asked (an
 * agent, the laptop's daemon, another tab), and the change can cite it once signed. The same plan asked again
 * gets the same id. Written after the change rolled back, in the caller's transaction, so a dry run keeps none.
 */
export function pend(sql: Sql, plan: Unsigned, actor: string, now: number): NeedsApproval {
  const [given] = sql.all<ApprovalRow>("SELECT * FROM approvals WHERE planHash = ?", plan.planHash);
  if (given) {
    // Another laptop can be waiting for the same exact plan. It needs the approval push too.
    if (
      given.usedAt === null &&
      given.actor !== actor &&
      actor.startsWith("connection:") &&
      !alsoRequested(given, actor)
    )
      sql.all(
        "UPDATE approvals SET requesters = json_insert(requesters, '$[#]', ?) WHERE id = ?",
        actor,
        given.id,
      );
    return { ...plan, approvalId: given.id };
  }
  const approvalId = randomBytes(16).toString("base64url");
  sql.all(
    "INSERT INTO approvals (id, planHash, items, assertion, credentialId, at, actor) VALUES (?, ?, ?, '', '', ?, ?)",
    approvalId,
    plan.planHash,
    JSON.stringify(plan.items),
    now,
    actor,
  );
  return { ...plan, approvalId };
}

/** A plan waiting for the person's passkey, as the site shows it. */
export interface WaitingPlan {
  readonly approvalId: string;
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
  /** Who asked, in the person's words: the site, a laptop, or the agent's app by its host. */
  readonly from: string;
  /** What asked: a tab of the site and a laptop resend on their own once it's signed; an agent waits to be told. */
  readonly by: "site" | "laptop" | "agent";
  readonly at: number;
  /**
   * A note in it moved on since it was asked, so the change can't land as signed: the agent or device asks
   * again, with a new plan.
   */
  readonly stale: boolean;
}

/** How many waiting plans the site lists at once, newest first. */
const PENDING_LIMIT = 50;

/** Who an actor is, for the person reading a plan it asked for. */
function askedBy(sql: Sql, actor: string): Pick<WaitingPlan, "from" | "by"> {
  if (!actor.startsWith("connection:")) return { from: "You, on the site", by: "site" };
  const connection = connectionOf(sql, actor);
  if (!connection) return { from: "A connection you've since disconnected", by: "agent" };
  // A CLI token speaks for the laptop's daemon and for `brainiac mcp serve` alike.
  const laptop = connection.kind !== "oauth" || connection.oauthClientId === null;
  return { from: connectionName(connection), by: laptop ? "laptop" : "agent" };
}

/** Where a plan item's note is now: a note's revision, or for the manifest (organize.ts) the schema's version. */
function revisionOf(sql: Sql, noteId: string): number {
  if (noteId !== MANIFEST) return getNote(sql, noteId)?.rev ?? 0;
  return manifestVersion(sql);
}

const pendingOf = (sql: Sql, row: ApprovalRow): WaitingPlan => {
  const items: Array<PlanItem> = JSON.parse(row.items);
  return {
    approvalId: row.id,
    planHash: row.planHash,
    items,
    ...askedBy(sql, row.actor),
    at: row.at,
    stale: items.some((item) => revisionOf(sql, item.noteId) !== item.baseRev),
  };
};

/**
 * The plans waiting for the person's passkey, newest first, or the one `approvalId` names. The person's alone:
 * only the site's session route reads these, since a plan shows sensitive values.
 */
export function waitingPlans(sql: Sql, approvalId?: string): Array<WaitingPlan> {
  const rows =
    approvalId === undefined
      ? sql.all<ApprovalRow>(
          "SELECT * FROM approvals WHERE assertion = '' ORDER BY at DESC LIMIT ?",
          PENDING_LIMIT,
        )
      : sql.all<ApprovalRow>("SELECT * FROM approvals WHERE id = ? AND assertion = ''", approvalId);
  return rows.map((row) => pendingOf(sql, row));
}

/** The plan the record keeps under `approvalId`, if it still waits for a signature. */
export function waitingItems(sql: Sql, approvalId: string): ReadonlyArray<PlanItem> | undefined {
  return waitingPlans(sql, approvalId)[0]?.items;
}

/** The person turns a waiting plan down: it's gone, and the change asks again with a new one if it's sent again. */
export function decline(sql: Sql, approvalId: string): boolean {
  return sql.all("DELETE FROM approvals WHERE id = ? AND assertion = '' RETURNING id", approvalId).length > 0;
}

export const alsoRequested = (row: ApprovalRow, actor: string): boolean =>
  (JSON.parse(row.requesters) as Array<string>).includes(actor);

/** Approved plans no change has cited yet, newest first: what a sync client resends its blocked edits with. */
export function unused(
  sql: Sql,
  permits?: (row: ApprovalRow) => boolean,
  hash?: string,
): Array<{ readonly planHash: string; readonly approvalId: string }> {
  const signed = "SELECT * FROM approvals WHERE assertion != '' AND usedAt IS NULL";
  const rows =
    hash === undefined
      ? sql.all<ApprovalRow>(signed + " ORDER BY at DESC LIMIT ?", permits ? -1 : PENDING_LIMIT)
      : sql.all<ApprovalRow>(signed + " AND planHash = ?", hash);
  return rows
    .filter((row) => !permits || permits(row))
    .slice(0, PENDING_LIMIT)
    .map((row) => ({ planHash: row.planHash, approvalId: row.id }));
}

/**
 * Records a checked signature over `planHash(items)`, ready for the change to cite once. A plan approved but
 * not yet used gets its approval back, so an answer lost on the way to the site doesn't strand the change. A plan
 * the record kept waiting (`pend`) is signed in place, so the change holding its id lands.
 */
export function recordApproval(
  sql: Sql,
  items: ReadonlyArray<PlanItem>,
  signature: Signature,
  now: number,
): Approved {
  return sql.transaction((): Approved => {
    const hash = planHash(items);
    // A used approval must outlive any chance of its plan recurring (a create at revision 0 after a purge), or
    // a replayed signature from a passkey whose counter stays at 0 would open a fresh one: never prune them.
    // The cost: an identical plan after a purge and recreate can't be approved again.
    const [given] = sql.all<ApprovalRow>("SELECT * FROM approvals WHERE planHash = ?", hash);
    if (given && given.usedAt !== null) return { error: "This plan was already applied." };
    if (given && given.assertion !== "") return { approvalId: given.id };
    // A note moved on while the person was asked: the plan can't land as signed, so it isn't approved.
    if (items.some((item) => revisionOf(sql, item.noteId) !== item.baseRev))
      return { error: "Something in this changed since you were asked. Ask for it again." };
    if (!advance(sql, signature)) return { error: "This passkey signature was already used." };
    if (given) {
      sql.all(
        "UPDATE approvals SET assertion = ?, credentialId = ?, at = ? WHERE id = ?",
        signature.assertion,
        signature.credentialId,
        now,
        given.id,
      );
      return { approvalId: given.id };
    }
    const approvalId = randomBytes(16).toString("base64url");
    sql.all(
      "INSERT INTO approvals (id, planHash, items, assertion, credentialId, at) VALUES (?, ?, ?, ?, ?, ?)",
      approvalId,
      hash,
      JSON.stringify(items),
      signature.assertion,
      signature.credentialId,
      now,
    );
    return { approvalId };
  });
}

/** A nonce for the person (`actor`) to sign, opening a review session over `noteIds` (the items shown). */
export function startReview(sql: Sql, noteIds: ReadonlyArray<string>, actor: string, now: number): string {
  const nonce = randomBytes(32).toString("base64url");
  // Unsigned yet: an empty assertion, and until when it may be signed.
  sql.all(
    "INSERT INTO review_runs (nonce, items, assertion, credentialId, expiresAt, actor) VALUES (?, ?, '', '', ?, ?)",
    nonce,
    JSON.stringify([...new Set(noteIds)]),
    now + REVIEW_MS,
    actor,
  );
  return nonce;
}

/** Opens the session once its nonce is signed: valid for 10 minutes, and only a new signature renews it. */
export function openReview(
  sql: Sql,
  nonce: string,
  actor: string,
  signature: Signature,
  now: number,
): Opened {
  return sql.transaction((): Opened => {
    const [review] = sql.all<ReviewRow>("SELECT * FROM review_runs WHERE nonce = ?", nonce);
    // Only whoever started it may open it, so a session started by anyone else is never signed into theirs.
    if (!review || review.actor !== actor || review.assertion !== "" || review.expiresAt <= now)
      return { error: "This review session can't be opened. Start a new one." };
    if (!advance(sql, signature)) return { error: "This passkey signature was already used." };
    sql.all(
      "UPDATE review_runs SET assertion = ?, credentialId = ?, expiresAt = ? WHERE nonce = ?",
      signature.assertion,
      signature.credentialId,
      now + REVIEW_MS,
      nonce,
    );
    return { review: nonce };
  });
}
