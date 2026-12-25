import {
  isUlid,
  normalizePath,
  NoteParseError,
  parseManifest,
  parseNote,
  patch,
  PathError,
  pathKey,
  startsSensitive,
} from "@kipi/core";
import { type } from "arktype";
import { createHash } from "node:crypto";

import { diff, stateOf } from "./diff.ts";
import { enqueue } from "./jobs.ts";
import { getNote, putNote } from "./notes.ts";
import type { NoteClass, NoteRow } from "./notes.ts";
import { manifestVersion } from "./organize.ts";
import { overLimit } from "./plan.ts";
import { fileOwner } from "./search.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Sql } from "./sql.ts";
import { insertFile, needsJob } from "./vault.ts";
import type { FileRow } from "./vault.ts";

export const BACKUP_FORMAT = 1;

const Time = "number.integer >= 0";
const Sha = type(/^[0-9a-f]{64}$/);
const BackupNote = type({
  id: "string",
  path: "string",
  rev: "number.integer >= 1",
  class: "'normal' | 'sensitive'",
  raw: "string",
  deletedAt: `${Time} | null`,
  deletedFile: Sha.or("null"),
});
const BackupVersion = type({
  noteId: "string",
  rev: "number.integer >= 1",
  raw: "string",
  actor: "string",
  runId: "string | null",
  at: Time,
});
const BackupFile = type({
  sha256: Sha,
  mime: "string <= 200",
  bytes: "number.integer >= 1",
  pages: "number.integer | null",
  class: "'unclassified' | 'vault' | 'normal' | 'sensitive'",
  checks: "'clean' | 'found' | 'unreadable'",
  findings: "('mrz' | 'iban' | 'id-number' | 'account-number')[]",
  kind: "string <= 200 | null",
  confirmedAt: `${Time} | null`,
  noteId: "string | null",
  path: "string | null",
  name: "string <= 500 | null",
  uploadedAt: `${Time} | null`,
  textConsent: "0 | 1",
  deletedBy: "string | null",
});
const BackupSpec = type({
  format: "number.integer",
  at: Time,
  types: "string | null",
  notes: BackupNote.array(),
  versions: BackupVersion.array(),
  files: BackupFile.array(),
  /** What the backup doesn't hold, so nobody finds out when they need it. */
  left: { secrets: "string[]", proposals: "number.integer", missing: "string[]" },
});
export type Backup = typeof BackupSpec.infer;

const count = (sql: Sql, query: string) =>
  sql.all<{ n: number }>(`SELECT count(*) AS n FROM ${query}`)[0]?.n ?? 0;
const OPEN = "proposals WHERE status = 'open'";

export interface BackupView {
  readonly notes: number;
  readonly versions: number;
  readonly files: number;
  readonly bytes: number;
  readonly secrets: ReadonlyArray<string>;
  readonly proposals: number;
  /** Whether a backup can be restored here: only into a record that holds nothing yet. */
  readonly empty: boolean;
}

const secretsOf = (sql: Sql) =>
  sql.all<{ name: string }>("SELECT name FROM secrets ORDER BY name").map(({ name }) => name);

export function backupView(sql: Sql): BackupView {
  return {
    notes: count(sql, "notes WHERE deletedAt IS NULL"),
    versions: count(sql, "revisions"),
    files: count(sql, "files"),
    bytes: sql.all<{ n: number | null }>("SELECT sum(bytes) AS n FROM files")[0]?.n ?? 0,
    secrets: secretsOf(sql),
    proposals: count(sql, OPEN),
    empty: isEmpty(sql),
  };
}

const isEmpty = (sql: Sql) => count(sql, "notes") + count(sql, "files") + count(sql, OPEN) === 0;

/** The whole record as it is now, but for the files' bytes. Read in one go, so no edit lands halfway through it. */
export function takeBackup(sql: Sql, now: number, missing: ReadonlyArray<string>): Backup {
  return sql.transaction(() => ({
    format: BACKUP_FORMAT,
    at: now,
    types:
      sql.all<{ manifest: string }>("SELECT manifest FROM schema ORDER BY version DESC LIMIT 1")[0]
        ?.manifest ?? null,
    notes: sql.all<Backup["notes"][number]>(
      "SELECT id, path, rev, class, raw, deletedAt, deletedFile FROM notes ORDER BY path, id",
    ),
    versions: sql.all<Backup["versions"][number]>(
      "SELECT noteId, rev, raw, actor, runId, at FROM revisions ORDER BY noteId, rev",
    ),
    files: sql
      .all<Omit<Backup["files"][number], "findings"> & Pick<FileRow, "findings">>(
        `SELECT sha256, mime, bytes, pages, class, checks, findings, kind, confirmedAt, noteId, path, name, uploadedAt,
         textConsent, deletedBy FROM files ORDER BY sha256`,
      )
      .map((file) => ({ ...file, findings: [...fromJson(file.findings)] })),
    left: { secrets: secretsOf(sql), proposals: count(sql, OPEN), missing: [...missing] },
  }));
}

