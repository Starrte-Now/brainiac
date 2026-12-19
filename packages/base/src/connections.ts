// Connections (contract §3): each agent or CLI reaches the record through one, with a level, scopes
// and a hold window. Connecting gives the floor (propose, no sensitive notes, a 3-day hold); anything looser
// needs the person's passkey over the exact grant (contract §4). Tightening never does.
import { createHash, randomBytes } from "node:crypto";

import type { Selection } from "@brainiac/core";
import { pathKey, ulid } from "@brainiac/core";

import { recordAudit } from "./audit.ts";
import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import { DAY_MS } from "./hold.ts";
import type { NoteRow } from "./notes.ts";
import { PERSON, project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";

export type Level = "read" | "propose" | "write";
const LEVELS: ReadonlyArray<Level> = ["read", "propose", "write"];

/** The default hold window (contract §3; the owner's call in #47). */
export const HOLD_DAYS = 3;
const MAX_HOLD_DAYS = 365;

export interface Connection {
  readonly selection?: Selection;
  readonly id: string;
  /** `connector`: a built-in connector acting at the floor (github.ts); never stored, so never granted more. */
  readonly kind: "oauth" | "cli" | "connector";
  /** The MCP client's metadata URL; null for a CLI connection. */
  readonly oauthClientId: string | null;
  readonly level: Level;
  /** Whether it may see sensitive notes. Off until the person grants it. */
  readonly sensitive: boolean;
  /** A separate passkey grant, valid only while sensitive access remains on. */
  readonly directReads: boolean;
  /** Days a write-level change to an existing held value waits; 0 applies it at once. */
  readonly holdDays: number;
  /** Bumped by every change to its grants; a grant signature names the `rev` it was signed at. */
  readonly rev: number;
  readonly createdAt: number;
}

interface ConnectionRow extends Omit<Connection, "sensitive" | "directReads"> {
  readonly directReads: number;
  readonly scopes: string;
  readonly sensitive: number;
}

const fromRow = (row: ConnectionRow): Connection => ({
  // The only legacy value, [], meant no extra constraint. A selected set is always an object.
  ...(row.scopes !== "[]" && { selection: JSON.parse(row.scopes) }),
  id: row.id,
  kind: row.kind,
  oauthClientId: row.oauthClientId,
  level: row.level,
  sensitive: row.sensitive === 1,
  directReads: row.sensitive === 1 && row.directReads === 1,
  holdDays: row.holdDays,
  rev: row.rev,
  createdAt: row.createdAt,
});

const COLUMNS = "id, kind, oauthClientId, level, scopes, sensitive, directReads, holdDays, rev, createdAt";

export function getConnection(sql: Sql, id: string): Connection | undefined {
  const [row] = sql.all<ConnectionRow>(`SELECT ${COLUMNS} FROM connections WHERE id = ?`, id);
  return row && fromRow(row);
}

/** An MCP client's connection, if it has one: the way to end it when the person disconnects the app. */
export function oauthConnection(sql: Sql, oauthClientId: string): Connection | undefined {
  const [row] = sql.all<ConnectionRow>(
    `SELECT ${COLUMNS} FROM connections WHERE oauthClientId = ?`,
    oauthClientId,
  );
  return row && fromRow(row);
}

/** The connection a change's actor names (`connection:<id>`), if it still exists. */
export const connectionOf = (sql: Sql, actor: string): Connection | undefined =>
  actor.startsWith("connection:") ? getConnection(sql, actor.slice("connection:".length)) : undefined;

/** What a connection may read, for `project`. The person (no connection) reads everything. */
export const principalOf = (connection: Connection | undefined): Principal =>
  connection === undefined
    ? PERSON
    : { sensitive: connection.sensitive, ...(connection.selection && { selection: connection.selection }) };

/**
 * A connection as a background run uses it, with nobody there (docs/internals/security.md, "Filer access"): at
 * most propose, so every change it makes waits for the person, and never the sensitive scope. A client asks for
 * this itself with `BACKGROUND_HEADER` on `/mcp`, which is safe to trust because it only ever narrows.
 */
export const inBackground = (connection: Connection): Connection => ({
  ...connection,
  level: connection.level === "read" ? "read" : "propose",
  sensitive: false,
  directReads: false,
});

/** Whether `connection` may see `note`: `project`, the one read check, for a connection. */
export const canSee = (
  connection: Connection | undefined,
  note: Pick<NoteRow, "class" | "type"> & Partial<Pick<NoteRow, "id" | "path">>,
): boolean => project(note, principalOf(connection)) !== undefined;

/**
 * A new connection at the floor: propose, no sensitive notes, the default hold. An MCP client that connects again
 * gets its existing connection back, grants and all.
 */
export function connect(
  sql: Sql,
  input: { readonly kind: "cli" } | { readonly kind: "oauth"; readonly oauthClientId: string },
  now: number,
  selection?: Selection,
): Connection {
  return sql.transaction(() => {
    const oauthClientId = input.kind === "oauth" ? input.oauthClientId : null;
    if (oauthClientId !== null) {
      const [row] = sql.all<ConnectionRow>(
        `SELECT ${COLUMNS} FROM connections WHERE oauthClientId = ?`,
        oauthClientId,
      );
      if (row) return fromRow(row);
    }
    const id = randomBytes(16).toString("base64url");
    sql.all(
      `INSERT INTO connections (id, kind, oauthClientId, level, scopes, sensitive, holdDays, createdAt)
       VALUES (?, ?, ?, 'propose', ?, 0, ?, ?)`,
      id,
      input.kind,
      oauthClientId,
      JSON.stringify(selection ?? []),
      HOLD_DAYS,
      now,
    );
    const connection = getConnection(sql, id);
    if (!connection) throw new Error("INSERT into connections stored no row");
    return connection;
  });
}

/** An MCP client the person disconnected and hasn't let back in. */
export interface BlockedApp {
  readonly oauthClientId: string;
  readonly at: number;
}

/** The apps the person disconnected, newest first: the way to see them and let one back in. */
export const blockedApps = (sql: Sql): Array<BlockedApp> =>
  sql.all<BlockedApp>("SELECT oauthClientId, at FROM blocked_apps ORDER BY at DESC, oauthClientId");

export const isBlocked = (sql: Sql, oauthClientId: string): boolean =>
  sql.all("SELECT 1 FROM blocked_apps WHERE oauthClientId = ?", oauthClientId).length > 0;

/**
 * The person disconnects an MCP client: its connection ends with everything they granted it, and it stays out. The
 * OAuth server (Clerk) may still hold its sign-in and issue it tokens for up to a day at a time, which the record
 * can't recall, so the record refuses the app itself until `allowApp`. Returns the connection it ended, if any.
 */
export function blockApp(sql: Sql, oauthClientId: string, now: number): Connection | undefined {
  return sql.transaction(() => {
    const connection = oauthConnection(sql, oauthClientId);
    if (connection) disconnect(sql, connection.id);
    sql.all(
      "INSERT INTO blocked_apps (oauthClientId, at) VALUES (?, ?) ON CONFLICT (oauthClientId) DO NOTHING",
      oauthClientId,
      now,
    );
    return connection;
  });
}

/** Lets a disconnected app back in: its next call connects it again at the floor. False if it wasn't kept out. */
export const allowApp = (sql: Sql, oauthClientId: string): boolean =>
  sql.all("DELETE FROM blocked_apps WHERE oauthClientId = ? RETURNING oauthClientId", oauthClientId).length >
  0;

/** Ends a connection and every token it has. Its open proposals stay for the person, and no longer apply on their own. */
export function disconnect(sql: Sql, id: string): void {
  sql.transaction(() => {
    sql.all("DELETE FROM tokens WHERE connectionId = ?", id);
    sql.all("DELETE FROM connections WHERE id = ?", id);
    // Its last search's ranking (held-search.ts) has no call left to explain.
    sql.all("DELETE FROM last_searches WHERE actor = ?", `connection:${id}`);
  });
}

// A CLI token names its record, so the Worker can route it without a lookup: `brn_<base id>_<secret>`. The record
// keeps only a hash of the whole token, so a token naming another record's id matches nothing there.
const TOKEN = /^brn_([0-9a-f]{1,128})_([\w-]{43})$/;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The record a CLI token names, for routing only (`/sync`, `/cli/logout`): the record itself decides whether the token is good. */
export const tokenBase = (token: string): string | undefined => TOKEN.exec(token)?.[1];

/** A new token for a CLI connection of the record `baseId`. Shown once; the record keeps only its hash. */
export function mintToken(sql: Sql, baseId: string, connectionId: string, now: number): string {
  const connection = getConnection(sql, connectionId);
  if (connection?.kind !== "cli") throw new Error("Only a CLI connection has tokens.");
  if (!/^[0-9a-f]{1,128}$/.test(baseId)) throw new Error(`Not a record id: ${baseId}`);
  const token = `brn_${baseId}_${randomBytes(32).toString("base64url")}`;
  sql.all(
    "INSERT INTO tokens (id, connectionId, hash) VALUES (?, ?, ?)",
    ulid(now),
    connectionId,
    tokenHash(token),
  );
  return token;
}

/** The connection a CLI token belongs to, if the token is this record's, unrevoked and unexpired. */
export function authenticate(sql: Sql, token: string, now: number): Connection | undefined {
  if (!TOKEN.test(token)) return undefined;
  const [row] = sql.all<ConnectionRow>(
    `SELECT ${COLUMNS.split(", ")
      .map((column) => `connections.${column}`)
      .join(", ")}
     FROM tokens JOIN connections ON connections.id = tokens.connectionId
     WHERE tokens.hash = ? AND tokens.revokedAt IS NULL AND (tokens.expiresAt IS NULL OR tokens.expiresAt > ?)`,
    tokenHash(token),
    now,
  );
  return row && fromRow(row);
}

/** The grants a connection would have, and the `rev` they were decided at: what the person's passkey signs. */
export interface GrantPlan {
  /** null explicitly restores all notes. Omission preserves the current selection. */
  readonly selection?: Selection | null;
  readonly connectionId: string;
  readonly rev: number;
  readonly level: Level;
  readonly sensitive: boolean;
  /** Omission signs a grant with direct reads off, including for older callers. */
  readonly directReads?: boolean;
  readonly holdDays: number;
}

export type Granted = { readonly connection: Connection } | { readonly error: string };

const list = (v: unknown): v is Array<string> =>
  Array.isArray(v) && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 1024);

