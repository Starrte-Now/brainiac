import { parseNote, pathKey, ulid } from "@kipi/core";

import { nextExportWake } from "./export.ts";
import type { Action } from "./hold.ts";
import { attachmentPath, getNote, otherSidecars, TOMBSTONE_MS } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { PIPELINE } from "./pages.ts";
import { linksDue, nextLinkCheck } from "./links.ts";
import { nextLookup, papersDue } from "./papers.ts";
import { nextProfileCheck, profilesDue } from "./profiles.ts";
import { nextReminder, REMINDERS, remindersDue } from "./reminders.ts";
import { CHUNKS, EMBED_MODEL, fileOwner, putChunks } from "./search.ts";
import type { Sql } from "./sql.ts";
import { getFile, needsJob } from "./vault.ts";
import type { FileRow } from "./vault.ts";

/** A dispatched job not acknowledged within this long is dispatched again. */
export const LEASE_MS = 5 * 60_000;
/**
 * After this many dispatches a job is marked failed. A file's page says its reading failed and lets the person read
 * it again (`retryFile`).
 * shortcut: nothing shows or retries a failed note job yet, so its note stays out of search at that revision until
 * the next edit; `kipi doctor` (#8) and the site's record health should list them.
 */
export const MAX_ATTEMPTS = 5;
export { TOMBSTONE_MS } from "./notes.ts";
/** The change feed keeps this much history; an older cursor gets a snapshot. */
export const CHANGES_MS = 90 * 24 * 60 * 60_000;

/**
 * Follow-up work for one revision of a note or a file. `index` rebuilds a note's search chunks and vectors;
 * `file` extracts an upload's text, runs the vault's checks over it and, once the file is cleared, indexes its
 * pages; `doi` looks a paper's DOI up and fills its `synced:` block (papers.ts); `drift` reads one of the
 * person's profiles through treg and fills its `synced:` block (profiles.ts); `link` checks a saved page and
 * fills its `synced:` block (links.ts); `remind` takes every expiry reminder waiting out in one email
 * (reminders.ts), owned by `REMINDERS` rather than a note.
 */
export type JobKind = "index" | "file" | "doi" | "drift" | "link" | "remind";

export interface Job {
  readonly id: string;
  readonly kind: JobKind;
  /** The note's id, for a `file` job its `fileOwner` (`file:<sha256>`), for a `remind` job `REMINDERS`. */
  readonly noteId: string;
  /** The note's revision, or the file's `rev`, which every confirmation bumps. */
  readonly rev: number;
  readonly status: "pending" | "dispatched" | "failed";
  readonly attempts: number;
  readonly dispatchedAt: number | null;
}

/**
 * Tells the person's open tabs that their files changed (`filesRev`) for a change the `files` table's triggers don't
 * see: a file's reading given up, or started again.
 */
export const filesChanged = (sql: Sql): void =>
  void sql.all("UPDATE meta SET value = value + 1 WHERE key = 'files'");

/**
 * Adds a job in the caller's transaction (the transactional outbox). A pending job of the same kind for an
 * older revision of the note is replaced; one already dispatched runs on, and its result is dropped.
 */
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

/**
 * The jobs to dispatch now: pending ones, and dispatched ones whose lease ran out. Drops jobs whose note has
 * moved to another revision or been deleted, and fails jobs that used up their attempts. Leaves due jobs as
 * they are, so a crash before `markDispatched` dispatches them again.
 */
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
    const room = IN_FLIGHT - inFlight(sql, now);
    if (room <= 0) return [];
    return sql.all<Job>(
      // Newest first, by when it was enqueued: an upload or edit goes out ahead of a re-index backlog (`reindex`),
      // which waits in the record rather than in the queue, since no more than `IN_FLIGHT` are out at once.
      `SELECT * FROM jobs WHERE status = 'pending' OR (status = 'dispatched' AND dispatchedAt <= ?)
       ORDER BY rowid DESC LIMIT ?`,
      now - LEASE_MS,
      room,
    );
  });
}

/**
 * The most jobs a record has on the queue at once. Each install makes room (the DO re-arms its alarm), so a
 * fresh upload waits for one job to finish, not for every job queued before it.
 */
export const IN_FLIGHT = 20;

const inFlight = (sql: Sql, now: number) =>
  sql.all<{ n: number }>(
    "SELECT count(*) AS n FROM jobs WHERE status = 'dispatched' AND dispatchedAt > ?",
    now - LEASE_MS,
  )[0]?.n ?? 0;

/** Records that jobs were handed to the queue; each one is due again when its lease runs out. */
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