/** A backup from its text, or why it can't be one. The text is whatever file the person chose, so all of it is checked. */
export function readBackup(text: string): Backup | { readonly error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: "This backup is damaged: its index can't be read." };
  }
  const format = typeof json === "object" && json !== null && "format" in json ? json.format : undefined;
  if (typeof format === "number" && format > BACKUP_FORMAT)
    return { error: "This backup is from a newer Kipi. Reload the page, then try again." };
  const backup = BackupSpec(json);
  if (backup instanceof type.errors)
    return { error: "This backup is damaged: its index isn't one Kipi wrote." };
  return problemIn(backup) ?? backup;
}

const damaged = (what: string) => ({ error: `This backup is damaged: ${what}.` });

function problemIn(backup: Backup): { readonly error: string } | undefined {
  const notes = new Map<string, Backup["notes"][number]>();
  const live: Array<string> = [];
  for (const note of backup.notes) {
    if (!isUlid(note.id) || notes.has(note.id)) return damaged(`a note's id is wrong (${note.path})`);
    notes.set(note.id, note);
    try {
      if (parseNote(note.raw).data["id"] !== note.id)
        return damaged(`${note.path} isn't the note it says it is`);
      if (normalizePath(note.path) !== note.path) return damaged(`${note.path} isn't a path a note can have`);
    } catch (error) {
      if (!(error instanceof NoteParseError || error instanceof PathError)) throw error;
      return damaged(`${note.path} can't be read`);
    }
    if (note.deletedAt === null) live.push(note.path);
  }
  const clash = clashIn(live);
  if (clash !== undefined) return damaged(`two notes are at ${clash}`);
  const seen = new Set<string>();
  for (const { noteId, rev } of backup.versions) {
    const key = `${noteId} ${rev}`;
    if (seen.has(key) || rev > (notes.get(noteId)?.rev ?? 0))
      return damaged("a note's history doesn't fit it");
    seen.add(key);
  }
  if (new Set(backup.files.map(({ sha256 }) => sha256)).size !== backup.files.length)
    return damaged("it names a file twice");
  const paths = backup.files.flatMap(({ path }) => (path === null ? [] : [path]));
  if (clashIn(paths) !== undefined) return damaged("two files share a place");
  if (backup.types === null) return undefined;
  try {
    parseManifest(backup.types);
  } catch {
    return damaged("its types can't be read");
  }
  return undefined;
}

/** The first path two things share, as a laptop that ignores case or accents sees them. */
function clashIn(paths: ReadonlyArray<string>): string | undefined {
  const taken = new Set<string>();
  return paths.find((path) => {
    const key = pathKey(path);
    return taken.has(key) || !taken.add(key);
  });
}