export function validSelection(value: unknown): value is Selection | null {
  if (value === null) return true;
  if (!value || typeof value !== "object" || !("notes" in value && "types" in value && "folders" in value))
    return false;
  if (!list(value.notes) || !list(value.types) || !list(value.folders)) return false;
  try {
    return value.folders.every((folder) => pathKey(folder).length > 0);
  } catch {
    return false;
  }
}

function contains(before: Selection | undefined, next: Selection | null) {
  return (
    !before ||
    (next !== null &&
      next.notes.every((id) => before.notes.includes(id)) &&
      next.types.every((t) => before.types.includes(t)) &&
      next.folders.every((f) =>
        before.folders.some((parent) => (pathKey(f) + "/").startsWith(pathKey(parent) + "/")),
      ))
  );
}

function invalidGrant(plan: Omit<GrantPlan, "connectionId" | "rev">): string | undefined {
  if (plan.selection !== undefined && !validSelection(plan.selection)) return "Invalid note selection.";
  if (!LEVELS.includes(plan.level)) return `level must be one of ${LEVELS.join(", ")}.`;
  if (typeof plan.sensitive !== "boolean") return "sensitive must be true or false.";
  if (plan.directReads !== undefined && typeof plan.directReads !== "boolean")
    return "directReads must be true or false.";
  if (plan.directReads && !plan.sensitive) return "Direct reads require sensitive access.";
  if (!Number.isInteger(plan.holdDays) || plan.holdDays < 0 || plan.holdDays > MAX_HOLD_DAYS)
    return `holdDays must be a whole number from 0 to ${MAX_HOLD_DAYS}.`;
  return undefined;
}

