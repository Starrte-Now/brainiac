import {
  isUlid,
  normalizePath,
  NoteParseError,
  parseManifest,
  parseNote,
  patch,
  PathError,
  pathKey,
} from "@kipi/core";
import { type } from "arktype";
import { createHash, randomBytes } from "node:crypto";

import { recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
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

const BACKUP_FORMAT = 1;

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
  /** What this record called it. The id is made with the record's own key, so another record calls it something else. */
  id: Sha,
  /** SHA-256 of its bytes, which is the same everywhere. */
  digest: Sha,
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
  uploadedBy: "string | null",
  /** The laptop that opened it with nobody looking, so it still says so. */
  openedBy: "string | null",
  /** Where its bytes are in the zip. */
  in: "string",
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
type BackupFile = Backup["files"][number];
/** A backup before its files are read, so before their digests are known. */
export type BackupDraft = Omit<Backup, "files"> & {
  readonly files: ReadonlyArray<Omit<BackupFile, "digest">>;
};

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
  readonly tooLong: boolean;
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
    tooLong: textIn(sql) > BACKUP_TEXT,
    empty: isEmpty(sql),
  };
}

const textIn = (sql: Sql) =>
  sql.all<{ n: number | null }>(
    "SELECT (SELECT sum(length(raw)) FROM notes) + (SELECT sum(length(raw)) FROM revisions) AS n",
  )[0]?.n ?? 0;

const isEmpty = (sql: Sql) => count(sql, "notes") + count(sql, "files") + count(sql, OPEN) === 0;

/** Beside its note, as on a laptop. One with no note goes by its own name, after enough of its hash to be alone there. */
const placeIn = ({ path, name, id }: Pick<BackupFile, "path" | "name" | "id">) =>
  `files/${path ?? `unorganized/${id.slice(0, 12)}-${(name ?? "file").replaceAll(/[^\p{L}\p{N}. _-]/gu, "_")}`}`;

/** How much text a backup's index may hold: it is read whole when it's restored. */
export const BACKUP_TEXT = 40 * 1024 * 1024;

/** The whole record as it is now, but for the files' bytes. Read in one go, so no edit lands halfway through it. */
export function takeBackup(sql: Sql, now: number, missing: ReadonlySet<string>): BackupDraft {
  return sql.transaction(() => {
    const files = sql
      .all<Omit<BackupFile, "digest" | "findings" | "in"> & Pick<FileRow, "findings">>(
        `SELECT sha256 AS id, mime, bytes, pages, class, checks, findings, kind, confirmedAt, noteId, path, name,
           uploadedAt, textConsent, deletedBy, uploadedBy, openedBy FROM files ORDER BY sha256`,
      )
      .map((file) => ({ ...file, findings: [...fromJson(file.findings)], in: placeIn(file) }));
    return {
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
      files: files.filter(({ id }) => !missing.has(id)),
      left: {
        secrets: secretsOf(sql),
        proposals: count(sql, OPEN),
        missing: files.filter(({ id }) => missing.has(id)).map((file) => file.in),
      },
    };
  });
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
  if (new Set(backup.files.map(({ id }) => id)).size !== backup.files.length)
    return damaged("it names a file twice");
  const paths = backup.files.flatMap(({ path }) => (path === null ? [] : [path]));
  const astray = paths.find((path) => !isPlace(path));
  if (astray !== undefined) return damaged(`${astray} isn't a path a file can have`);
  if (clashIn(paths) !== undefined) return damaged("two files share a place");
  if (backup.types === null) return undefined;
  try {
    parseManifest(backup.types);
  } catch {
    return damaged("its types can't be read");
  }
  return undefined;
}