export interface Restored {
  readonly notes: number;
  readonly versions: number;
  readonly files: number;
  /** Notes that lost their check, because nothing proves this backup is as Kipi wrote it. */
  readonly unchecked: number;
  readonly secrets: ReadonlyArray<string>;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const withoutCheck = (raw: string) => {
  try {
    return Object.hasOwn(parseNote(raw).data, "verified")
      ? patch(raw, [{ op: "unset", path: ["verified"] }])
      : raw;
  } catch (error) {
    if (error instanceof NoteParseError) return raw;
    throw error;
  }
};

/**
 * Puts a whole backup into a record that holds nothing yet, all of it or none. `genuine` is Kipi's own seal on it: only
 * that lets a note stay checked and a file stay opened, because the file has been out of Kipi's hands since.
 */
export function installBackup(
  sql: Sql,
  backup: Backup,
  {
    genuine,
    now,
    keyOf,
  }: { readonly genuine: boolean; readonly now: number; readonly keyOf: (sha256: string) => string },
): Restored | { readonly error: string } {
  return sql.transaction(() => {
    if (!isEmpty(sql)) return { error: "This record isn't empty, so nothing was restored." };
    const { notes, files, versions } = backup;
    const full = overLimit(sql, now, {
      notes: notes.filter(({ deletedAt }) => deletedAt === null).length,
      bytes: files.reduce((sum, { bytes }) => sum + bytes, 0),
    });
    if (full !== undefined) return { error: full };
    if (backup.types !== null)
      sql.all(
        "INSERT INTO schema (version, manifest, runId, actor, at) VALUES (?, ?, NULL, 'human', ?)",
        manifestVersion(sql) + 1,
        backup.types,
        now,
      );
    for (const file of files) installFile(sql, file, keyOf(file.sha256), { genuine, now });
    const history = Map.groupBy(versions, ({ noteId }) => noteId);
    let unchecked = 0;
    for (const note of notes) {
      const raw = genuine ? note.raw : withoutCheck(note.raw);
      if (raw !== note.raw && note.deletedAt === null) unchecked++;
      const past = (history.get(note.id) ?? []).filter(({ rev }) => rev < note.rev);
      let before: NoteRow | undefined;
      for (const version of past) {
        const was = genuine ? version : { ...version, raw: withoutCheck(version.raw), runId: null };
        before = step(
          sql,
          { ...note, raw: was.raw, rev: was.rev, deletedAt: null, deletedFile: null },
          was,
          before,
        );
      }
      const last = history.get(note.id)?.find(({ rev }) => rev === note.rev);
      const cls = genuine || !startsSensitive(parseNote(raw).data, note.path) ? note.class : "sensitive";
      step(
        sql,
        { ...note, raw, class: cls },
        { actor: last?.actor ?? "human", runId: genuine ? (last?.runId ?? null) : null, at: last?.at ?? now },
        before,
      );
      const [{ value } = { value: 0 }] = sql.all<{ value: number }>(
        "SELECT seq AS value FROM notes WHERE id = ?",
        note.id,
      );
      sql.all(
        "INSERT INTO changes (seq, noteId, rev, op, actor, at) VALUES (?, ?, ?, ?, 'human', ?)",
        value,
        note.id,
        note.rev,
        note.deletedAt === null ? "create" : "delete",
        now,
      );
      if (note.deletedAt === null) enqueue(sql, "index", note.id, note.rev);
    }
    return {
      notes: notes.filter(({ deletedAt }) => deletedAt === null).length,
      versions: versions.length,
      files: files.length,
      unchecked,
      secrets: backup.left.secrets,
    };
  });
}

/** One version of a note, written over the one before it, with what changed between them worked out again. */
function step(
  sql: Sql,
  note: {
    readonly id: string;
    readonly path: string;
    readonly raw: string;
    readonly rev: number;
    readonly class: NoteClass;
    readonly deletedAt: number | null;
    readonly deletedFile: string | null;
  },
  { actor, runId, at }: { readonly actor: string; readonly runId: string | null; readonly at: number },
  before: NoteRow | undefined,
): NoteRow | undefined {
  const [{ value } = { value: "0" }] = sql.all<{ value: string }>(
    `INSERT INTO meta (key, value) VALUES ('seq', '1')
     ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1 RETURNING value`,
  );
  putNote(sql, { ...note, seq: Number(value), hash: sha256(note.raw) });
  const stored = getNote(sql, note.id);
  sql.all(
    "INSERT INTO revisions (noteId, rev, raw, patch, actor, runId, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    note.id,
    note.rev,
    note.raw,
    toJson(diff(stateOf(before), stateOf(stored))),
    actor,
    runId,
    at,
  );
  return stored;
}

function installFile(
  sql: Sql,
  file: Backup["files"][number],
  r2Key: string,
  { genuine, now }: { readonly genuine: boolean; readonly now: number },
): void {
  // Nothing vouches for what an unsealed backup says of a file, so it waits for the person like a new upload does.
  const known = genuine
    ? {}
    : ({
        class: "unclassified",
        checks: "unreadable",
        kind: null,
        confirmedAt: null,
        textConsent: 0,
      } as const);
  const row: FileRow = {
    ...file,
    findings: toJson(genuine ? file.findings : []),
    ...known,
    r2Key,
    rev: 0,
    pipelineVersion: 0,
    uploadedBy: "human",
    uploadedAt: file.uploadedAt ?? now,
    sharedAt: null,
    shares: 0,
    textRead: 0,
    pageImages: null,
    reading: null,
    openedBy: null,
  };
  insertFile(sql, row);
  if (needsJob(row)) enqueue(sql, "file", fileOwner(file.sha256), row.rev);
}
