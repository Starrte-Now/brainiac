import { parseNote, pathKey, ulid } from "@kipi/core";

import type { Action } from "./hold.ts";
import { attachmentPath, getNote, otherSidecars, TOMBSTONE_MS } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { PIPELINE } from "./pages.ts";
import { linksDue, nextLinkCheck } from "./links.ts";
import { nextLookup, papersDue } from "./papers.ts";
import { nextProfileCheck, profilesDue } from "./profiles.ts";
import { nextReminder, REMINDERS, remindersDue } from "./reminders.ts";
import { CHUNKS, EMBED_MODEL, fileOwner, isFileOwner, putChunks, putFileChunks } from "./search.ts";
import { fromJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";
import { getFile, needsJob } from "./vault.ts";
import type { FileRow } from "./vault.ts";

export const LEASE_MS = 5 * 60_000;
export const MAX_ATTEMPTS = 5;
export { TOMBSTONE_MS } from "./notes.ts";
export const CHANGES_MS = 90 * 24 * 60 * 60_000;

export type JobKind = "index" | "file" | "doi" | "drift" | "link" | "remind" | "project";

/**
 * Which jobs read a file or another site. They go to a queue of their own, with their own share of what one record has
 * in flight, so they never hold up search.
 */
export const SLOW: Readonly<Record<JobKind, boolean>> = {
  index: false,
  remind: false,
  project: false,
  file: true,
  doi: true,
  drift: true,
  link: true,
};
const isSlow = `(kind IN (${Object.entries(SLOW)
  .flatMap(([kind, slow]) => (slow ? [`'${kind}'`] : []))
  .join(", ")}))`;

export interface Job {
  readonly id: string;
  readonly kind: JobKind;
  readonly noteId: string;
  readonly rev: number;
  readonly status: "pending" | "dispatched" | "failed";
  readonly attempts: number;
  readonly dispatchedAt: number | null;
}

export const filesChanged = (sql: Sql): void =>
  void sql.all("UPDATE meta SET value = value + 1 WHERE key = 'files'");

export function enqueue(sql: Sql, kind: JobKind, noteId: string, rev: number): void {
  sql.all("DELETE FROM jobs WHERE kind = ? AND noteId = ? AND status = 'pending'", kind, noteId);
  sql.all(
    "INSERT INTO jobs (id, kind, noteId, rev, status) VALUES (?, ?, ?, ?, 'pending')",
    ulid(),
    kind,
    noteId,
    rev,
  );
}

export function dueJobs(sql: Sql, now: number): Array<Job> {
  return sql.transaction(() => {
    sql.all(`DELETE FROM jobs WHERE NOT (${CURRENT})`);
    for (const paper of papersDue(sql, now)) enqueue(sql, "doi", paper.id, paper.rev);
    for (const profile of profilesDue(sql)) enqueue(sql, "drift", profile.id, profile.rev);
    for (const link of linksDue(sql, now)) enqueue(sql, "link", link.id, link.rev);
    if (remindersDue(sql, now)) enqueue(sql, "remind", REMINDERS, 0);
    const failed = sql.all<{ kind: JobKind }>(
      `UPDATE jobs SET status = 'failed' WHERE status = 'dispatched' AND attempts >= ? AND dispatchedAt <= ?
       RETURNING kind`,
      MAX_ATTEMPTS,
      now - LEASE_MS,
    );
    if (failed.some((job) => job.kind === "file")) filesChanged(sql);
    return [0, 1].flatMap((slow) =>
      sql.all<Job>(
        `SELECT * FROM jobs WHERE ${isSlow} = ? AND (status = 'pending' OR (status = 'dispatched' AND dispatchedAt <= ?))
         ORDER BY rowid DESC LIMIT ?`,
        slow,
        now - LEASE_MS,
        Math.max(0, IN_FLIGHT - inFlight(sql, slow, now)),
      ),
    );
  });
}

/** How many of a record's quick jobs, and how many of its slow ones, are out at once. */
export const IN_FLIGHT = 20;

const inFlight = (sql: Sql, slow: number, now: number) =>
  sql.all<{ n: number }>(
    `SELECT count(*) AS n FROM jobs WHERE ${isSlow} = ? AND status = 'dispatched' AND dispatchedAt > ?`,
    slow,
    now - LEASE_MS,
  )[0]?.n ?? 0;

export function markDispatched(sql: Sql, ids: ReadonlyArray<string>, now: number): void {
  sql.transaction(() => {
    for (const id of ids) {
      sql.all(
        "UPDATE jobs SET status = 'dispatched', dispatchedAt = ?, attempts = attempts + 1 WHERE id = ?",
        now,
        id,
      );
    }
  });
}

const CURRENT = `EXISTS (SELECT 1 FROM notes
    WHERE notes.id = jobs.noteId AND notes.rev = jobs.rev AND notes.deletedAt IS NULL)
  OR (jobs.kind = 'file' AND EXISTS (SELECT 1 FROM files
    WHERE files.sha256 = substr(jobs.noteId, 6) AND files.rev = jobs.rev))
  OR jobs.kind = 'remind'`;

export type JobInput =
  | {
      readonly job: Job & { readonly kind: "index" | "doi" | "drift" | "link" | "project" };
      readonly note: NoteRow;
    }
  | { readonly job: Job & { readonly kind: "file" }; readonly file: FileRow }
  | { readonly job: Job & { readonly kind: "remind" } };

export function jobInput(sql: Sql, jobId: string): JobInput | undefined {
  const [job] = sql.all<Job>(`SELECT * FROM jobs WHERE id = ? AND (${CURRENT})`, jobId);
  if (
    job?.kind === "index" ||
    job?.kind === "doi" ||
    job?.kind === "drift" ||
    job?.kind === "link" ||
    job?.kind === "project"
  ) {
    const note = getNote(sql, job.noteId);
    if (note) return { job: { ...job, kind: job.kind }, note };
  }
  if (job?.kind === "remind") return { job: { ...job, kind: job.kind } };
  if (job?.kind === "file" && isFileOwner(job.noteId)) {
    const file = getFile(sql, job.noteId.slice("file:".length));
    if (file) return { job: { ...job, kind: job.kind }, file };
  }
  sql.all("DELETE FROM jobs WHERE id = ?", jobId);
  return undefined;
}

export function finishJob(
  sql: Sql,
  jobId: string,
  install: (job: Job) => void | "failed",
): "installed" | "dropped" {
  return sql.transaction(() => {
    const [job] = sql.all<Job>(`SELECT * FROM jobs WHERE id = ? AND (${CURRENT})`, jobId);
    if (!job) {
      sql.all("DELETE FROM jobs WHERE id = ?", jobId);
      return "dropped";
    }
    if (install(job) === "failed") {
      sql.all("UPDATE jobs SET status = 'failed' WHERE id = ?", jobId);
      return "dropped";
    }
    sql.all("DELETE FROM jobs WHERE id = ?", jobId);
    return "installed";
  });
}

export const INDEX_VERSION = `${CHUNKS} pipeline-${PIPELINE} ${EMBED_MODEL}`;

export function reindex(sql: Sql): boolean {
  return sql.transaction(() => {
    const [row] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'index'");
    if (row?.value === INDEX_VERSION) return false;
    // The rest are made again when due. Only its own job says a project's change is still to be told.
    sql.all("DELETE FROM jobs WHERE kind != 'project'");
    for (const note of sql.all<{ id: string; rev: number }>(
      "SELECT id, rev FROM notes WHERE deletedAt IS NULL",
    ))
      enqueue(sql, "index", note.id, note.rev);
    for (const file of sql.all<
      Pick<FileRow, "sha256" | "rev" | "mime" | "class" | "pipelineVersion" | "textRead">
    >("SELECT sha256, rev, mime, class, pipelineVersion, textRead FROM files")) {
      if (!needsJob(file)) continue;
      if (file.pipelineVersion < PIPELINE) putFileChunks(sql, file.sha256, file.rev, []);
      enqueue(sql, "file", fileOwner(file.sha256), file.rev);
    }
    sql.all(
      "INSERT INTO meta (key, value) VALUES ('index', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      INDEX_VERSION,
    );
    return true;
  });
}

const HISTORY_GRACE_MS = 24 * 60 * 60_000;

function nextJob(sql: Sql, slow: number, now: number): number | null | undefined {
  const full = inFlight(sql, slow, now) >= IN_FLIGHT;
  return sql.all<{ at: number | null }>(
    `SELECT min(CASE WHEN status = 'pending' THEN ?
         WHEN ? AND dispatchedAt + ? <= ? THEN NULL ELSE dispatchedAt + ? END) AS at
       FROM jobs WHERE ${isSlow} = ? AND status IN ('pending', 'dispatched')`,
    full ? null : now,
    full ? 1 : 0,
    LEASE_MS,
    now,
    LEASE_MS,
    slow,
  )[0]?.at;
}

/** When this record next has something to do, leaving out the jobs of a queue that is `down`: the slow one's, or not. */
export function nextWake(sql: Sql, now: number, down?: ReadonlySet<boolean>): number | null {
  const [row] = sql.all<{ at: number | null }>(
    `SELECT min(at) AS at FROM (
       SELECT min(deletedAt) + ? AS at FROM notes WHERE deletedAt IS NOT NULL
       UNION ALL SELECT ifnull((SELECT max(run.at) FROM revisions run WHERE run.runId = oldest.runId), oldest.at) + ?
         FROM (SELECT runId, at FROM revisions ORDER BY at LIMIT 1) oldest
       UNION ALL SELECT min(at) + ? FROM changes
       UNION ALL SELECT min(at) + ? FROM landed)`,
    TOMBSTONE_MS,
    TOMBSTONE_MS + HISTORY_GRACE_MS,
    CHANGES_MS + HISTORY_GRACE_MS,
    CHANGES_MS + HISTORY_GRACE_MS,
  );
  // Their own queries: Durable Object SQLite allows no more terms in one compound SELECT.
  const [held] = sql.all<{ at: number | null }>(
    "SELECT min(autoApplyAt) AS at FROM proposals WHERE status = 'open' AND autoApplyAt IS NOT NULL",
  );
  const [gone] = sql.all<{ at: number | null }>("SELECT min(at) AS at FROM blobs_gone");
  const times = [
    down?.has(false) ? null : nextJob(sql, 0, now),
    down?.has(true) ? null : nextJob(sql, 1, now),
    row?.at,
    held?.at,
    gone?.at,
    nextLookup(sql, now),
    nextProfileCheck(sql, now),
    nextLinkCheck(sql, now),
    nextReminder(sql, now),
  ].filter((at) => typeof at === "number");
  return times.length > 0 ? Math.min(...times) : null;
}

export function purge(sql: Sql, now: number): void {
  sql.transaction(() => {
    const expired = "SELECT id FROM notes WHERE deletedAt <= ?";
    const before = now - TOMBSTONE_MS;
    for (const fts of ["chunks_fts_normal", "chunks_fts_sensitive"]) {
      sql.all(
        `DELETE FROM ${fts} WHERE rowid IN (SELECT id FROM chunks WHERE noteId IN (${expired}))`,
        before,
      );
    }
    sql.all(
      `DELETE FROM vectors WHERE chunkId IN (SELECT id FROM chunks WHERE noteId IN (${expired}))`,
      before,
    );
    for (const table of ["chunks", "revisions", "jobs", "checks", "questions", "proposals", "reminders"]) {
      sql.all(`DELETE FROM ${table} WHERE noteId IN (${expired})`, before);
    }
    sql.all(`DELETE FROM edges WHERE fromId IN (${expired}) OR toId IN (${expired})`, before, before);
    // The feed outlives the note, and still has to withhold it from a reader who couldn't see it.
    sql.all(`UPDATE changes SET sensitive = 1 WHERE noteId IN (${expired} AND class != 'normal')`, before);
    sql.all("DELETE FROM notes WHERE deletedAt <= ?", before);
    purgeFiles(sql, now);
    // A run's revisions go together, once its newest is past the window, so an undo is never half of it.
    sql.all(
      `DELETE FROM revisions WHERE at <= ? AND (runId IS NULL OR runId NOT IN
         (SELECT runId FROM revisions WHERE at > ? AND runId IS NOT NULL))`,
      before,
      before,
    );
    sql.all("DELETE FROM changes WHERE at <= ?", now - CHANGES_MS);
    sql.all("DELETE FROM landed WHERE at <= ?", now - CHANGES_MS);
    sql.all("DELETE FROM approvals WHERE assertion = '' AND at <= ?", before);
  });
}

export function purgeFiles(sql: Sql, now: number): void {
  const files = sql.all<Pick<FileRow, "sha256" | "r2Key" | "path">>(
    `SELECT sha256, r2Key, path FROM files WHERE deletedBy IS NOT NULL
       AND deletedBy NOT IN (SELECT id FROM notes)
       AND sha256 NOT IN (SELECT deletedFile FROM notes WHERE deletedFile IS NOT NULL)`,
  );
  const proposed = files.length === 0 ? new Set<string>() : proposedFiles(sql);
  for (const file of files) {
    if (
      file.path !== null &&
      (proposed.has(pathKey(file.path)) || otherSidecars(sql, "", file.path).length > 0)
    )
      continue;
    // Not `putFileChunks`: an old record runs this before its files have a reading to clear, and the row goes too.
    putChunks(sql, fileOwner(file.sha256), 0, []);
    sql.all("DELETE FROM jobs WHERE noteId = ?", fileOwner(file.sha256));
    sql.all("DELETE FROM file_tokens WHERE sha256 = ?", file.sha256);
    sql.all("DELETE FROM files WHERE sha256 = ?", file.sha256);
    sql.all(
      `INSERT INTO blobs_gone (r2Key, sha256, at) VALUES (?, ?, ?)
       ON CONFLICT (r2Key) DO UPDATE SET sha256 = excluded.sha256, at = excluded.at`,
      file.r2Key,
      file.sha256,
      now,
    );
  }
}

function proposedFiles(sql: Sql): Set<string> {
  const actions = sql
    .all<{ action: Json<Action> }>(
      "SELECT action FROM proposals WHERE status = 'open' AND action IS NOT NULL",
    )
    .map((row) => fromJson(row.action));
  const creates: Array<{ readonly path: string; readonly raw: string }> = [];
  for (const action of actions)
    for (const mutation of action.op === "batch" ? action.mutations : [action])
      if (mutation.op === "create") creates.push(mutation);
  return new Set(
    creates.flatMap((create) => {
      const path = attachmentPath({ path: create.path, fm: JSON.stringify(parseNote(create.raw).data) });
      return path === undefined ? [] : [pathKey(path)];
    }),
  );
}

// At most 50 a wake, inside a Worker's subrequest limit.
export function blobsDue(sql: Sql, now: number): Array<{ readonly r2Key: string; readonly sha256: string }> {
  return sql.all("SELECT r2Key, sha256 FROM blobs_gone WHERE at <= ? ORDER BY at LIMIT 50", now);
}

export function blobGone(sql: Sql, r2Key: string): void {
  sql.all("DELETE FROM blobs_gone WHERE r2Key = ?", r2Key);
}

export function retryBlob(sql: Sql, r2Key: string, at: number): void {
  sql.all("UPDATE blobs_gone SET at = ? WHERE r2Key = ?", at, r2Key);
}
