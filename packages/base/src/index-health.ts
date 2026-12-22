import type { Context, Forbidden } from "./mutate.ts";
import { getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { enqueue } from "./jobs.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";

export interface FailedIndex {
  readonly id: string;
  readonly path: string;
  readonly title: string | null;
  /** What search finds of the note: its current words, though maybe not all of its meaning, or nothing. An edit to an
   * indexed note replaces its words at once, and only new meaning waits for the job. */
  readonly found: "words only" | "nothing";
}

export interface IndexHealth {
  readonly failed: ReadonlyArray<FailedIndex>;
  readonly pending: ReadonlyArray<string>;
}

type IndexState = "failed" | "pending";

/** Whether search holds this revision of a note: `undefined` once it does. */
export function indexStateOf(sql: Sql, note: Pick<NoteRow, "id" | "rev">): IndexState | undefined {
  const [job] = sql.all<{ status: string }>(
    "SELECT status FROM jobs WHERE kind = 'index' AND noteId = ? AND rev = ?",
    note.id,
    note.rev,
  );
  return job && (job.status === "failed" ? "failed" : "pending");
}

/** The notes `reader` may see whose current text search doesn't hold yet. One it can't see isn't counted either. */
export function indexHealth(sql: Sql, reader: Principal): IndexHealth {
  const waiting = sql
    .all<Pick<NoteRow, "id" | "path" | "title" | "type" | "class"> & { status: string; indexed: number }>(
      `SELECT n.id, n.path, n.title, n.type, n.class, jobs.status,
         EXISTS (SELECT 1 FROM chunks WHERE chunks.noteId = n.id AND chunks.rev = n.rev) AS indexed
       FROM jobs JOIN notes n ON n.id = jobs.noteId AND n.rev = jobs.rev
       WHERE jobs.kind = 'index' AND n.deletedAt IS NULL ORDER BY n.path`,
    )
    .filter((note) => project(note, reader));
  const failed = waiting.filter((note) => note.status === "failed");
  return {
    failed: failed.map(({ id, path, title, indexed }) => ({
      id,
      path,
      title,
      found: indexed ? "words only" : "nothing",
    })),
    pending: waiting.filter((note) => note.status !== "failed").map((note) => note.id),
  };
}

/** Gives a note whose indexing failed a fresh job. Asking again while that one runs changes nothing. */
export function retryIndex(
  sql: Sql,
  noteId: string,
  ctx: Context,
): { readonly retried: boolean } | Forbidden | { readonly error: string } {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you can ask for that." };
  return sql.transaction(() => {
    const note = getNote(sql, noteId);
    if (!note || note.deletedAt !== null) return { error: "No such note." };
    if (indexStateOf(sql, note) !== "failed") return { retried: false };
    sql.all("DELETE FROM jobs WHERE kind = 'index' AND noteId = ?", noteId);
    enqueue(sql, "index", noteId, note.rev);
    return { retried: true };
  });
}
