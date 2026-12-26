import { project as visible } from "./project.ts";
import { connectionName, listConnections, principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export interface AuditEntry {
  readonly successSeq?: number;
  readonly createdNote?: string;
  readonly actor: string;
  readonly tool: string;
  readonly noteIds: ReadonlyArray<string>;
  readonly approvalId?: string;
  readonly secretName?: string;
  readonly background?: boolean;
  readonly searched?: boolean;
  readonly at: number;
}

export function recordAudit(sql: Sql, entry: AuditEntry): void {
  sql.all(
    "INSERT INTO audit (at, actor, tool, noteIds, secretName, approvalId, background, searched, successSeq, createdNote) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    entry.at,
    entry.actor,
    entry.tool,
    toJson(entry.noteIds),
    entry.secretName ?? null,
    entry.approvalId ?? null,
    entry.background ? 1 : 0,
    entry.searched ? 1 : 0,
    entry.successSeq ?? null,
    entry.createdNote ?? null,
  );
}

export const FOLLOW_UP_MS = 10 * 60_000;
const FOLLOW_UP_CALLS = 20;

export interface FollowUp {
  readonly after: "search" | "ask";
  readonly next: boolean;
  readonly ms: number;
  readonly found: number;
  readonly missed: number;
  readonly missedIds: ReadonlyArray<string>;
  readonly searchedAt: number;
}

export function followUp(
  sql: Sql,
  actor: string,
  shown: Iterable<string>,
  now: number,
): FollowUp | undefined {
  const recent = sql.all<{
    id: number;
    at: number;
    tool: string;
    noteIds: Json<ReadonlyArray<string>>;
    searched: number;
  }>(
    "SELECT id, at, tool, noteIds, searched FROM audit WHERE actor = ? ORDER BY id DESC LIMIT ?",
    actor,
    FOLLOW_UP_CALLS,
  );
  const search = recent.find((row) => row.searched === 1);
  if (!search || search.at < now - FOLLOW_UP_MS || (search.tool !== "search" && search.tool !== "ask"))
    return undefined;
  const last = recent[0];
  const searched = new Set<string>(fromJson(search.noteIds));
  const notes = [...shown].filter((id) => !id.startsWith("file:") && !id.startsWith("secret:"));
  const missedIds = notes.filter((id) => !searched.has(id));
  return {
    after: search.tool,
    next: last?.id === search.id,
    ms: now - search.at,
    found: notes.length - missedIds.length,
    missed: missedIds.length,
    missedIds,
    searchedAt: search.at,
  };
}

export interface AuditCall {
  readonly at: number;
  readonly tool: string;
  readonly notes: ReadonlyArray<{ readonly id: string; readonly path: string | null }>;
  readonly approvalId: string | null;
  readonly secretName: string | null;
  readonly background: boolean;
}

const AUDIT_PAGE = 50;

export function auditOf(sql: Sql, connectionId: string, limit = AUDIT_PAGE): Array<AuditCall> {
  const rows = sql.all<{
    at: number;
    tool: string;
    noteIds: Json<ReadonlyArray<string>>;
    approvalId: string | null;
    secretName: string | null;
    background: number;
  }>(
    "SELECT at, tool, noteIds, approvalId, secretName, background FROM audit WHERE actor IN (?, ?) ORDER BY id DESC LIMIT ?",
    `connection:${connectionId}`,
    `permission:${connectionId}`,
    limit,
  );
  return rows.map((row) => {
    const ids = fromJson(row.noteIds);
    return {
      at: row.at,
      tool: row.tool,
      notes: ids.map((id) => ({
        id,
        path:
          id.startsWith("file:") || id.startsWith("secret:")
            ? id
            : (sql.all<{ path: string }>("SELECT path FROM notes WHERE id = ? AND deletedAt IS NULL", id)[0]
                ?.path ?? null),
      })),
      approvalId: row.approvalId,
      secretName: row.secretName,
      background: row.background === 1,
    };
  });
}

export function activity(
  sql: Sql,
): Array<{ readonly connection: Connection; readonly calls: Array<AuditCall> }> {
  return listConnections(sql).map((connection) => ({ connection, calls: auditOf(sql, connection.id) }));
}

const LATELY_MS = 7 * 24 * 60 * 60_000;
const LATELY_CALLS = 1000;

/**
 * The notes agents used in the last week, and how many calls used each. Opening, quoting and changing a note is using
 * it. Coming up in a list or a search isn't, or one broad query would count the whole record.
 */
export function usedLately(sql: Sql, now: number) {
  const times = new Map<string, number>();
  const by = new Set<string>();
  for (const connection of listConnections(sql)) {
    if (connection.kind === "connector") continue;
    const calls = sql.all<{ noteIds: Json<ReadonlyArray<string>> }>(
      `SELECT noteIds FROM (
        SELECT * FROM audit WHERE actor=? ORDER BY id DESC LIMIT ?
      ) WHERE at > ? AND successSeq IS NOT NULL AND background=0 AND noteIds!='[]'
        AND tool IN ('get','ask','draft','fill_form','create','update')`,
      `connection:${connection.id}`,
      LATELY_CALLS,
      now - LATELY_MS,
    );
    for (const { noteIds } of calls)
      for (const id of fromJson(noteIds)) {
        if (id.startsWith("file:") || id.startsWith("secret:")) continue;
        times.set(id, (times.get(id) ?? 0) + 1);
        by.add(connectionName(connection));
      }
  }
  return { by: [...by], notes: [...times].map(([id, count]) => ({ id, times: count })) };
}

export function onboardingActivity(sql: Sql) {
  const [project] = sql.all<{
    id: string;
    rev: number;
    seq: number;
    author: string;
    path: string;
    type: string;
    class: "normal";
  }>(
    `SELECT n.id, n.rev, n.seq,n.path,n.type,n.class, COALESCE(
       (SELECT actor FROM proposals WHERE noteId=n.id AND status='applied' AND json_extract(patch,'$[0].baseRev')=0 LIMIT 1),
       (SELECT actor FROM audit WHERE createdNote=n.id AND background=0 LIMIT 1)) AS author
     FROM notes n
     WHERE n.type='Project' AND n.deletedAt IS NULL AND n.class='normal'
       AND author IN (SELECT 'connection:' || id FROM connections)
     ORDER BY n.seq DESC LIMIT 1`,
  );
  let connected = false;
  let observed = false;
  const connections = listConnections(sql);
  for (const connection of connections) {
    const actor = `connection:${connection.id}`;
    const reads = sql.all<{ successSeq: number; tool: string; noteIds: Json<ReadonlyArray<string>> }>(
      `SELECT successSeq, tool, noteIds FROM (
        SELECT * FROM audit WHERE actor=? ORDER BY id DESC LIMIT ?
      ) WHERE successSeq IS NOT NULL AND background=0
        AND (tool='describe' OR (tool IN ('query','get','search','ask') AND noteIds!='[]')) ORDER BY id`,
      actor,
      AUDIT_PAGE,
    );
    if (reads.length) connected = true;
    if (
      project?.author === actor &&
      visible(project, principalOf(connection)) &&
      reads
        .slice(1)
        .some(
          (read) =>
            read.tool === "get" &&
            read.successSeq >= project.seq &&
            fromJson(read.noteIds).includes(project.id),
        )
    )
      observed = true;
  }
  return {
    connected,
    // Whether anything could read the record, used or not: with nothing there, nobody needs telling what one may see.
    allowed: connections.length > 0,
    observed,
    project: project ? { id: project.id, rev: project.rev } : null,
  };
}