function isPlace(path: string): boolean {
  try {
    return normalizePath(path) === path;
  } catch (error) {
    if (error instanceof PathError) return false;
    throw error;
  }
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

/** What this record calls each of the backup's files, and what arrived under that name. */
export type Sent = ReadonlyMap<
  string,
  Pick<FileRow, "sha256" | "r2Key" | "bytes"> & { readonly digest: string }
>;

/** A note's text, citing each file by the id it has here. */
const citing = (raw: string, sent: Sent) =>
  raw.replaceAll(/\bfile:([0-9a-f]{64})/g, (whole, id: string) => {
    const file = sent.get(id);
    return file ? fileOwner(file.sha256) : whole;
  });

/**
 * Puts a whole backup into a record that holds nothing yet, all of it or none. `genuine` is Kipi's own seal on it: only
 * that lets a note stay checked and a file stay opened, because the file has been out of Kipi's hands since.
 */
export function installBackup(
  sql: Sql,
  backup: Backup,
  { genuine, now, sent }: { readonly genuine: boolean; readonly now: number; readonly sent: Sent },
): Restored | { readonly error: string } {
  return sql.transaction(() => {
    if (!isEmpty(sql)) return { error: "This record isn't empty, so nothing was restored." };
    const { files } = backup;
    if (files.some(({ id }) => !sent.has(id)))
      return {
        error: "Some of this backup's files didn't arrive. Restore it again, and only those are sent.",
      };
    const altered = files.find(({ id, digest, bytes }) => {
      const here = sent.get(id);
      return here?.digest !== digest || here.bytes !== bytes;
    });
    if (altered)
      return { error: `${altered.in} isn't the file this backup was made with, so nothing was restored.` };
    const notes = backup.notes.map((note) => ({
      ...note,
      raw: citing(note.raw, sent),
      deletedFile: note.deletedFile === null ? null : (sent.get(note.deletedFile)?.sha256 ?? null),
    }));
    const versions = backup.versions.map((version) => ({ ...version, raw: citing(version.raw, sent) }));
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
    for (const file of files) {
      const here = sent.get(file.id);
      if (here) installFile(sql, file, here, { genuine, now });
    }
    const history = Map.groupBy(versions, ({ noteId }) => noteId);
    let unchecked = 0;
    for (const note of notes) {
      const raw = genuine ? note.raw : withoutCheck(note.raw);
      if (raw !== note.raw && note.deletedAt === null) unchecked++;
      const past = (history.get(note.id) ?? []).filter(({ rev }) => rev < note.rev);
      // Nothing vouches for what an unsealed backup calls normal, so the person loosens those notes again themselves.
      const cls = genuine ? note.class : "sensitive";
      let before: NoteRow | undefined;
      for (const version of past) {
        const was = genuine ? version : { ...version, raw: withoutCheck(version.raw), runId: null };
        before = step(
          sql,
          { ...note, class: cls, raw: was.raw, rev: was.rev, deletedAt: null, deletedFile: null },
          was,
          before,
        );
      }
      const last = history.get(note.id)?.find(({ rev }) => rev === note.rev);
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
  { id: _id, digest: _digest, in: _in, ...file }: BackupFile,
  here: Pick<FileRow, "sha256" | "r2Key">,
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
        // Not the person's own act, so nothing read out of it is written as theirs.
        uploadedBy: "connection:restored",
        openedBy: null,
      } as const);
  const row: FileRow = {
    ...file,
    findings: toJson(genuine ? file.findings : []),
    ...known,
    sha256: here.sha256,
    r2Key: here.r2Key,
    rev: 0,
    pipelineVersion: 0,
    uploadedAt: file.uploadedAt ?? now,
    sharedAt: null,
    shares: 0,
    textRead: 0,
    pageImages: null,
    reading: null,
  };
  insertFile(sql, row);
  if (needsJob(row)) enqueue(sql, "file", fileOwner(row.sha256), row.rev);
}

const Backing = type("string.json.parse").to({ nonce: "string", until: "number", signed: "boolean" });
const Restoring = type("string.json.parse").to({
  digest: "string",
  seal: "string",
  until: "number",
  bytes: "number",
});
export type Restoring = typeof Restoring.infer;

type Key = "backup" | "restore" | `restore:${string}`;
const kept = (sql: Sql, key: Key) =>
  sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value;
const keep = (sql: Sql, key: Key, value: object | string) =>
  sql.all(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    typeof value === "string" ? value : JSON.stringify(value),
  );
const forget = (sql: Sql, key: "backup" | "restore") => sql.all("DELETE FROM meta WHERE key = ?", key);

const BACKUP_MS = 10 * 60_000;
const random = () => randomBytes(32).toString("base64url");

/** What the person's passkey signs to take one backup. A new one each time, so no old signature takes another. */
export function askBackup(sql: Sql, now: number): string {
  const nonce = `backup-${random()}`;
  keep(sql, "backup", { nonce, until: now + BACKUP_MS, signed: false });
  return nonce;
}

/** Once signed, the one download that follows. */
export function openBackup(
  sql: Sql,
  challenge: string,
  signature: Signature,
  now: number,
): string | undefined {
  return sql.transaction(() => {
    const asked = Backing(kept(sql, "backup"));
    if (asked instanceof type.errors || asked.signed || asked.nonce !== challenge || asked.until <= now)
      return undefined;
    if (!recordCheck(sql, challenge, { op: "backup" }, signature, now)) return undefined;
    const token = random();
    keep(sql, "backup", { nonce: token, until: now + BACKUP_MS, signed: true });
    return token;
  });
}

export function spendBackup(sql: Sql, token: string, now: number): boolean {
  const open = Backing(kept(sql, "backup"));
  if (open instanceof type.errors || !open.signed || open.nonce !== token) return false;
  forget(sql, "backup");
  return open.until > now;
}

/** How long an unfinished restore keeps what was sent. After that its files go with the other blobs nothing names. */
const RESTORE_MS = 24 * 60 * 60_000;

export function restoring(sql: Sql, now: number): Restoring | undefined {
  const open = Restoring(kept(sql, "restore"));
  return open instanceof type.errors || open.until <= now ? undefined : open;
}

export function startRestore(
  sql: Sql,
  { digest, seal }: { readonly digest: string; readonly seal: string },
  signed: { readonly challenge: string; readonly signature: Signature },
  now: number,
): boolean {
  return sql.transaction(() => {
    if (
      !isEmpty(sql) ||
      !recordCheck(sql, signed.challenge, { op: "restore", digest }, signed.signature, now)
    )
      return false;
    const before = restoring(sql, now);
    if (before?.digest !== digest) endRestore(sql, now);
    keep(sql, "restore", {
      digest,
      seal,
      until: now + RESTORE_MS,
      bytes: before?.digest === digest ? before.bytes : 0,
    });
    return true;
  });
}

const SENT = "restore:";

/** The files already sent, so a restore that stopped goes on from there. */
export const sentFiles = (sql: Sql, keyOf: (sha256: string) => string): Sent =>
  new Map(
    sql
      .all<{ key: string; value: string }>("SELECT key, value FROM meta WHERE key LIKE ?", `${SENT}%`)
      .map(({ key, value }) => {
        const [sha256 = "", digest = "", bytes] = value.split(" ");
        return [key.slice(SENT.length), { sha256, digest, bytes: Number(bytes), r2Key: keyOf(sha256) }];
      }),
  );

/** Notes a file as sent and named by nothing yet, so it goes by itself unless the restore ends. */
export function stage(
  sql: Sql,
  open: Restoring,
  id: string,
  file: Pick<FileRow, "sha256" | "r2Key" | "bytes"> & { readonly digest: string },
): void {
  sql.transaction(() => {
    keep(sql, "restore", { ...open, bytes: open.bytes + file.bytes });
    keep(sql, `restore:${id}`, `${file.sha256} ${file.digest} ${file.bytes}`);
    sql.all(
      `INSERT INTO blobs_gone (r2Key, sha256, at) VALUES (?, ?, ?)
       ON CONFLICT (r2Key) DO UPDATE SET at = excluded.at`,
      file.r2Key,
      file.sha256,
      open.until,
    );
  });
}

/** Ends a restore, done or not. What nothing names goes at the next wake. */
export function endRestore(sql: Sql, now: number): void {
  sql.transaction(() => {
    if (kept(sql, "restore") === undefined) return;
    forget(sql, "restore");
    sql.all("DELETE FROM meta WHERE key LIKE ?", `${SENT}%`);
    sql.all("DELETE FROM blobs_gone WHERE sha256 IN (SELECT sha256 FROM files)");
    sql.all("UPDATE blobs_gone SET at = ?", now);
  });
}
