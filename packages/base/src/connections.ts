import { createHash, randomBytes } from "node:crypto";

import type { Selection } from "@kipi/core";
import { pathKey, ulid } from "@kipi/core";

import { recordAudit } from "./audit.ts";
import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import { DAY_MS } from "./hold.ts";
import type { NoteRow } from "./notes.ts";
import { PERSON, project } from "./project.ts";
import type { Principal } from "./project.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export type Level = "read" | "propose" | "write";
export const LEVELS: ReadonlyArray<Level> = ["read", "propose", "write"];
export const isLevel = (value: unknown): value is Level => LEVELS.some((level) => level === value);

/** The default hold window (contract §3; the owner's call in #47). */
export const HOLD_DAYS = 3;
const MAX_HOLD_DAYS = 365;

export interface Connection {
  readonly selection?: Selection;
  readonly id: string;
  readonly kind: "oauth" | "cli" | "connector";
  readonly oauthClientId: string | null;
  readonly level: Level;
  readonly sensitive: boolean;
  readonly directReads: boolean;
  /** Whether it may work in the person's companies, as them and never past their role there. */
  readonly companies: boolean;
  /**
   * Since when a file this laptop adds is opened to agents once its checks read all of it and find nothing. Absent
   * while the person hasn't let it.
   */
  readonly filesOpenSince?: number;
  readonly holdDays: number;
  readonly rev: number;
  readonly createdAt: number;
}

interface ConnectionRow extends Omit<
  Connection,
  "sensitive" | "directReads" | "companies" | "filesOpenSince"
> {
  readonly directReads: number;
  readonly companies: number;
  readonly opensFiles: number;
  readonly scopes: "[]" | Json<Selection>;
  readonly sensitive: number;
}

const fromRow = (row: ConnectionRow): Connection => ({
  ...(row.scopes !== "[]" && { selection: fromJson(row.scopes) }),
  id: row.id,
  kind: row.kind,
  oauthClientId: row.oauthClientId,
  level: row.level,
  sensitive: row.sensitive === 1,
  directReads: row.sensitive === 1 && row.directReads === 1,
  companies: row.companies === 1,
  ...(row.opensFiles > 0 && { filesOpenSince: row.opensFiles }),
  holdDays: row.holdDays,
  rev: row.rev,
  createdAt: row.createdAt,
});

const COLUMNS =
  "id, kind, oauthClientId, level, scopes, sensitive, directReads, companies, opensFiles, holdDays, rev, createdAt";

export function getConnection(sql: Sql, id: string): Connection | undefined {
  const [row] = sql.all<ConnectionRow>(`SELECT ${COLUMNS} FROM connections WHERE id = ?`, id);
  return row && fromRow(row);
}

export function oauthConnection(sql: Sql, oauthClientId: string): Connection | undefined {
  const [row] = sql.all<ConnectionRow>(
    `SELECT ${COLUMNS} FROM connections WHERE oauthClientId = ?`,
    oauthClientId,
  );
  return row && fromRow(row);
}

export const connectionOf = (sql: Sql, actor: string): Connection | undefined =>
  actor.startsWith("connection:") ? getConnection(sql, actor.slice("connection:".length)) : undefined;

export const principalOf = (connection: Connection | undefined): Principal =>
  connection === undefined
    ? PERSON
    : { sensitive: connection.sensitive, ...(connection.selection && { selection: connection.selection }) };

export const inBackground = (connection: Connection): Connection => ({
  ...connection,
  level: connection.level === "read" ? "read" : "propose",
  sensitive: false,
  directReads: false,
});

export const canSee = (
  connection: Connection | undefined,
  note: Pick<NoteRow, "class" | "type"> & Partial<Pick<NoteRow, "id" | "path">>,
): boolean => project(note, principalOf(connection)) !== undefined;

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
      selection ? toJson(selection) : "[]",
      HOLD_DAYS,
      now,
    );
    const connection = getConnection(sql, id);
    if (!connection) throw new Error("INSERT into connections stored no row");
    return connection;
  });
}

/** Set in a company's record alone (company.ts `startCompany`). */
export const COMPANY = "company";

export const isCompany = (sql: Sql): boolean =>
  sql.all("SELECT 1 FROM meta WHERE key = ?", COMPANY).length > 0;

const SEAT = "member:";

/** The same for one person each time they join, so what they wrote and the note about them stay theirs. */
export const seatId = (userId: string): string =>
  createHash("sha256").update(`${SEAT}${userId}`).digest("base64url").slice(0, 22);