// A job is current while its note (live) or file is still at the job's revision; anything else is stale, since a
// newer revision has its own job. A file job's owner is `file:<sha256>`. A remind job reads what waits when it
// runs, so it is never stale.
const CURRENT = `EXISTS (SELECT 1 FROM notes
    WHERE notes.id = jobs.noteId AND notes.rev = jobs.rev AND notes.deletedAt IS NULL)
  OR (jobs.kind = 'file' AND EXISTS (SELECT 1 FROM files
    WHERE files.sha256 = substr(jobs.noteId, 6) AND files.rev = jobs.rev))
  OR jobs.kind = 'remind'`;

/** What a job works on, as of its revision. */
export type JobInput =
  | { readonly job: Job & { readonly kind: "index" | "doi" | "drift" | "link" }; readonly note: NoteRow }
  | { readonly job: Job & { readonly kind: "file" }; readonly file: FileRow }
  | { readonly job: Job & { readonly kind: "remind" } };

/** The note or file a job works on, at the job's revision; a stale job is dropped and `undefined` returned. */
export function jobInput(sql: Sql, jobId: string): JobInput | undefined {
  const [job] = sql.all<Job>(`SELECT * FROM jobs WHERE id = ? AND (${CURRENT})`, jobId);
  if (job?.kind === "index" || job?.kind === "doi" || job?.kind === "drift" || job?.kind === "link") {
    const note = getNote(sql, job.noteId);
    if (note) return { job: { ...job, kind: job.kind }, note };
  }
  if (job?.kind === "remind") return { job: { ...job, kind: job.kind } };
  if (job?.kind === "file") {
    const file = getFile(sql, job.noteId.slice("file:".length));
    if (file) return { job: { ...job, kind: job.kind }, file };
  }
  sql.all("DELETE FROM jobs WHERE id = ?", jobId);
  return undefined;
}

/**
 * Completes a job with `install`, but only while its note or file is still at the job's revision; otherwise the
 * result is dropped. Either way the job is done, unless `install` says the result failed: then it stays, failed.
 */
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

/**
 * What every chunk and vector is built with: the chunking, the file extraction and the embedding model. A record
 * whose index was built otherwise re-indexes every note and cleared file in the background, while the chunks it
 * has carry search. Bump `CHUNKS` when chunking changes.
 * shortcut: one version for all three, so a new `PIPELINE` re-embeds notes too; split it when that costs.
 */
export const INDEX_VERSION = `${CHUNKS} pipeline-${PIPELINE} ${EMBED_MODEL}`;

/**
 * Enqueues a re-index of the whole record if its index was built with another `INDEX_VERSION`, in one
 * transaction with the version it records; true if it did. Files an older extraction left unread are extracted
 * again with it. One read when the index is current, so the DO runs it
 * on every wake. A record from before vectors re-indexes once this way, which is how it gets them.
 */
export function reindex(sql: Sql): boolean {
  return sql.transaction(() => {
    const [row] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'index'");
    if (row?.value === INDEX_VERSION) return false;
    // Every job goes, dispatched ones too: one built the old way must not install over the new one's result.
    sql.all("DELETE FROM jobs");
    for (const note of sql.all<{ id: string; rev: number }>(
      "SELECT id, rev FROM notes WHERE deletedAt IS NULL",
    ))
      enqueue(sql, "index", note.id, note.rev);
    for (const file of sql.all<
      Pick<FileRow, "sha256" | "rev" | "mime" | "class" | "pipelineVersion" | "textRead">
    >("SELECT sha256, rev, mime, class, pipelineVersion, textRead FROM files")) {
      if (!needsJob(file)) continue;
      // A file an older extraction read leaves search until this one judges it again: what that one let through
      // (invisible text, say) mustn't be found in between.
      if (file.pipelineVersion < PIPELINE) putChunks(sql, fileOwner(file.sha256), file.rev, []);
      enqueue(sql, "file", fileOwner(file.sha256), file.rev);
    }
    sql.all(
      "INSERT INTO meta (key, value) VALUES ('index', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      INDEX_VERSION,
    );
    return true;
  });
}

/** History older than its window waits up to this long, so an active record wakes for it at most daily. */
const HISTORY_GRACE_MS = 24 * 60 * 60_000;

/**
 * When the record next has background work: a job to dispatch or retry, a tombstone to purge, history
 * (revisions, the change feed) past its window, a held change whose hold runs out, an expiry reminder, or a purged
 * file's blob to delete.
 */