/**
 * Sets a connection's grants, and what that means for its waiting held changes: below write they no longer apply
 * on their own (the person decides them), and a longer hold pushes them back by the added days.
 */
function setGrants(sql: Sql, id: string, grants: Omit<GrantPlan, "connectionId" | "rev">): Connection {
  const before = getConnection(sql, id);
  if (!before) throw new Error(`no connection ${id}`);
  const selection = grants.selection === undefined ? before.selection : grants.selection;
  // A queued fill must not outlive the authority that requested it, even after widening again.
  if (selection || grants.level !== "write") sql.all("DELETE FROM fills WHERE connectionId = ?", id);
  sql.all("DELETE FROM last_searches WHERE actor = ?", `connection:${id}`);
  sql.all(
    `UPDATE proposals SET autoApplyAt = CASE WHEN ? THEN NULL ELSE autoApplyAt + ? END
     WHERE actor = ? AND status = 'open' AND autoApplyAt IS NOT NULL`,
    grants.level === "write" ? 0 : 1,
    Math.max(0, grants.holdDays - before.holdDays) * DAY_MS,
    `connection:${id}`,
  );
  sql.all(
    "UPDATE connections SET level = ?, sensitive = ?, directReads = ?, holdDays = ?, scopes = ?, rev = rev + 1 WHERE id = ?",
    grants.level,
    grants.sensitive ? 1 : 0,
    grants.directReads ? 1 : 0,
    grants.holdDays,
    JSON.stringify(selection ?? []),
    id,
  );
  const connection = getConnection(sql, id);
  if (!connection) throw new Error(`connection ${id} vanished inside its own transaction`);
  if (before.directReads !== connection.directReads)
    recordAudit(sql, {
      // Keep the person's decisions out of the agent's last-used time and search telemetry.
      actor: `permission:${id}`,
      tool: connection.directReads ? "Direct reads allowed" : "Direct reads stopped",
      noteIds: [],
      at: Date.now(),
    });
  return connection;
}

