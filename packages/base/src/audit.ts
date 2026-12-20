// The audit log (docs/internals/07_security.md): one row per tool call, written in the call's own transaction, naming
// the notes it showed or changed and the approval it cited. The person reads it per connection on their account
// page; no tool reads it, so an agent can't learn what another connection did.
import { project as visible } from "./project.ts";
import { listConnections, principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import type { Sql } from "./sql.ts";

export interface AuditEntry {
  /** Which record version a successful call saw. Revision history expires after 30 days. */
  readonly successSeq?: number;
  /** A create that actually wrote a note, excluding proposals, dry runs and duplicates. */
  readonly createdNote?: string;
  readonly actor: string;
  readonly tool: string;
  readonly noteIds: ReadonlyArray<string>;
  readonly approvalId?: string;
  readonly secretName?: string;
  /** The call came from a background run (the daemon's headless filer), not a session the person is in. */
  readonly background?: boolean;
  /** The call ran a search, which later calls are judged against (`followUp`). */
  readonly searched?: boolean;
  readonly at: number;
}

/** Writes one row; the caller's transaction holds it, so a call that rolls back leaves none. */
export function recordAudit(sql: Sql, entry: AuditEntry): void {
  sql.all(
    "INSERT INTO audit (at, actor, tool, noteIds, secretName, approvalId, background, searched, successSeq, createdNote) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    entry.at,
    entry.actor,
    entry.tool,
    JSON.stringify(entry.noteIds),
    entry.secretName ?? null,
    entry.approvalId ?? null,
    entry.background ? 1 : 0,
    entry.searched ? 1 : 0,
    entry.successSeq ?? null,
    entry.createdNote ?? null,
  );
}

/** How long after a search a call still counts as following it up (`followUp`). */
export const FOLLOW_UP_MS = 10 * 60_000;
/** How many of a connection's latest calls are read for its last search: bounded, so a long history costs nothing. */
const FOLLOW_UP_CALLS = 20;

/** What a call did with the search its connection ran last: the notes it showed that the search had shown, and not. */
export interface FollowUp {
  /** The search or ask it follows. */
  readonly after: "search" | "ask";
  /** Whether that search was the connection's call just before this one. */
  readonly next: boolean;
  /** How long after the search. */
  readonly ms: number;
  /** Notes this call showed that the search showed too. */
  readonly found: number;
  /** Notes this call showed that the search didn't: the agent reached them another way, so search missed them. */
  readonly missed: number;
  /** Those notes' ids: telemetry keeps only the count, "Help improve search" their type (`sharing.ts`). */
  readonly missedIds: ReadonlyArray<string>;
  /** When the search it follows ran, which names that search's sample. */
  readonly searchedAt: number;
}

/**
 * The connection's most recent search (a call that ran one) within `FOLLOW_UP_MS` and its last `FOLLOW_UP_CALLS`
 * calls, judged against the notes this call showed, from the audit rows already written. Read before this call's own
 * row is written. File pages and secret reads are left out: only notes are compared.
 */
export function followUp(
  sql: Sql,
  actor: string,
  shown: Iterable<string>,
  now: number,
): FollowUp | undefined {
  // The (actor, id) index reads the latest calls; the search among them is found here.
  const recent = sql.all<{ id: number; at: number; tool: string; noteIds: string; searched: number }>(
    "SELECT id, at, tool, noteIds, searched FROM audit WHERE actor = ? ORDER BY id DESC LIMIT ?",
    actor,
    FOLLOW_UP_CALLS,
  );
  const search = recent.find((row) => row.searched === 1);
  if (!search || search.at < now - FOLLOW_UP_MS || (search.tool !== "search" && search.tool !== "ask"))
    return undefined;
  const last = recent[0];
  const searched = new Set<string>(JSON.parse(search.noteIds));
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

/** One call as the person sees it: each note by its path now, or null once it's gone, and each file page it read. */
export interface AuditCall {
  readonly at: number;
  readonly tool: string;
  readonly notes: ReadonlyArray<{ readonly id: string; readonly path: string | null }>;
  readonly approvalId: string | null;
  readonly secretName: string | null;
  /** A background run made it: it shares the device's connection with the person's own sessions. */
  readonly background: boolean;
}

/** How many calls the account page shows per connection. */
const AUDIT_PAGE = 50;

/** The connection's calls and the person's decisions about direct reads, newest first. */
export function auditOf(sql: Sql, connectionId: string, limit = AUDIT_PAGE): Array<AuditCall> {
  const rows = sql.all<{
    at: number;
    tool: string;
    noteIds: string;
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
    const ids: Array<string> = JSON.parse(row.noteIds);
    return {
      at: row.at,
      tool: row.tool,
      notes: ids.map((id) => ({
        id,
        // A file's page (`file:<sha256>#p2`, from search and ask) and a secret read (`secret:<name>`, from get) have
        // no note path: each is named as it is.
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

/** Every connection the record has, newest first, each with its most recent calls. */
export function activity(
  sql: Sql,
): Array<{ readonly connection: Connection; readonly calls: Array<AuditCall> }> {
  return listConnections(sql).map((connection) => ({ connection, calls: auditOf(sql, connection.id) }));
}

/** Owner only. A later get can prove delivery of this revision, never which chat or what the answer said. */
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
  for (const connection of listConnections(sql)) {
    const actor = `connection:${connection.id}`;
    const reads = sql.all<{ successSeq: number; tool: string; noteIds: string }>(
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
            JSON.parse(read.noteIds).includes(project.id),
        )
    )
      observed = true;
  }
  return { connected, observed, project: project ? { id: project.id, rev: project.rev } : null };
}