/** A member's place in a company's record: a connection, so every rule on what one may see and change holds for them. */
export function seatConnection(
  sql: Sql,
  userId: string,
  grants: Pick<Connection, "level" | "sensitive">,
  now: number,
): Connection {
  const id = seatId(userId);
  return sql.transaction(() => {
    const seat = getConnection(sql, id);
    if (seat && seat.level === grants.level && seat.sensitive === grants.sensitive) return seat;
    if (!seat)
      sql.all(
        `INSERT INTO connections (id, kind, oauthClientId, level, scopes, holdDays, createdAt)
         VALUES (?, 'oauth', ?, 'read', '[]', 0, ?)`,
        id,
        `${SEAT}${userId}`,
        now,
      );
    return setGrants(sql, id, { ...grants, holdDays: 0 });
  });
}

export const isSeat = (connection: Pick<Connection, "oauthClientId">): boolean =>
  connection.oauthClientId?.startsWith(SEAT) ?? false;

export interface BlockedApp {
  readonly oauthClientId: string;
  readonly at: number;
}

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

export const allowApp = (sql: Sql, oauthClientId: string): boolean =>
  sql.all("DELETE FROM blocked_apps WHERE oauthClientId = ? RETURNING oauthClientId", oauthClientId).length >
  0;

export function disconnect(sql: Sql, id: string): void {
  sql.transaction(() => {
    sql.all("DELETE FROM tokens WHERE connectionId = ?", id);
    sql.all("DELETE FROM connections WHERE id = ?", id);
    sql.all("DELETE FROM last_searches WHERE actor = ?", `connection:${id}`);
  });
}

const TOKEN = /^brn_([0-9a-f]{1,128})_([\w-]{43})$/;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export const tokenBase = (token: string): string | undefined => TOKEN.exec(token)?.[1];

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

export interface GrantPlan {
  readonly selection?: Selection | null;
  readonly connectionId: string;
  readonly rev: number;
  readonly level: Level;
  readonly sensitive: boolean;
  readonly directReads?: boolean;
  readonly companies?: boolean;
  readonly opensFiles?: boolean;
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
  if (plan.companies !== undefined && typeof plan.companies !== "boolean")
    return "companies must be true or false.";
  if (plan.opensFiles !== undefined && typeof plan.opensFiles !== "boolean")
    return "opensFiles must be true or false.";
  if (plan.directReads && !plan.sensitive) return "Direct reads require sensitive access.";
  if (!Number.isInteger(plan.holdDays) || plan.holdDays < 0 || plan.holdDays > MAX_HOLD_DAYS)
    return `holdDays must be a whole number from 0 to ${MAX_HOLD_DAYS}.`;
  return undefined;
}

function setGrants(sql: Sql, id: string, grants: Omit<GrantPlan, "connectionId" | "rev">): Connection {
  const before = getConnection(sql, id);
  if (!before) throw new Error(`no connection ${id}`);
  const selection = grants.selection === undefined ? before.selection : grants.selection;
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
    "UPDATE connections SET level = ?, sensitive = ?, directReads = ?, companies = ?, opensFiles = ?, holdDays = ?, scopes = ?, rev = rev + 1 WHERE id = ?",
    grants.level,
    grants.sensitive ? 1 : 0,
    grants.directReads ? 1 : 0,
    (grants.companies ?? before.companies) ? 1 : 0,
    // A laptop limited to selected notes adds no files, and widening it again mustn't bring this back.
    !selection && (grants.opensFiles ?? before.filesOpenSince !== undefined)
      ? (before.filesOpenSince ?? Date.now())
      : 0,
    grants.holdDays,
    selection ? toJson(selection) : "[]",
    id,
  );
  const connection = getConnection(sql, id);
  if (!connection) throw new Error(`connection ${id} vanished inside its own transaction`);
  if (before.filesOpenSince !== connection.filesOpenSince)
    recordAudit(sql, {
      actor: `permission:${id}`,
      tool:
        connection.filesOpenSince !== undefined
          ? "Files it adds open to agents"
          : "Files it adds wait for you",
      noteIds: [],
      at: Date.now(),
    });
  if (before.directReads !== connection.directReads)
    recordAudit(sql, {
      actor: `permission:${id}`,
      tool: connection.directReads ? "Direct reads allowed" : "Direct reads stopped",
      noteIds: [],
      at: Date.now(),
    });
  return connection;
}

const grantPlan = ({
  connectionId,
  rev,
  level,
  sensitive,
  directReads = false,
  companies,
  opensFiles,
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
    ...(companies !== undefined && { companies }),
    ...(opensFiles !== undefined && { opensFiles }),
    ...(selection !== undefined && { selection }),
  },
});