/**
 * The challenge for loosening a connection to exactly `plan`: tagged so it can't equal another plan's hash, and over
 * the connection's `rev`, so a check made for it is good for that one grant.
 */
const grantPlan = ({
  connectionId,
  rev,
  level,
  sensitive,
  directReads = false,
  holdDays,
  selection,
}: GrantPlan) => ({
  grant: {
    connectionId,
    rev,
    level,
    sensitive,
    directReads,
    holdDays,
    ...(selection !== undefined && { selection }),
  },
});

export const grantHash = (plan: GrantPlan): string =>
  createHash("sha256")
    .update(canonical(grantPlan(plan)))
    .digest("base64url");

/**
 * Applies grants the person approved with a passkey check. Refused if the connection changed since the plan was
 * made: the plan names the rev it was shown at. The record keeps the signature with the grant it approved, used at
 * once, as the proof contract §4 asks for (the session, record, passkey and time are in its assertion).
 */
export function grant(sql: Sql, plan: GrantPlan, signature: Signature): Granted {
  return sql.transaction((): Granted => {
    const connection = getConnection(sql, plan.connectionId);
    if (!connection) return { error: "That connection is gone." };
    if (connection.rev !== plan.rev)
      return { error: "This connection changed since you signed. Sign again." };
    const invalid = invalidGrant(plan);
    if (invalid !== undefined) return { error: invalid };
    if (plan.directReads && (plan.selection === undefined ? connection.selection : plan.selection))
      return { error: "Selected connections cannot access saved secrets." };
    if (plan.directReads && !connection.sensitive)
      return { error: "Allow sensitive notes first, then approve direct reads separately." };
    if (!recordCheck(sql, grantHash(plan), grantPlan(plan), signature, Date.now()))
      return { error: "This passkey signature was already used." };
    return { connection: setGrants(sql, connection.id, plan) };
  });
}

