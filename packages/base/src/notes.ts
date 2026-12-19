import { BUILT_IN_TYPES, findClash, parseNote, PathError, pathKey, resolveFile } from "@brainiac/core";
import type { DeletedNote, PlanItem } from "@brainiac/core";

import { manifestOf } from "./hold.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import type { Sql } from "./sql.ts";

export type NoteClass = "normal" | "sensitive";
/** Deleted notes and their undo history are kept for this long (contract §6). */
export const TOMBSTONE_MS = 30 * 24 * 60 * 60_000;

/** What the mutation path writes; `fm` and the generated columns follow from `raw`. */
export interface NoteInput {
  readonly id: string;
  readonly path: string;
  readonly raw: string;
  readonly rev: number;
  readonly hash: string;
  readonly seq: number;
  readonly class: NoteClass;
  readonly deletedAt?: number | null;
  /** A deleted sidecar's upload, by its stable id rather than a path another sidecar could move. */
  readonly deletedFile?: string | null;
}

/** A stored note, with the hot front-matter fields as columns (`null` when the note doesn't set them). */
export interface NoteRow extends Required<NoteInput> {
  /** The front-matter as JSON. */
  readonly fm: string;
  readonly type: string | null;
  readonly title: string | null;
  readonly kind: string | null;
  readonly status: string | null;
  readonly date: string | null;
  readonly deadline: string | null;
  readonly expires: string | null;
}

const COLUMNS =
  "id, path, raw, fm, rev, hash, seq, class, deletedAt, deletedFile, type, title, kind, status, date, deadline, expires";

/** Inserts or replaces a note by id. Throws `NoteParseError` on front-matter that isn't valid YAML. */
export function putNote(sql: Sql, note: NoteInput): void {
  const fm = JSON.stringify(parseNote(note.raw).data);
  sql.all(
    `INSERT INTO notes (id, path, raw, fm, rev, hash, seq, class, deletedAt, deletedFile) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET path = excluded.path, raw = excluded.raw, fm = excluded.fm,
       rev = excluded.rev, hash = excluded.hash, seq = excluded.seq, class = excluded.class,
       deletedAt = excluded.deletedAt, deletedFile = excluded.deletedFile`,
    note.id,
    note.path,
    note.raw,
    fm,
    note.rev,
    note.hash,
    note.seq,
    note.class,
    note.deletedAt ?? null,
    note.deletedFile ?? null,
  );
}

/** A note by id, tombstones included. */
export function getNote(sql: Sql, id: string): NoteRow | undefined {
  return sql.all<NoteRow>(`SELECT ${COLUMNS} FROM notes WHERE id = ?`, id)[0];
}

/** The live note at a path. */
export function getNoteByPath(sql: Sql, path: string): NoteRow | undefined {
  return sql.all<NoteRow>(`SELECT ${COLUMNS} FROM notes WHERE path = ? AND deletedAt IS NULL`, path)[0];
}

/** The path a sidecar names in the record, if its `file:` resolves inside the record. */
export function attachmentPath(note: Pick<NoteRow, "path" | "fm">): string | undefined {
  const file: unknown = JSON.parse(note.fm)["file"];
  if (typeof file !== "string") return undefined;
  try {
    return resolveFile(note.path, file);
  } catch (error) {
    if (!(error instanceof PathError)) throw error;
    return undefined;
  }
}

/** Live notes, optionally of one type, newest `date` first, then by path. */
export function listNotes(sql: Sql, filter: { readonly type?: string } = {}): Array<NoteRow> {
  return filter.type === undefined
    ? sql.all<NoteRow>(
        `SELECT ${COLUMNS} FROM notes WHERE deletedAt IS NULL ORDER BY date DESC NULLS LAST, path`,
      )
    : sql.all<NoteRow>(
        `SELECT ${COLUMNS} FROM notes WHERE deletedAt IS NULL AND type = ? ORDER BY date DESC NULLS LAST, path`,
        filter.type,
      );
}

/** File authority follows selected, live Document sidecars only. Other links never grant file access. */
export function selectedFiles(sql: Sql, reader: Principal): Set<string> {
  const paths = new Set<string>();
  for (const note of listNotes(sql, { type: "Document" })) {
    if (!project(note, reader)) continue;
    const path = attachmentPath(note);
    if (path) paths.add(pathKey(path));
  }
  return new Set(
    sql
      .all<{ path: string; sha256: string }>(
        "SELECT path, sha256 FROM files WHERE deletedBy IS NULL AND path IS NOT NULL",
      )
      .filter((file) => paths.has(pathKey(file.path)))
      .map((file) => file.sha256),
  );
}

/** Only the summary is needed to pick a tombstone. Its markdown stays in the record until restored. */
export function listDeleted(sql: Sql, reader: Principal, now: number): Array<DeletedNote> {
  return sql
    .all<Omit<DeletedNote, "expiresAt">>(
      `SELECT id, rev, path, title, type, class, deletedAt,
          (SELECT coalesce(name, files.path) FROM files WHERE sha256 = notes.deletedFile) AS file
       FROM notes WHERE deletedAt > ? ORDER BY deletedAt DESC, path`,
      now - TOMBSTONE_MS,
    )
    .filter((note) => project(note, reader) !== undefined)
    .map((note) => ({
      ...note,
      ...(reader.selection && { file: null }),
      expiresAt: note.deletedAt + TOMBSTONE_MS,
    }));
}

// Split, not trimmed with `-+$`, which runs in quadratic time on a name of many dashes.
const slug = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .slice(0, 60)
    .replace(/-$/, "");

/** Paths taken by live notes and by notes open proposals would create, so two new notes never collide. */
function takenPaths(sql: Sql): Array<string> {
  const live = sql.all<{ path: string }>("SELECT path FROM notes WHERE deletedAt IS NULL").map((r) => r.path);
  const proposed = sql
    .all<{ patch: string }>("SELECT patch FROM proposals WHERE status = 'open' AND kind = 'change'")
    .flatMap((row) => (JSON.parse(row.patch) as Array<PlanItem>).map((item) => item.path));
  return [...live, ...proposed];
}

/**
 * Where a connector's new note of `type` goes: its type's folder (the manifest's, or the built-in one), named
 * after `name`, with the end of its id when that is taken.
 */
export function freePath(sql: Sql, type: string, name: string, id: string): string {
  const folder = manifestOf(sql)?.types[type]?.folder ?? BUILT_IN_TYPES[type]?.folder;
  return freeAt(sql, `${[folder, slug(name) || id.toLowerCase()].filter(Boolean).join("/")}.md`, id);
}

/** `path` (a note's, ending in `.md`), or with the end of `id` before `.md` when a note or an open proposal has it. */
export function freeAt(sql: Sql, path: string, id: string): string {
  return findClash(takenPaths(sql), path) === undefined
    ? path
    : `${path.slice(0, -".md".length)}-${id.slice(-6).toLowerCase()}.md`;
}

/** An upload may have acquired a second note, for example when the same file was uploaded again. */
export function otherSidecars(sql: Sql, noteId: string, path: string): Array<NoteRow> {
  const key = pathKey(path);
  return sql
    .all<NoteRow>(
      "SELECT * FROM notes WHERE deletedAt IS NULL AND id != ? AND fm ->> '$.file' IS NOT NULL",
      noteId,
    )
    .filter((note) => {
      const attached = attachmentPath(note);
      return attached !== undefined && pathKey(attached) === key;
    });
}