export const grantHash = (plan: GrantPlan): string =>
  createHash("sha256")
    .update(canonical(grantPlan(plan)))
    .digest("base64url");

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
      companies: change.companies ?? connection.companies,
      opensFiles: change.opensFiles ?? connection.filesOpenSince !== undefined,
      holdDays: change.holdDays ?? connection.holdDays,
    };
    const invalid = invalidGrant(next);
    if (invalid !== undefined) return { error: invalid };
    const looser =
      !contains(connection.selection, next.selection) ||
      LEVELS.indexOf(next.level) > LEVELS.indexOf(connection.level) ||
      (next.sensitive && !connection.sensitive) ||
      (next.directReads && !connection.directReads) ||
      (next.companies && !connection.companies) ||
      (next.opensFiles && connection.filesOpenSince === undefined) ||
      next.holdDays < connection.holdDays;
    if (looser) return { error: "Loosening a connection needs your passkey." };
    return { connection: setGrants(sql, id, next) };
  });
}

export type Signable = Granted | { readonly status: "needsApproval"; readonly challenge: string };

const SCOPES = ["sensitive", "directReads", "companies", "opensFiles"] as const;
export type Scope = (typeof SCOPES)[number];
export const isScope = (value: unknown): value is Scope => SCOPES.some((scope) => scope === value);

export function allowScope(
  sql: Sql,
  connectionId: string,
  scope: Scope,
  on: boolean,
  signed?: { readonly challenge: string; readonly signature: Signature },
): Signable {
  if (!on) return restrict(sql, connectionId, { [scope]: false });
  const connection = getConnection(sql, connectionId);
  if (!connection) return { error: "That connection is gone." };
  const has = scope === "opensFiles" ? connection.filesOpenSince !== undefined : connection[scope];
  if (has) return { connection };
  if (scope === "directReads" && connection.selection)
    return { error: "Selected connections cannot access saved secrets." };
  if (scope === "directReads" && !connection.sensitive)
    return { error: "Allow sensitive notes first, then approve direct reads separately." };
  if (scope === "opensFiles" && (connection.kind !== "cli" || connection.selection))
    return { error: "Only a laptop that sees your whole record adds files." };
  const { rev, level, holdDays } = connection;
  const plan: GrantPlan = {
    connectionId,
    rev,
    level,
    holdDays,
    // Neither of these changes what the connection itself may see.
    ...(scope === "companies" || scope === "opensFiles"
      ? { sensitive: connection.sensitive, directReads: connection.directReads, [scope]: true }
      : { sensitive: true, directReads: scope === "directReads" }),
    ...(connection.selection && { selection: connection.selection }),
  };
  const challenge = grantHash(plan);
  if (!signed) return { status: "needsApproval", challenge };
  if (signed.challenge !== challenge)
    return { error: "This connection changed since you signed. Sign again." };
  return grant(sql, plan, signed.signature);
}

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

/** Raising the level, or shortening how long a changed fact waits, takes the person's passkey. The rest doesn't. */
export function setLevel(
  sql: Sql,
  connectionId: string,
  rev: number,
  change: Pick<GrantPlan, "level" | "holdDays">,
  signed?: { readonly challenge: string; readonly signature: Signature },
): Signable {
  const current = getConnection(sql, connectionId);
  if (!current || current.rev !== rev) return { error: "This connection changed. Reload the page." };
  const { level, holdDays } = change;
  if (level === current.level && holdDays === current.holdDays) return { connection: current };
  if (LEVELS.indexOf(level) <= LEVELS.indexOf(current.level) && holdDays >= current.holdDays)
    return restrict(sql, connectionId, { level, holdDays });
  const { sensitive, directReads, selection } = current;
  const plan: GrantPlan = {
    connectionId,
    rev,
    level,
    holdDays,
    sensitive,
    directReads,
    ...(selection && { selection }),
  };
  const invalid = invalidGrant(plan);
  if (invalid !== undefined) return { error: invalid };
  const challenge = grantHash(plan);
  if (!signed) return { status: "needsApproval", challenge };
  if (signed.challenge !== challenge)
    return { error: "This isn't the change you approved. Approve it again." };
  return grant(sql, plan, signed.signature);
}

export function connectionName(connection: Pick<Connection, "kind" | "oauthClientId">): string {
  const id = connection.kind === "oauth" ? connection.oauthClientId : null;
  if (id === null) return "Kipi CLI";
  if (id.startsWith(SEAT)) return "A member";
  // A hostless URI (a urn:) has no host to show, so it shows whole.
  return (URL.canParse(id) && new URL(id).host) || id;
}

export const listConnections = (sql: Sql): Array<Connection> =>
  sql.all<ConnectionRow>(`SELECT ${COLUMNS} FROM connections ORDER BY createdAt DESC, id`).map(fromRow);