/** Tightens a connection: a lower level, no sensitive scope, a longer hold. Anything looser needs `grant`. */
export function restrict(
  sql: Sql,
  id: string,
  change: Partial<Omit<GrantPlan, "connectionId" | "rev">>,
): Granted {
  return sql.transaction((): Granted => {
    const connection = getConnection(sql, id);
    if (!connection) return { error: "That connection is gone." };
    const next = {
      selection: change.selection === undefined ? (connection.selection ?? null) : change.selection,
      level: change.level ?? connection.level,
      sensitive: change.sensitive ?? connection.sensitive,
      directReads:
        change.selection || change.sensitive === false
          ? false
          : (change.directReads ?? connection.directReads),
      holdDays: change.holdDays ?? connection.holdDays,
    };
    const invalid = invalidGrant(next);
    if (invalid !== undefined) return { error: invalid };
    const looser =
      !contains(connection.selection, next.selection) ||
      LEVELS.indexOf(next.level) > LEVELS.indexOf(connection.level) ||
      (next.sensitive && !connection.sensitive) ||
      (next.directReads && !connection.directReads) ||
      next.holdDays < connection.holdDays;
    if (looser) return { error: "Loosening a connection needs your passkey." };
    return { connection: setGrants(sql, id, next) };
  });
}

/** A grant the person's passkey hasn't signed yet: they sign `challenge` (`grantHash`) and send it back. */
export type Signable = Granted | { readonly status: "needsApproval"; readonly challenge: string };

/**
 * Each scope takes its own passkey over the full resulting grant. Removing sensitive access clears both
 * scopes, so restoring it later can never revive a direct-read grant.
 */
export function allowScope(
  sql: Sql,
  connectionId: string,
  scope: "sensitive" | "directReads",
  on: boolean,
  signed?: { readonly challenge: string; readonly signature: Signature },
): Signable {
  if (!on) return restrict(sql, connectionId, { [scope]: false });
  const connection = getConnection(sql, connectionId);
  if (!connection) return { error: "That connection is gone." };
  if (connection[scope]) return { connection };
  if (scope === "directReads" && connection.selection)
    return { error: "Selected connections cannot access saved secrets." };
  if (scope === "directReads" && !connection.sensitive)
    return { error: "Allow sensitive notes first, then approve direct reads separately." };
  const { rev, level, holdDays } = connection;
  const plan: GrantPlan = {
    connectionId,
    rev,
    level,
    sensitive: true,
    directReads: scope === "directReads",
    holdDays,
    ...(connection.selection && { selection: connection.selection }),
  };
  const challenge = grantHash(plan);
  if (!signed) return { status: "needsApproval", challenge };
  if (signed.challenge !== challenge)
    return { error: "This connection changed since you signed. Sign again." };
  return grant(sql, plan, signed.signature);
}

/** Compare against the live row, including its revision, on both halves of a passkey check. */
export function selectNotes(
  sql: Sql,
  connectionId: string,
  rev: number,
  selection: Selection | null,
  signed?: { readonly challenge: string; readonly signature: Signature },
): Signable {
  const current = getConnection(sql, connectionId);
  if (!current || current.rev !== rev) return { error: "This connection changed. Reload the page." };
  if (!validSelection(selection)) return { error: "Invalid note selection." };
  if (contains(current.selection, selection)) return restrict(sql, connectionId, { selection });
  const { level, holdDays, sensitive } = current;
  const plan = { connectionId, rev, level, holdDays, sensitive, selection };
  const challenge = grantHash(plan);
  if (!signed) return { status: "needsApproval", challenge };
  if (signed.challenge !== challenge) return { error: "This selection changed. Sign again." };
  return grant(sql, plan, signed.signature);
}

/** What the person calls a connection: the app's host for an MCP client, else the CLI. */
export function connectionName(connection: Pick<Connection, "kind" | "oauthClientId">): string {
  const id = connection.kind === "oauth" ? connection.oauthClientId : null;
  if (id === null) return "Brainiac CLI";
  // A hostless URI (a urn:) has no host to show, so it shows whole.
  return (URL.canParse(id) && new URL(id).host) || id;
}

/** Every connection the record has, newest first. */
export const listConnections = (sql: Sql): Array<Connection> =>
  sql.all<ConnectionRow>(`SELECT ${COLUMNS} FROM connections ORDER BY createdAt DESC, id`).map(fromRow);
