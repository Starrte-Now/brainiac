import { createHash, randomBytes } from "node:crypto";

import {
  bodyVerified,
  deepEqual,
  isUlid,
  PathError,
  pathKey,
  resolveRelation,
  REVIEW_MS,
  splitNote,
} from "@kipi/core";
import type { Fields, PlanItem } from "@kipi/core";

import { memberName } from "./company.ts";
import { connectionName, connectionOf } from "./connections.ts";
import { diff, stateOf } from "./diff.ts";
import { fieldsOf, getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { MANIFEST, manifestVersion } from "./organize.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export const BULK_DELETE = 5;
export const BULK_UPDATE = 20;
const DELETES_MS = 24 * 60 * 60_000;

export interface Effect {
  readonly before: NoteRow | undefined;
  readonly after: NoteRow;
}

export interface Unsigned {
  readonly status: "needsApproval";
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
}

export interface NeedsApproval extends Unsigned {
  readonly approvalId: string;
}

export const canonical = (value: unknown): string =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : typeof value === "object" && value !== null
      ? `{${Object.entries(value)
          .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
          .join(",")}}`
      : JSON.stringify(value);

export const planHash = (items: ReadonlyArray<PlanItem>): string =>
  createHash("sha256").update(canonical(items)).digest("base64url");

const liveData = (note: NoteRow | undefined): Fields | undefined =>
  note && note.deletedAt === null ? fieldsOf(note) : undefined;

function verifiedFields(verified: unknown): Array<string> | "all" {
  const fields =
    typeof verified === "object" && verified !== null && "fields" in verified ? verified.fields : undefined;
  if (!Array.isArray(fields) || !fields.every((f) => typeof f === "string")) return "all";
  return fields.flatMap((f: string) => [f, f.split(".")[0] ?? f]);
}

export function relationTarget(sql: Sql, from: NoteRow | undefined, relation: unknown): NoteRow | undefined {
  const id = from && relationResolver(sql)(from, relation);
  return id === undefined ? undefined : getNote(sql, id);
}

function livePathIndex(sql: Sql, started?: ReadonlyMap<string, NoteRow | undefined>): Map<string, string> {
  const byId = new Map<string, string>(
    sql
      .all<{ id: string; path: string }>("SELECT id, path FROM notes WHERE deletedAt IS NULL")
      .map((note) => [note.id, note.path]),
  );
  if (started) {
    for (const [noteId, prev] of started) {
      if (prev && prev.deletedAt === null) byId.set(noteId, prev.path);
      else byId.delete(noteId);
    }
  }
  return new Map([...byId].map(([noteId, path]) => [pathKey(path), noteId]));
}

export function relationResolver(
  sql: Sql,
  started?: ReadonlyMap<string, NoteRow | undefined>,
): (from: Pick<NoteRow, "id" | "path">, relation: unknown) => string | undefined {
  let byKey: Map<string, string> | undefined;
  return (from, relation) => {
    if (typeof relation !== "string") return undefined;
    let id: string | undefined;
    if (isUlid(relation)) {
      const target = started?.has(relation) ? started.get(relation) : getNote(sql, relation);
      id = target?.deletedAt === null ? relation : undefined;
    } else {
      let key: string;
      try {
        key = pathKey(resolveRelation(from.path, relation));
      } catch (error) {
        if (error instanceof PathError) return undefined;
        throw error;
      }
      byKey ??= livePathIndex(sql, started);
      id = byKey.get(key);
    }
    return id === from.id ? undefined : id;
  };
}

function verifiedTarget(sql: Sql, from: NoteRow | undefined, relation: unknown): string | undefined {
  const target = relationTarget(sql, from, relation);
  return target && Object.hasOwn(liveData(target) ?? {}, "verified") ? target.id : undefined;
}

const loosens = ({ before, after }: Effect) =>
  before !== undefined && before.class !== "normal" && after.class === "normal";

function edgesMoved(sql: Sql, { before, after }: Effect): Array<string> {
  const previous = liveData(before);
  const current = liveData(after);
  const was = previous?.["supersedes"];
  const is = current?.["supersedes"];
  const from = previous?.["supersedes_rev"];
  const to = current?.["supersedes_rev"];
  if (deepEqual(was, is) && deepEqual(from, to) && before?.path === after.path) return [];
  if (typeof from === "number" || typeof to === "number")
    return [relationTarget(sql, before, was)?.id, relationTarget(sql, after, is)?.id].filter(
      (id) => id !== undefined,
    );
  return [verifiedTarget(sql, before, was), verifiedTarget(sql, after, is)].filter((id) => id !== undefined);
}

function needsApproval(sql: Sql, { before, after }: Effect): boolean {
  const was = liveData(before);
  const is = liveData(after);
  if (!deepEqual(was?.["supersedes_rev"], is?.["supersedes_rev"])) return true;
  if (edgesMoved(sql, { before, after }).length > 0) return true;
  if (!was || !Object.hasOwn(was, "verified")) return is !== undefined && Object.hasOwn(is, "verified");
  if (!is || before?.path !== after.path) return true;
  const fields = verifiedFields(was["verified"]);
  const bodyGuarded = fields === "all" || bodyVerified(was);
  if (bodyGuarded && splitNote(before.raw).body !== splitNote(after.raw).body) return true;
  const guarded = fields === "all" ? [...Object.keys(was), ...Object.keys(is)] : fields;
  return ["verified", "type", "supersedes", ...guarded].some(
    (key) => Object.hasOwn(was, key) !== Object.hasOwn(is, key) || !deepEqual(was[key], is[key]),
  );
}

interface ApprovalRow {
  readonly id: string;
  readonly planHash: string;
  readonly items: Json<ReadonlyArray<PlanItem>>;
  readonly assertion: string;
  readonly actor: string;
  readonly requesters: Json<ReadonlyArray<string>>;
  readonly at: number;
  readonly usedAt: number | null;
}

interface ReviewRow {
  readonly actor: string;
  readonly items: Json<ReadonlyArray<string>>;
  readonly assertion: string;
  readonly expiresAt: number;
}

export interface Grant {
  readonly approvalId?: string;
  readonly review?: string;
}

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

export function settle(
  sql: Sql,
  effects: ReadonlyArray<Effect>,
  ctx: Grant & { readonly actor: string; readonly now: number; readonly connection?: object },
  scope: "change" | "undo" | "organize",
  extra: ReadonlyArray<PlanItem> = [],
): Unsigned | "signed" | undefined {
  const deleting = effects.filter(({ before, after }) => liveData(before) && !liveData(after));
  const [recent] =
    ctx.connection && deleting.length > 0
      ? sql.all<{ n: number }>(
          "SELECT count(*) AS n FROM changes WHERE actor = ? AND op = 'delete' AND at > ?",
          ctx.actor,
          ctx.now - DELETES_MS,
        )
      : [];
  const bulk = deleting.length > 0 && Math.max(deleting.length, recent?.n ?? 0) > BULK_DELETE;
  const loosening = effects.some(loosens);
  const wide = scope === "change" && effects.length > BULK_UPDATE;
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
    if (approval && approval.planHash === hash && approval.assertion !== "" && approval.usedAt === null) {
      sql.all("UPDATE approvals SET usedAt = ? WHERE id = ?", ctx.now, approval.id);
      return "signed";
    }
  }
  if (ctx.review !== undefined) {
    const [review] = sql.all<ReviewRow>("SELECT * FROM review_runs WHERE nonce = ?", ctx.review);
    if (
      review &&
      review.actor === ctx.actor &&
      review.assertion !== "" &&
      review.expiresAt > ctx.now &&
      !bulk &&
      !loosening &&
      !structural
    ) {
      const shown = new Set<string>(fromJson(review.items));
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

export interface Signature {
  readonly credentialId: string;
  readonly counter: number;
  readonly assertion: string;
}

function lastCounter(sql: Sql, credentialId: string): number {
  const [row] = sql.all<{ counter: number }>(
    "SELECT counter FROM passkey_keys WHERE credentialId = ?",
    credentialId,
  );
  return row?.counter ?? 0;
}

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

export function recordCheck(
  sql: Sql,
  challenge: string,
  change: object,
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

export function pend(sql: Sql, plan: Unsigned, actor: string, now: number): NeedsApproval {
  const [given] = sql.all<ApprovalRow>("SELECT * FROM approvals WHERE planHash = ?", plan.planHash);
  if (given) {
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
    toJson(plan.items),
    now,
    actor,
  );
  return { ...plan, approvalId };
}

export const wasAsked = (sql: Sql, approvalId: string): boolean =>
  sql.all("SELECT 1 FROM approvals WHERE id = ?", approvalId).length > 0;

export interface WaitingPlan {
  readonly approvalId: string;
  readonly planHash: string;
  readonly items: ReadonlyArray<PlanItem>;
  readonly from: string;
  readonly by: "site" | "laptop" | "agent";
  readonly at: number;
  readonly stale: boolean;
}

const PENDING_LIMIT = 50;

function askedBy(sql: Sql, actor: string): Pick<WaitingPlan, "from" | "by"> {
  const member = memberName(sql, actor);
  if (member !== undefined) return { from: member, by: actor.startsWith("connection:") ? "agent" : "site" };
  if (!actor.startsWith("connection:")) return { from: "You, on the site", by: "site" };
  const connection = connectionOf(sql, actor);
  if (!connection) return { from: "A connection you've since disconnected", by: "agent" };
  const laptop = connection.kind !== "oauth" || connection.oauthClientId === null;
  return { from: connectionName(connection), by: laptop ? "laptop" : "agent" };
}

function revisionOf(sql: Sql, noteId: string): number {
  if (noteId !== MANIFEST) return getNote(sql, noteId)?.rev ?? 0;
  return manifestVersion(sql);
}

const pendingOf = (sql: Sql, row: ApprovalRow): WaitingPlan => {
  const items = fromJson(row.items);
  return {
    approvalId: row.id,
    planHash: row.planHash,
    items,
    ...askedBy(sql, row.actor),
    at: row.at,
    stale: items.some((item) => revisionOf(sql, item.noteId) !== item.baseRev),
  };
};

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

/** Changes whenever a plan starts or stops waiting, so open tabs know to ask again. */
export function waitingMark(sql: Sql): string {
  const [row] = sql.all<{ n: number; at: number | null }>(
    "SELECT COUNT(*) AS n, MAX(at) AS at FROM approvals WHERE assertion = ''",
  );
  return `${row?.n ?? 0}:${row?.at ?? 0}`;
}

export function waitingItems(sql: Sql, approvalId: string): ReadonlyArray<PlanItem> | undefined {
  return waitingPlans(sql, approvalId)[0]?.items;
}

export function decline(sql: Sql, approvalId: string): boolean {
  return sql.all("DELETE FROM approvals WHERE id = ? AND assertion = '' RETURNING id", approvalId).length > 0;
}

export const alsoRequested = (row: ApprovalRow, actor: string): boolean =>
  fromJson(row.requesters).includes(actor);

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

export function recordApproval(
  sql: Sql,
  items: ReadonlyArray<PlanItem>,
  signature: Signature,
  now: number,
): Approved {
  return sql.transaction((): Approved => {
    const hash = planHash(items);
    const [given] = sql.all<ApprovalRow>("SELECT * FROM approvals WHERE planHash = ?", hash);
    if (given && given.usedAt !== null) return { error: "This plan was already applied." };
    if (given && given.assertion !== "") return { approvalId: given.id };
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
      toJson(items),
      signature.assertion,
      signature.credentialId,
      now,
    );
    return { approvalId };
  });
}

export function startReview(sql: Sql, noteIds: ReadonlyArray<string>, actor: string, now: number): string {
  const nonce = randomBytes(32).toString("base64url");
  sql.all(
    "INSERT INTO review_runs (nonce, items, assertion, credentialId, expiresAt, actor) VALUES (?, ?, '', '', ?, ?)",
    nonce,
    toJson([...new Set(noteIds)]),
    now + REVIEW_MS,
    actor,
  );
  return nonce;
}

export function openReview(
  sql: Sql,
  nonce: string,
  actor: string,
  signature: Signature,
  now: number,
): Opened {
  return sql.transaction((): Opened => {
    const [review] = sql.all<ReviewRow>("SELECT * FROM review_runs WHERE nonce = ?", nonce);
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
