import {
  BUILT_IN_TYPES,
  findClash,
  isFields,
  isYamlValue,
  parseNote,
  PathError,
  pathKey,
  resolveFile,
  deepEqual,
  rulesIn,
} from "@kipi/core";
import type { DeletedNote, Fields, PlanItem, Rule } from "@kipi/core";

import { manifestOf } from "./hold.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import { fromJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export type NoteClass = "normal" | "sensitive";
export const TOMBSTONE_MS = 30 * 24 * 60 * 60_000;

export interface NoteInput {
  readonly id: string;
  readonly path: string;
  readonly raw: string;
  readonly rev: number;
  readonly hash: string;
  readonly seq: number;
  readonly class: NoteClass;
  readonly deletedAt?: number | null;
  readonly deletedFile?: string | null;
}

export interface NoteRow extends Required<NoteInput> {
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

export function getNote(sql: Sql, id: string): NoteRow | undefined {
  return sql.all<NoteRow>(`SELECT ${COLUMNS} FROM notes WHERE id = ?`, id)[0];
}

export function getNoteByPath(sql: Sql, path: string): NoteRow | undefined {
  return sql.all<NoteRow>(`SELECT ${COLUMNS} FROM notes WHERE path = ? AND deletedAt IS NULL`, path)[0];
}

const asFields = (value: unknown): Fields => {
  if (!isYamlValue(value) || !isFields(value)) throw new Error("Stored note front-matter is not a mapping.");
  return value;
};

export const fieldsOf = (note: Pick<NoteRow, "fm">): Fields => asFields(JSON.parse(note.fm));

export function attachmentPath(note: Pick<NoteRow, "path" | "fm">): string | undefined {
  const file = fieldsOf(note)["file"];
  if (typeof file !== "string") return undefined;
  try {
    return resolveFile(note.path, file);
  } catch (error) {
    if (!(error instanceof PathError)) throw error;
    return undefined;
  }
}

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

/** The files a reader's own notes name. A selection reaches a file only through its Document note. */
export function namedFiles(sql: Sql, reader: Principal): Set<string> {
  const paths = new Set<string>();
  for (const note of sql.all<NoteRow>(
    `SELECT ${COLUMNS} FROM notes WHERE deletedAt IS NULL AND fm ->> '$.file' IS NOT NULL`,
  )) {
    if (!project(note, reader) || (reader.selection && note.type !== "Document")) continue;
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

export const notePaths = (sql: Sql): Array<string> =>
  sql.all<{ path: string }>("SELECT path FROM notes WHERE deletedAt IS NULL").map((row) => row.path);

/** A deleted file keeps its place until it is purged, since bringing its note back brings it back too. */
export const filePaths = (sql: Sql): Array<string> =>
  sql.all<{ path: string }>("SELECT path FROM files WHERE path IS NOT NULL").map((row) => row.path);

/** Every place a note or a file has. The two share one folder, so neither may take the other's. */
export const usedPaths = (sql: Sql): Array<string> => [...notePaths(sql), ...filePaths(sql)];

function takenPaths(sql: Sql): Array<string> {
  const proposed = sql
    .all<{ patch: Json<ReadonlyArray<PlanItem>> }>(
      "SELECT patch FROM proposals WHERE status = 'open' AND kind = 'change'",
    )
    .flatMap((row) => fromJson(row.patch).map((item) => item.path));
  return [...usedPaths(sql), ...proposed];
}

/** The notes that hold the person's rules for their agents. */
export const houseRules = (sql: Sql): Array<NoteRow> =>
  sql.all<NoteRow>(
    "SELECT * FROM notes WHERE type = 'Settings' AND deletedAt IS NULL AND fm ->> '$.kind' = 'agents' ORDER BY path",
  );

/**
 * What a reader is told of a rule they broke. The words are their own. What excuses them and why they're ruled out are
 * the person's, for a reader who can see a note that says exactly this.
 */
export function toldOf(sql: Sql, rule: Rule, reader: Principal): Rule {
  const visible = houseRules(sql).some(
    (note) => project(note, reader) && rulesIn(fieldsOf(note)).some((other) => deepEqual(other, rule)),
  );
  return visible ? rule : { say: rule.say };
}

export function freePath(sql: Sql, type: string, name: string, id: string): string {
  const folder = manifestOf(sql)?.types[type]?.folder ?? BUILT_IN_TYPES[type]?.folder;
  return freeAt(sql, `${[folder, slug(name) || id.toLowerCase()].filter(Boolean).join("/")}.md`, id);
}

export function freeAt(sql: Sql, path: string, id: string): string {
  return findClash(takenPaths(sql), path) === undefined
    ? path
    : `${path.slice(0, -".md".length)}-${id.slice(-6).toLowerCase()}.md`;
}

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
