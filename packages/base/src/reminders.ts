import { expiresIn, nextStageAt, remindable, stageOf, str } from "@kipi/core";
import type { Stage } from "@kipi/core";

import { isCompany } from "./connections.ts";
import { emailOn } from "./emails.ts";
import { DAY_MS } from "./hold.ts";
import { finishJob } from "./jobs.ts";
import { fieldsOf, listNotes } from "./notes.ts";
import type { Sql } from "./sql.ts";

export const REMINDERS = "reminders";

interface Expiring {
  readonly id: string;
  readonly expires: string;
  readonly remindedFor: string | null;
  readonly stage: Stage | null;
}

const expiring = (sql: Sql) =>
  sql.all<Expiring>(
    `SELECT notes.id, notes.expires, reminders.expires AS remindedFor, reminders.stage
     FROM notes LEFT JOIN reminders ON reminders.noteId = notes.id
     WHERE notes.deletedAt IS NULL AND notes.expires IS NOT NULL`,
  );

function reached(row: Expiring, now: number): Stage | undefined {
  const stage = stageOf(row.expires, now);
  if (stage === undefined) return undefined;
  return row.remindedFor !== row.expires || row.stage === null || stage < row.stage ? stage : undefined;
}

function sendAt(sql: Sql, now: number): number | undefined {
  if (sql.all("SELECT 1 FROM reminders WHERE sent = 0 LIMIT 1").length === 0) return undefined;
  const [job] = sql.all<{ status: string; dispatchedAt: number | null }>(
    "SELECT status, dispatchedAt FROM jobs WHERE kind = 'remind'",
  );
  if (!job) return now;
  return job.status === "failed" ? Math.max(now, (job.dispatchedAt ?? 0) + DAY_MS) : undefined;
}

export function remindersDue(sql: Sql, now: number): boolean {
  const sent = emailOn(sql, "reminders") ? 0 : 1;
  for (const row of expiring(sql)) {
    const stage = reached(row, now);
    if (stage !== undefined)
      sql.all(
        `INSERT INTO reminders (noteId, expires, stage, sent) VALUES (?, ?, ?, ?)
         ON CONFLICT (noteId) DO UPDATE SET expires = excluded.expires, stage = excluded.stage, sent = excluded.sent`,
        row.id,
        row.expires,
        stage,
        sent,
      );
  }
  const at = sendAt(sql, now);
  if (at === undefined || at > now) return false;
  sql.all("DELETE FROM jobs WHERE kind = 'remind'");
  return true;
}

export function nextReminder(sql: Sql, now: number): number | undefined {
  const rows = expiring(sql);
  if (rows.some((row) => reached(row, now) !== undefined)) return now;
  const times = [sendAt(sql, now), ...rows.map((row) => nextStageAt(row.expires, now))].filter(
    (at) => at !== undefined,
  );
  return times.length > 0 ? Math.min(...times) : undefined;
}

export interface Waiting {
  readonly noteId: string;
  readonly expires: string;
  readonly stage: Stage;
}

export interface Reminder {
  readonly lines: ReadonlyArray<string>;
  readonly private: number;
  readonly covered: ReadonlyArray<Waiting>;
}

export function reminderWork(sql: Sql, now: number): Reminder {
  const covered = sql.all<Waiting>("SELECT noteId, expires, stage FROM reminders WHERE sent = 0");
  if (!emailOn(sql, "reminders")) return { lines: [], private: 0, covered };
  const notes = listNotes(sql).map((note) => ({
    id: note.id,
    path: note.path,
    data: fieldsOf(note),
    class: note.class,
  }));
  const due = new Map(remindable(notes, now).map((item) => [item.note.id, item]));
  const named = covered.flatMap((row) => {
    const item = due.get(row.noteId);
    return item && item.stage === row.stage && item.note.data["expires"] === row.expires ? [item.note] : [];
  });
  return {
    lines: named
      .filter((note) => note.class === "normal")
      .map(
        (note) =>
          `${str(note.data["title"]) ?? note.path} expires ${expiresIn(str(note.data["expires"]) ?? "", now)}`,
      ),
    private: named.filter((note) => note.class === "sensitive").length,
    covered,
  };
}

function mark(sql: Sql, covered: ReadonlyArray<Waiting>, sent: 0 | 1): void {
  for (const row of covered)
    sql.all(
      "UPDATE reminders SET sent = ? WHERE noteId = ? AND expires = ? AND stage = ?",
      sent,
      row.noteId,
      row.expires,
      row.stage,
    );
}

/**
 * What the job mails on this run. A company's goes to several people, so it counts as sent from here on: a run that
 * dies between two of them, or never says it finished, leaves nothing for the next one to mail again.
 */
export function takeReminders(sql: Sql, now: number): Reminder {
  return sql.transaction(() => {
    const work = reminderWork(sql, now);
    if (isCompany(sql)) mark(sql, work.covered, 1);
    return work;
  });
}

/** Puts back what a company's run took, once it is known that none of the owners got it. */
export function returnReminders(sql: Sql, covered: ReadonlyArray<Waiting>): void {
  if (isCompany(sql)) sql.transaction(() => mark(sql, covered, 0));
}

export function installReminders(
  sql: Sql,
  jobId: string,
  covered: ReadonlyArray<Waiting>,
): "installed" | "dropped" {
  return finishJob(sql, jobId, () => mark(sql, covered, 1));
}