export function nextWake(sql: Sql, now: number): number | null {
  const full = inFlight(sql, now) >= IN_FLIGHT;
  const [row] = sql.all<{ at: number | null }>(
    `SELECT min(at) AS at FROM (
       SELECT CASE WHEN status = 'pending' THEN ?
           WHEN ? AND dispatchedAt + ? <= ? THEN NULL ELSE dispatchedAt + ? END AS at
         FROM jobs WHERE status IN ('pending', 'dispatched')
       UNION ALL SELECT min(deletedAt) + ? FROM notes WHERE deletedAt IS NOT NULL
       UNION ALL SELECT min(at) + ? FROM revisions
       UNION ALL SELECT min(at) + ? FROM changes
       UNION ALL SELECT min(at) + ? FROM landed)`,
    // While the queue is full, nothing waiting can go: not a pending job, nor one whose lease already ran out. An
    // install, or a lease still running out, makes room.
    full ? null : now,
    full ? 1 : 0,
    LEASE_MS,
    now,
    LEASE_MS,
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
    row?.at,
    held?.at,
    gone?.at,
    nextLookup(sql, now),
    nextProfileCheck(sql, now),
    nextLinkCheck(sql, now),
    nextReminder(sql, now),
    nextExportWake(sql, now),
  ].filter((at) => typeof at === "number");
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * Removes tombstones past 30 days with everything derived from them, and history past its window. A file goes with
 * the last tombstone that could restore it: its row, its text and vectors, its jobs and file tokens; its blob is left
 * in `blobs_gone` for the alarm to delete once this commits. A passport's number stays: it is the IdDocument note's,
 * listed with the person's secrets, where they forget it.
 */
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
    sql.all("DELETE FROM notes WHERE deletedAt <= ?", before);
    purgeFiles(sql, now);
    sql.all("DELETE FROM revisions WHERE at <= ?", now - TOMBSTONE_MS);
    sql.all("DELETE FROM changes WHERE at <= ?", now - CHANGES_MS);
    sql.all("DELETE FROM landed WHERE at <= ?", now - CHANGES_MS);
    // A plan nobody signed holds no signature to replay, so one left waiting this long goes.
    sql.all("DELETE FROM approvals WHERE assertion = '' AND at <= ?", before);
  });
}

/**
 * Files hidden by a sidecar's delete (`deletedBy`) once nothing can bring them back: the tombstone that hid them is
 * gone, no other tombstone restores them (`deletedFile`), no live note names them and no open proposal would. An
 * applied re-upload clears `deletedBy`, so it is never among them. Records purged before this have such files too: the
 * migration that brought `blobs_gone` purges them.
 */
export function purgeFiles(sql: Sql, now: number): void {
  const files = sql.all<Pick<FileRow, "sha256" | "r2Key" | "path">>(
    `SELECT sha256, r2Key, path FROM files WHERE deletedBy IS NOT NULL
       AND deletedBy NOT IN (SELECT id FROM notes)
       AND sha256 NOT IN (SELECT deletedFile FROM notes WHERE deletedFile IS NOT NULL)`,
  );
  const proposed = files.length === 0 ? new Set<string>() : proposedFiles(sql);
  for (const file of files) {
    // A live note naming it keeps it ("" leaves no note out), and so does a re-upload's sidecar waiting for the
    // person: accepted, it brings the file back; turned down, the next purge takes it.
    if (
      file.path !== null &&
      (proposed.has(pathKey(file.path)) || otherSidecars(sql, "", file.path).length > 0)
    )
      continue;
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

/** The files (by `pathKey`) the notes open proposals would create name. */
function proposedFiles(sql: Sql): Set<string> {
  const actions = sql
    .all<{ action: string }>("SELECT action FROM proposals WHERE status = 'open' AND action IS NOT NULL")
    .map((row): Action => JSON.parse(row.action));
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

/**
 * Purged files' blobs whose delete is due: `sha256` says whether a re-upload has the same blob again. At most 50 a
 * wake, inside a Worker's subrequest limit; `nextWake` brings the alarm straight back for the rest.
 */
export function blobsDue(sql: Sql, now: number): Array<{ readonly r2Key: string; readonly sha256: string }> {
  return sql.all("SELECT r2Key, sha256 FROM blobs_gone WHERE at <= ? ORDER BY at LIMIT 50", now);
}

/** A purged file's blob is deleted, or a re-upload of the same bytes owns it now: nothing is left to do. */
export function blobGone(sql: Sql, r2Key: string): void {
  sql.all("DELETE FROM blobs_gone WHERE r2Key = ?", r2Key);
}

/** A blob delete that failed is tried again at `at`. */
export function retryBlob(sql: Sql, r2Key: string, at: number): void {
  sql.all("UPDATE blobs_gone SET at = ? WHERE r2Key = ?", at, r2Key);
}
