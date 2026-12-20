// A portable, encrypted copy of the whole record (docs/user/backup.md, docs/internals/03_record-format.md
// "Exports"). The person asks for one on the site, sees what it will hold, and approves it with their passkey; the
// approval names the record, the key it is encrypted to and the change it snapshots. The record then takes the
// snapshot in one synchronous read, and its wake-up timer builds the archive from it: a stored ZIP of the notes as
// Markdown, every table worth keeping as JSON Lines, every file's original, a README and a manifest of digests,
// encrypted with age (https://age-encryption.org) to a key only the person holds. The server never keeps the key
// that opens it.
//
// What an export leaves out is named per table (`EXPORT_TABLES`): nothing that signs in or grants access (tokens,
// connections, passkeys), nothing rebuilt from the notes (the search index), and no secret's value, which the vault
// never hands back even to the person. Every table the schema makes must appear there, or the tests fail.
import { createHash } from "node:crypto";

import { ulid } from "@kipi/core";

import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import { concat, crc32, readZip, safeEntryName, SLICE, ZipWriter } from "./archive.ts";
import type { Context, Forbidden } from "./mutate.ts";
import { schemaVersion } from "./schema.ts";
import type { Sql, SqlValue } from "./sql.ts";
import { currentSeq } from "./sync.ts";

export const EXPORT_FORMAT = "kipi-export";
export const EXPORT_VERSION = 1;
/** How long a finished export can be downloaded before the record deletes it. */
export const EXPORT_TTL_MS = 24 * 60 * 60 * 1000;
/** How long one attempt at building may run before another may take over (an alarm runs at most 15 minutes). */
export const EXPORT_LEASE_MS = 16 * 60 * 1000;
/** Attempts at building one export before it fails for good. */
export const EXPORT_ATTEMPTS = 3;

/** What an export does with one table: writes it to `file` (minus `omit` columns), or leaves it out and why. */
export type TablePolicy =
  | {
      readonly file: string;
      /** What the table is, for the README. */
      readonly about: string;
      /** The columns the rows are numbered by, in the order the file lists them. */
      readonly order: string;
      /** Which rows, if not every one. */
      readonly where?: string;
      /** Columns left out: storage details and anything that could stand in for a credential. */
      readonly omit?: ReadonlyArray<string>;
    }
  | { readonly excluded: string };

/** Every table in the record and what an export does with it. A table missing here fails the tests. */
export const EXPORT_TABLES: Readonly<Record<string, TablePolicy>> = {
  notes: {
    file: "record/notes.jsonl",
    about: "every note, trashed ones included: id, path, revision, class and its Markdown",
    order: "id",
    // Generated from `fm`, which is parsed from `raw`.
    omit: ["type", "title", "kind", "status", "date", "deadline", "expires"],
  },
  revisions: {
    file: "record/revisions.jsonl",
    about: "every kept revision of every note, with who made it and when",
    order: "noteId, rev",
  },
  changes: {
    file: "record/changes.jsonl",
    about: "the change feed: each change's sequence number, note and revision",
    order: "seq",
  },
  schema: {
    file: "record/schema.jsonl",
    about: "every version of the record's types and custom fields (its manifest)",
    order: "version",
  },
  files: {
    file: "record/files.jsonl",
    about: "every uploaded file: its id, type, size, class, kind, checks and which note names it",
    order: "sha256",
    // Where the server keeps the sealed copy; the original is in files/.
    omit: ["r2Key", "encrypted"],
  },
  proposals: {
    file: "record/proposals.jsonl",
    about: "agents' proposed changes, open and decided",
    order: "id",
  },
  questions: {
    file: "record/questions.jsonl",
    about: "questions waiting for an answer",
    order: "id",
  },
  checks: {
    file: "record/checks.jsonl",
    about: "review checks found in the notes",
    order: "id",
  },
  approvals: {
    file: "record/approvals.jsonl",
    about: "what the person approved with a passkey, and when (the verification history)",
    order: "at, id",
    // The passkey's signature and id: no use to anyone reading the export, and not the export's to carry.
    omit: ["assertion", "credentialId"],
  },
  audit: {
    file: "record/audit.jsonl",
    about: "every agent tool call: which connection, which tool, which notes",
    order: "id",
  },
  jobs: {
    file: "record/jobs.jsonl",
    about: "background work waiting or done (reading files, indexing, lookups)",
    order: "id",
  },
  reminders: {
    file: "record/reminders.jsonl",
    about: "expiry reminders and which were sent",
    order: "noteId",
  },
  github_repos: {
    file: "record/github_repos.jsonl",
    about: "which GitHub repository each imported project came from",
    order: "repoId",
  },
  orcid_works: {
    file: "record/orcid_works.jsonl",
    about: "which ORCID work each imported paper came from",
    order: "key",
  },
  secrets: {
    file: "record/secrets.jsonl",
    about: "each vault secret's name, saved domain and fill policy; never its value",
    order: "name",
    omit: ["ciphertext"],
  },
  meta: {
    file: "record/settings.jsonl",
    about: "the record's settings and counters (emails, search sharing, plan)",
    // The data key, wrapped by the server's vault key, opens nothing without it and is the server's to keep.
    order: "key",
    where: "key NOT IN ('dataKey', 'vaultKeyId')",
  },
  edges: { excluded: "links between notes are read from the notes' front-matter; this table stays empty" },
  chunks: { excluded: "the search index, rebuilt from the notes and files" },
  vectors: { excluded: "the search index's embeddings, rebuilt from the notes and files" },
  chunks_fts_normal: { excluded: "the keyword index, rebuilt from the notes and files" },
  chunks_fts_sensitive: { excluded: "the keyword index, rebuilt from the notes and files" },
  connections: {
    excluded: "agents' and laptops' grants: they don't move to another account, so each reconnects",
  },
  tokens: { excluded: "sign-in tokens: never transferable" },
  passkey_keys: { excluded: "passkey material: never transferable" },
  blocked_apps: { excluded: "apps you disconnected: tied to this account's sign-in" },
  review_runs: { excluded: "review sessions: they last minutes and carry a passkey signature" },
  file_tokens: { excluded: "one-minute links to open a file" },
  fills: { excluded: "form fills waiting 15 minutes for you to press Fill" },
  inbox_leases: { excluded: "which agent is filing an inbox item right now" },
  clients: { excluded: "each device's sync position: devices sync again from the notes" },
  results: { excluded: "answers to sync messages, kept for retries" },
  landed: { excluded: "answers to changes, kept for retries" },
  last_searches: { excluded: "each agent's last search, kept to measure search" },
  blobs_gone: { excluded: "file copies waiting to be deleted from storage" },
  exports: { excluded: "this export's own bookkeeping" },
  export_rows: { excluded: "the copy of the record an export is built from, deleted once it is built" },
};

/** The record's tables, less the engine's own (FTS5's shadow tables, the Durable Object's `_cf_` tables). */
export const recordTables = (sql: Sql): Array<string> =>
  sql
    .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((row) => row.name)
    .filter((name) => !/^chunks_fts_\w+_|^_cf_|^sqlite_/.test(name));

const counted = (sql: Sql, query: string, ...values: Array<SqlValue>) =>
  sql.all<{ n: number }>(query, ...values)[0]?.n ?? 0;

/** What an export of the record would hold right now, for the person to see before approving it. */
export interface Inventory {
  readonly seq: number;
  /** Live and trashed notes, and how many live ones are sensitive. */
  readonly notes: { readonly live: number; readonly trashed: number; readonly sensitive: number };
  readonly revisions: number;
  readonly files: {
    readonly count: number;
    readonly bytes: number;
    /** Originals only the person's passkey opens on the site: they are in the export too. */
    readonly protected: number;
  };
  readonly secrets: number;
  readonly questions: number;
  readonly proposals: number;
  /** Rows per table the export writes. */
  readonly tables: Readonly<Record<string, number>>;
  /** What it leaves out, and why. */
  readonly excluded: ReadonlyArray<{ readonly table: string; readonly why: string }>;
}

const included = () =>
  Object.entries(EXPORT_TABLES).flatMap(([table, policy]) =>
    "file" in policy ? [{ table, ...policy }] : [],
  );

export function exportInventory(sql: Sql): Inventory {
  const tables = Object.fromEntries(
    included().map(({ table, where }) => [
      table,
      counted(sql, `SELECT count(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ""}`),
    ]),
  );
  return {
    seq: currentSeq(sql),
    notes: {
      live: counted(sql, "SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL"),
      trashed: counted(sql, "SELECT count(*) AS n FROM notes WHERE deletedAt IS NOT NULL"),
      sensitive: counted(
        sql,
        "SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL AND class = 'sensitive'",
      ),
    },
    revisions: tables["revisions"] ?? 0,
    files: {
      count: tables["files"] ?? 0,
      bytes: counted(sql, "SELECT coalesce(sum(bytes), 0) AS n FROM files"),
      protected: counted(sql, "SELECT count(*) AS n FROM files WHERE class IN ('unclassified', 'vault')"),
    },
    secrets: tables["secrets"] ?? 0,
    questions: counted(sql, "SELECT count(*) AS n FROM questions WHERE status = 'open'"),
    proposals: counted(sql, "SELECT count(*) AS n FROM proposals WHERE status = 'open'"),
    tables,
    excluded: Object.entries(EXPORT_TABLES).flatMap(([table, policy]) =>
      "excluded" in policy ? [{ table, why: policy.excluded }] : [],
    ),
  };
}

/** A file the snapshot names: its original comes from file storage while the archive is built. */
export interface SnapshotFile {
  readonly sha256: string;
  readonly r2Key: string;
  readonly bytes: number;
  readonly mime: string;
  readonly class: string;
  readonly path: string | null;
  readonly name: string | null;
}

/** A snapshot's notes and files, apart from its tables (whose parts are their files' paths). */
const NOTES = "@notes";
const FILES = "@files";
/** Rows read from a snapshot at a time while the archive is built, and the characters they may hold together. */
const PAGE = 256;
const PAGE_CHARS = 4 * 1024 * 1024;

/** A table's rows as JSON objects, in SQL: BLOB columns as `{"$hex": ...}`, the omitted columns left out. */
const rowJson = (sql: Sql, table: string, omit: ReadonlyArray<string> = []): string => {
  const columns = sql
    .all<{ name: string }>(`PRAGMA table_info(${table})`)
    .map((column) => column.name)
    .filter((column) => !omit.includes(column));
  return `json_object(${columns
    .map(
      (column) =>
        `'${column}', CASE WHEN typeof("${column}") = 'blob' THEN json_object('$hex', hex("${column}")) ELSE "${column}" END`,
    )
    .join(", ")})`;
};

/**
 * Copies the record as it is now into `export_rows` for export `id`: every table the export writes, one JSON line
 * per row, then the live notes and the files to fetch. Called inside the approval's transaction, so the copy is
 * one consistent instant; SQLite does the copying, so the record's size never passes through memory.
 */
function copySnapshot(sql: Sql, id: string): void {
  for (const { table, file, order, where, omit } of included())
    sql.all(
      `INSERT INTO export_rows (exportId, part, ord, line)
       SELECT ?, ?, row_number() OVER (ORDER BY ${order}), ${rowJson(sql, table, omit)}
       FROM ${table}${where ? ` WHERE ${where}` : ""}`,
      id,
      file,
    );
  sql.all(
    `INSERT INTO export_rows (exportId, part, ord, line)
     SELECT ?, ?, row_number() OVER (ORDER BY path),
       json_object('id', id, 'path', path, 'rev', rev, 'class', class, 'raw', raw)
     FROM notes WHERE deletedAt IS NULL`,
    id,
    NOTES,
  );
  // `ref` names the stored copy, so the purge leaves it in storage until the export is built (`exportHolds`).
  sql.all(
    `INSERT INTO export_rows (exportId, part, ord, line, ref)
     SELECT ?, ?, row_number() OVER (ORDER BY sha256),
       json_object('sha256', sha256, 'r2Key', r2Key, 'bytes', bytes, 'mime', mime, 'class', class, 'path', path,
         'name', name),
       r2Key
     FROM files`,
    id,
    FILES,
  );
}

/** Deletes the copies of every export no longer being built: a finished, failed or canceled one needs none. */
const dropSnapshots = (sql: Sql) =>
  sql.all("DELETE FROM export_rows WHERE exportId IN (SELECT id FROM exports WHERE status <> 'building')");

/** Whether an export being built still needs the stored file `r2Key`, so the purge must not delete it yet. */
export const exportHolds = (sql: Sql, r2Key: string): boolean =>
  sql.all(
    `SELECT 1 FROM export_rows JOIN exports ON exports.id = export_rows.exportId
     WHERE export_rows.ref = ? AND exports.status = 'building' LIMIT 1`,
    r2Key,
  ).length > 0;

/**
 * The record as one consistent read, as the archive is built from it: what it counts, and its rows read back a
 * page at a time, so only a page is ever in memory.
 */
export interface RecordSnapshot {
  readonly seq: number;
  readonly at: number;
  readonly schemaVersion: number;
  readonly tables: ReadonlyArray<{ readonly table: string; readonly file: string; readonly rows: number }>;
  readonly notes: number;
  readonly files: number;
  readonly fileBytes: number;
  /** The JSON lines of one table (its file's path), of the notes or of the files, in order. */
  lines(part: string): Iterable<string>;
}

/** Export `id`'s snapshot, as `copySnapshot` kept it; undefined once its copy is gone. */
export function storedSnapshot(sql: Sql, id: string): RecordSnapshot | undefined {
  const row = rowOf(sql, id);
  if (!row || row.status !== "building") return undefined;
  const counts = new Map(
    sql
      .all<{ part: string; n: number }>(
        "SELECT part, count(*) AS n FROM export_rows WHERE exportId = ? GROUP BY part",
        id,
      )
      .map((count) => [count.part, count.n]),
  );
  return {
    seq: row.seq,
    at: row.snapshotAt,
    schemaVersion: row.schemaVersion,
    tables: included().map(({ table, file }) => ({ table, file, rows: counts.get(file) ?? 0 })),
    notes: counts.get(NOTES) ?? 0,
    files: row.filesTotal,
    fileBytes: row.bytesTotal,
    *lines(part: string) {
      for (let after = 0; ;) {
        // Lengths first, so a page of large notes stays a few MB: always at least one row, however long.
        const sizes = sql.all<{ ord: number; n: number }>(
          "SELECT ord, length(line) AS n FROM export_rows WHERE exportId = ? AND part = ? AND ord > ? ORDER BY ord LIMIT ?",
          id,
          part,
          after,
          PAGE,
        );
        if (sizes.length === 0) return;
        let upto = sizes[0]?.ord ?? after;
        let chars = 0;
        for (const { ord, n } of sizes) {
          chars += n;
          if (chars > PAGE_CHARS && ord !== sizes[0]?.ord) break;
          upto = ord;
        }
        const page = sql.all<{ line: string }>(
          "SELECT line FROM export_rows WHERE exportId = ? AND part = ? AND ord > ? AND ord <= ? ORDER BY ord",
          id,
          part,
          after,
          upto,
        );
        for (const { line } of page) yield line;
        after = upto;
      }
    },
  };
}

/** Only an age X25519 recipient: every age and rage release reads it. */
export const AGE_RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;

/**
 * What the person is shown before approving: the change the snapshot is taken at and the counts the page lists.
 * Not the raw table counts, which agents' calls and finished jobs move every few seconds without changing any of it.
 */
const shownInventory = ({ seq, notes, revisions, files, secrets, questions, proposals }: Inventory) => ({
  seq,
  notes,
  revisions,
  files,
  secrets,
  questions,
  proposals,
});

/**
 * The challenge for exporting the record as it is now: the record, the key the archive is encrypted to, what the
 * person was shown (so a note edited, a secret saved or a file added meanwhile changes it) and how many exports were
 * ever asked for, so a signature starts one export, once, of what was shown.
 */
export const exportHash = (base: string, recipient: string, inventory: Inventory, asked: number): string =>
  createHash("sha256")
    .update(canonical({ export: { base, recipient, shown: shownInventory(inventory), asked } }))
    .digest("base64url");

const askedCount = (sql: Sql) =>
  Number(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'exports'")[0]?.value ?? 0);

export type ExportStatus = "building" | "ready" | "failed" | "canceled" | "expired" | "replaced";

/** One export as the record keeps it. */
export interface ExportRow {
  readonly id: string;
  readonly status: ExportStatus;
  readonly recipient: string;
  readonly seq: number;
  readonly snapshotAt: number;
  readonly schemaVersion: number;
  readonly leaseUntil: number | null;
  readonly attempts: number;
  readonly uploadId: string | null;
  readonly filesDone: number;
  readonly filesTotal: number;
  readonly bytesDone: number;
  readonly bytesTotal: number;
  readonly archiveBytes: number | null;
  readonly archiveSha256: string | null;
  readonly finishedAt: number | null;
  readonly expiresAt: number | null;
  readonly error: string | null;
  readonly cleanedAt: number | null;
}

/** What the site shows of an export. Never the key, nor where it is stored. */
export interface ExportView {
  readonly id: string;
  readonly status: ExportStatus;
  readonly seq: number;
  readonly snapshotAt: number;
  readonly progress: {
    readonly filesDone: number;
    readonly filesTotal: number;
    readonly bytesDone: number;
    readonly bytesTotal: number;
  };
  readonly recipient: string;
  readonly archiveBytes: number | null;
  readonly archiveSha256: string | null;
  readonly expiresAt: number | null;
  readonly error: string | null;
}

const viewOf = (row: ExportRow): ExportView => ({
  id: row.id,
  status: row.status,
  seq: row.seq,
  snapshotAt: row.snapshotAt,
  progress: {
    filesDone: row.filesDone,
    filesTotal: row.filesTotal,
    bytesDone: row.bytesDone,
    bytesTotal: row.bytesTotal,
  },
  recipient: row.recipient,
  archiveBytes: row.archiveBytes,
  archiveSha256: row.archiveSha256,
  expiresAt: row.expiresAt,
  error: row.error,
});

/** Where an export's archive lives in file storage, under its record. */
export const exportKey = (base: string, id: string) => `exports/${base}/${id}/archive.age`;

const rowOf = (sql: Sql, id: string) => sql.all<ExportRow>("SELECT * FROM exports WHERE id = ?", id)[0];

/** The latest export, and when the last finished one was taken: what the site's backup page shows. */
export function exportState(sql: Sql): {
  readonly current: ExportView | null;
  readonly lastBackup: { readonly at: number; readonly seq: number } | null;
} {
  const [latest] = sql.all<ExportRow>("SELECT * FROM exports ORDER BY rowid DESC LIMIT 1");
  const [last] = sql.all<{ snapshotAt: number; seq: number }>(
    "SELECT snapshotAt, seq FROM exports WHERE status IN ('ready', 'expired', 'replaced') ORDER BY finishedAt DESC LIMIT 1",
  );
  return {
    current: latest ? viewOf(latest) : null,
    lastBackup: last ? { at: last.snapshotAt, seq: last.seq } : null,
  };
}

export type ExportRequested =
  | { readonly status: "needsApproval"; readonly challenge: string; readonly inventory: Inventory }
  | { readonly export: ExportView }
  | { readonly error: string }
  | Forbidden;

/**
 * The person asks for an export encrypted to `recipient`. The first call answers the challenge to sign and what
 * the export would hold; with the signature over it, the record copies itself into `export_rows` in the same
 * transaction and keeps the export as building, for the wake-up timer to build. No I/O happens here. Only the
 * person's session asks: no connection exports the record.
 */
export function requestExport(
  sql: Sql,
  base: string,
  recipient: string,
  ctx: Context,
  signed?: { readonly challenge: string; readonly signature: Signature },
): ExportRequested {
  if (ctx.connection !== undefined)
    return { status: "forbidden", reason: "Only you can export your record." };
  if (!AGE_RECIPIENT.test(recipient)) return { error: "That isn't an age public key (age1…)." };
  return sql.transaction((): ExportRequested => {
    const [building] = sql.all<{ id: string }>("SELECT id FROM exports WHERE status = 'building'");
    if (building) return { error: "An export is already being built. Cancel it to start another." };
    const asked = askedCount(sql);
    const inventory = exportInventory(sql);
    const challenge = exportHash(base, recipient, inventory, asked);
    if (!signed) return { status: "needsApproval", challenge, inventory };
    if (signed.challenge !== challenge)
      return { error: "Your record changed since you approved. Approve the export again." };
    const plan = { export: { base, recipient, seq: currentSeq(sql), asked } };
    if (!recordCheck(sql, challenge, plan, signed.signature, ctx.now))
      return { error: "This passkey signature was already used." };
    sql.all(
      "INSERT INTO meta (key, value) VALUES ('exports', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      String(asked + 1),
    );
    // The one before stops being downloadable: its archive is deleted with the next cleanup.
    sql.all("UPDATE exports SET status = 'replaced' WHERE status = 'ready'");
    const id = ulid(ctx.now);
    sql.all(
      `INSERT INTO exports (id, status, recipient, seq, snapshotAt, schemaVersion, attempts, filesDone,
         filesTotal, bytesDone, bytesTotal)
       SELECT ?, 'building', ?, ?, ?, ?, 0, 0, count(*), 0, coalesce(sum(bytes), 0) FROM files`,
      id,
      recipient,
      currentSeq(sql),
      ctx.now,
      schemaVersion(sql),
    );
    copySnapshot(sql, id);
    const row = rowOf(sql, id);
    if (!row) throw new Error("export row vanished");
    return { export: viewOf(row) };
  });
}

/**
 * The export to build now, if one is waiting and no other attempt holds it: taken for `EXPORT_LEASE_MS`. One whose
 * attempts ran out fails instead, so the person starts again.
 */
export function claimExport(sql: Sql, now: number): ExportRow | undefined {
  return sql.transaction(() => {
    const [row] = sql.all<ExportRow>(
      "SELECT * FROM exports WHERE status = 'building' AND (leaseUntil IS NULL OR leaseUntil <= ?)",
      now,
    );
    if (!row) return undefined;
    if (row.attempts >= EXPORT_ATTEMPTS) {
      failExport(
        sql,
        row.id,
        `The export couldn't be finished after ${EXPORT_ATTEMPTS} tries. Start it again, or contact support if it keeps failing.`,
        now,
      );
      return undefined;
    }
    sql.all(
      "UPDATE exports SET leaseUntil = ?, attempts = attempts + 1, filesDone = 0, bytesDone = 0 WHERE id = ?",
      now + EXPORT_LEASE_MS,
      row.id,
    );
    return rowOf(sql, row.id);
  });
}

/** The multipart upload an attempt writes to, kept so a later attempt or a cleanup can abort it. */
export function exportUpload(sql: Sql, id: string, uploadId: string | null): void {
  sql.all("UPDATE exports SET uploadId = ? WHERE id = ?", uploadId, id);
}

/** Whether the export is still being built: false once the person canceled it. */
export const stillBuilding = (sql: Sql, id: string): boolean => rowOf(sql, id)?.status === "building";

export function exportProgress(sql: Sql, id: string, filesDone: number, bytesDone: number): void {
  sql.all(
    "UPDATE exports SET filesDone = ?, bytesDone = ? WHERE id = ? AND status = 'building'",
    filesDone,
    bytesDone,
    id,
  );
}

/** The archive is whole in file storage: downloadable until it expires. False if it was canceled meanwhile. */
export function finishExport(
  sql: Sql,
  id: string,
  archive: { readonly bytes: number; readonly sha256: string },
  now: number,
): boolean {
  return sql.transaction(() => {
    if (!stillBuilding(sql, id)) return false;
    sql.all(
      `UPDATE exports SET status = 'ready', archiveBytes = ?, archiveSha256 = ?, finishedAt = ?, expiresAt = ?,
         leaseUntil = NULL, uploadId = NULL, filesDone = filesTotal, bytesDone = bytesTotal
       WHERE id = ?`,
      archive.bytes,
      archive.sha256,
      now,
      now + EXPORT_TTL_MS,
      id,
    );
    dropSnapshots(sql);
    return true;
  });
}

export function failExport(sql: Sql, id: string, error: string, now: number): void {
  sql.transaction(() => {
    sql.all(
      "UPDATE exports SET status = 'failed', error = ?, finishedAt = ?, leaseUntil = NULL WHERE id = ? AND status = 'building'",
      error,
      now,
      id,
    );
    dropSnapshots(sql);
  });
}

/** The person stops the export being built, or the one ready to download: neither can be downloaded after. */
export function cancelExport(sql: Sql, ctx: Context): { readonly canceled: boolean } | Forbidden {
  if (ctx.connection !== undefined)
    return { status: "forbidden", reason: "Only you can export your record." };
  return sql.transaction(() => {
    const before = counted(sql, "SELECT count(*) AS n FROM exports WHERE status IN ('building', 'ready')");
    sql.all(
      "UPDATE exports SET status = 'canceled', finishedAt = coalesce(finishedAt, ?), leaseUntil = NULL WHERE status IN ('building', 'ready')",
      ctx.now,
    );
    dropSnapshots(sql);
    return { canceled: before > 0 };
  });
}

/** Ready exports whose download window closed become expired; their archives go with the next cleanup. */
export function expireExports(sql: Sql, now: number): void {
  sql.all("UPDATE exports SET status = 'expired' WHERE status = 'ready' AND expiresAt <= ?", now);
}

/**
 * Exports whose archive should leave file storage: every one that failed, was canceled, replaced or expired.
 * `uploadId` is an unfinished multipart upload to abort. These states are final, so nothing changes under a cleanup.
 */
export function exportsToClean(
  sql: Sql,
  now: number,
): Array<{ readonly id: string; readonly uploadId: string | null }> {
  return sql.all<{ id: string; uploadId: string | null }>(
    `SELECT id, uploadId FROM exports
     WHERE status NOT IN ('building', 'ready') AND cleanedAt IS NULL AND (leaseUntil IS NULL OR leaseUntil <= ?)`,
    now,
  );
}

/** What `exportsToClean` named is gone from file storage. */
export function cleanedExport(sql: Sql, id: string, now: number): void {
  sql.all("UPDATE exports SET cleanedAt = ?, uploadId = NULL, leaseUntil = NULL WHERE id = ?", now, id);
}

/** A cleanup that failed (file storage was down) is tried again at `at`, not in a loop. */
export function retryCleanup(sql: Sql, id: string, at: number): void {
  sql.all("UPDATE exports SET leaseUntil = ? WHERE id = ? AND status <> 'building'", at, id);
}

/** When the record next has export work: building, cleaning up, or an archive expiring. */
export function nextExportWake(sql: Sql, now: number): number | null {
  const [row] = sql.all<{ at: number | null }>(
    `SELECT min(at) AS at FROM (
       SELECT coalesce(leaseUntil, ?) AS at FROM exports WHERE status = 'building'
       UNION ALL SELECT coalesce(leaseUntil, ?) FROM exports
         WHERE cleanedAt IS NULL AND status NOT IN ('building', 'ready')
       UNION ALL SELECT expiresAt FROM exports WHERE status = 'ready')`,
    now,
    now,
  );
  return row?.at ?? null;
}

/** The archive to download, if the latest export is ready and its window is open. */
export function downloadableExport(
  sql: Sql,
  base: string,
  now: number,
):
  | { readonly key: string; readonly bytes: number; readonly sha256: string; readonly name: string }
  | undefined {
  const [row] = sql.all<ExportRow>(
    "SELECT * FROM exports WHERE status = 'ready' AND expiresAt > ? ORDER BY rowid DESC LIMIT 1",
    now,
  );
  if (!row || row.archiveBytes === null || row.archiveSha256 === null) return undefined;
  const day = new Date(row.snapshotAt).toISOString().slice(0, 10);
  return {
    key: exportKey(base, row.id),
    bytes: row.archiveBytes,
    sha256: row.archiveSha256,
    name: `kipi-export-${day}.zip.age`,
  };
}

/** One entry the manifest lists, with what it is. */
export interface ExportEntry {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly kind: "readme" | "table" | "note" | "file";
  readonly table?: string;
  readonly rows?: number;
  readonly id?: string;
  readonly rev?: number;
  readonly class?: string;
  readonly mime?: string;
  readonly name?: string | null;
}

/** `manifest.json`, the archive's last entry: what it holds and the digest of every other entry. */
export interface ExportManifest {
  readonly format: typeof EXPORT_FORMAT;
  readonly version: typeof EXPORT_VERSION;
  readonly snapshot: { readonly seq: number; readonly at: string; readonly schemaVersion: number };
  readonly counts: {
    readonly notes: number;
    readonly files: number;
    readonly fileBytes: number;
    readonly tables: Readonly<Record<string, number>>;
  };
  readonly entries: ReadonlyArray<ExportEntry>;
  readonly excluded: ReadonlyArray<{ readonly table: string; readonly why: string }>;
  readonly secrets: string;
}

const SECRETS_NOTE =
  "Secret values are never exported: the vault doesn't hand a saved value back, even to you. record/secrets.jsonl lists each secret's name, domain and policy, so you can enter the values again wherever you need them.";

const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A filename's characters that are safe on every system, for a file's entry. */
const plainName = (name: string) =>
  name
    .normalize("NFC")
    .replaceAll(/[^\p{L}\p{N}._ -]/gu, "_")
    .replace(/^\.+/, "_")
    .slice(0, 120) || "file";

/** Where a file's original sits in the archive: its id first, so two files never share a name. */
export const fileEntry = (file: Pick<SnapshotFile, "sha256" | "path" | "name">): string =>
  `files/${file.sha256.slice(0, 16)}-${plainName((file.path ?? file.name ?? "file").split("/").at(-1) ?? "file")}`;

/** Where a note's Markdown sits: its own path under notes/, or under its id if that path couldn't be unzipped. */
export const noteEntry = (note: { readonly id: string; readonly path: string }): string =>
  safeEntryName(`notes/${note.path}`) ? `notes/${note.path}` : `notes/_unsafe-path/${note.id}.md`;

/** `1 file`, `2 files`. */
const many = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

const readme = (snapshot: RecordSnapshot): string => {
  const at = new Date(snapshot.at).toISOString();
  const lines = [
    "Kipi record export",
    "==================",
    "",
    `A snapshot of your record at ${at} (change ${snapshot.seq}).`,
    `${many(snapshot.notes, "note")}, ${many(snapshot.files, "file")}, ${many(snapshot.tables.find((t) => t.table === "revisions")?.rows ?? 0, "revision")}.`,
    "",
    "What is here",
    "------------",
    "notes/     Every note as Markdown, at its own path. Open them in any text editor.",
    "files/     Every file you uploaded, as you uploaded it, named by its id and its name.",
    "record/    The rest of the record as JSON Lines, one row per line:",
    ...snapshot.tables.map(
      (t) =>
        `           ${t.file.slice("record/".length)}: ${(EXPORT_TABLES[t.table] as { about: string }).about}`,
    ),
    "manifest.json  The format, the snapshot, and the size and SHA-256 of every other file here.",
    "",
    "What is not here",
    "----------------",
    SECRETS_NOTE,
    ...Object.entries(EXPORT_TABLES).flatMap(([table, policy]) =>
      "excluded" in policy ? [`${table}: ${policy.excluded}`] : [],
    ),
    "",
    "This archive holds your sensitive notes and protected originals (passport scans and the like). Keep it as you",
    "would the documents themselves. Check it is whole with `kipi export verify <file> --identity <key file>`.",
    "See https://github.com/Starrte-Now/brainiac/blob/main/docs/user/backup.md",
    "",
  ];
  return lines.join("\n");
};

const encoder = new TextEncoder();
const encode = (text: string) => encoder.encode(text);

/**
 * A table's file as one entry, written from its rows a page at a time: read once for its size and digests, since
 * the entry's header comes first, then again for its bytes, a slice at a time. The rows are the snapshot's copy,
 * which nothing changes, so both reads agree; if they somehow didn't, the archive would be broken, so it throws.
 */
async function* tableEntry(
  zip: ZipWriter,
  path: string,
  lines: () => Iterable<string>,
): AsyncGenerator<Uint8Array, { readonly bytes: number; readonly sha256: string }> {
  const hash = createHash("sha256");
  let size = 0;
  let crc = 0;
  let since = 0;
  for (const line of lines()) {
    const bytes = encode(`${line}\n`);
    hash.update(bytes);
    crc = crc32(bytes, crc);
    size += bytes.length;
    since += bytes.length;
    if (since >= SLICE) {
      since = 0;
      await turn();
    }
  }
  yield zip.head(path, size, crc);
  let pending: Array<Uint8Array> = [];
  let held = 0;
  let written = 0;
  for (const line of lines()) {
    const bytes = encode(`${line}\n`);
    pending.push(bytes);
    held += bytes.length;
    if (held >= SLICE) {
      yield concat(pending);
      written += held;
      pending = [];
      held = 0;
    }
  }
  if (held > 0) yield concat(pending);
  if (written + held !== size) throw new Error(`${path} changed while the archive was written.`);
  return { bytes: size, sha256: hash.digest("hex") };
}

/**
 * The archive's plaintext, one piece at a time: README, tables, notes, each file's original (`original` reads it
 * from storage, opened), then the manifest and the ZIP's directory. `original` answering undefined (the file is
 * gone from storage) throws, so a missing file never yields a whole-looking archive. `onFile` hears progress. Only
 * a page of rows, one note or one file is in memory at a time.
 */
export async function* archivePieces(
  snapshot: RecordSnapshot,
  original: (file: SnapshotFile) => Promise<Uint8Array | undefined>,
  onFile: (filesDone: number, bytesDone: number) => void,
): AsyncGenerator<Uint8Array> {
  const zip = new ZipWriter();
  const entries: Array<ExportEntry> = [];
  const add = function* (
    path: string,
    bytes: Uint8Array,
    about: Omit<ExportEntry, "path" | "bytes" | "sha256">,
  ) {
    entries.push({ path, bytes: bytes.length, sha256: sha256Of(bytes), ...about });
    yield* zip.entry(path, bytes);
  };
  yield* add("README.txt", encode(readme(snapshot)), { kind: "readme" });
  for (const table of snapshot.tables) {
    const written = yield* tableEntry(zip, table.file, () => snapshot.lines(table.file));
    entries.push({ path: table.file, ...written, kind: "table", table: table.table, rows: table.rows });
  }
  for (const line of snapshot.lines(NOTES)) {
    const note = JSON.parse(line) as { id: string; path: string; rev: number; class: string; raw: string };
    yield* add(noteEntry(note), encode(note.raw), {
      kind: "note",
      id: note.id,
      rev: note.rev,
      class: note.class,
    });
  }
  let filesDone = 0;
  let bytesDone = 0;
  for (const line of snapshot.lines(FILES)) {
    const file = JSON.parse(line) as SnapshotFile;
    const bytes = await original(file);
    if (bytes === undefined)
      throw new Error(`File ${file.sha256} is missing from storage, so the export can't be complete.`);
    // Digested a slice at a time with a turn of the event loop between, so a 25 MB file never holds up the
    // person's edits for the whole of it.
    const hash = createHash("sha256");
    let crc = 0;
    for (let at = 0; at < bytes.length; at += SLICE) {
      const slice = bytes.subarray(at, at + SLICE);
      hash.update(slice);
      crc = crc32(slice, crc);
      await turn();
    }
    const path = fileEntry(file);
    entries.push({
      path,
      bytes: bytes.length,
      sha256: hash.digest("hex"),
      kind: "file",
      id: file.sha256,
      class: file.class,
      mime: file.mime,
      name: file.name,
    });
    yield* zip.entry(path, bytes, crc);
    filesDone++;
    bytesDone += file.bytes;
    onFile(filesDone, bytesDone);
  }
  const manifest: ExportManifest = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    snapshot: {
      seq: snapshot.seq,
      at: new Date(snapshot.at).toISOString(),
      schemaVersion: snapshot.schemaVersion,
    },
    counts: {
      notes: snapshot.notes,
      files: snapshot.files,
      fileBytes: snapshot.fileBytes,
      tables: Object.fromEntries(snapshot.tables.map((t) => [t.table, t.rows])),
    },
    entries,
    excluded: Object.entries(EXPORT_TABLES).flatMap(([table, policy]) =>
      "excluded" in policy ? [{ table, why: policy.excluded }] : [],
    ),
    secrets: SECRETS_NOTE,
  };
  yield* zip.entry("manifest.json", encode(`${JSON.stringify(manifest, null, 2)}\n`));
  yield zip.finish();
}

/** A turn of the event loop: other requests to the record run before the work after it. */
const turn = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

/**
 * `pieces` as a byte stream, pulled one piece at a time so only what the reader asked for is in memory, with a turn
 * of the event loop before each, so encrypting a large file lets the person's edits in every slice.
 */
export const streamOf = (pieces: AsyncIterator<Uint8Array>): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        await turn();
        const next = await pieces.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      },
      async cancel() {
        await pieces.return?.(undefined);
      },
    },
    { highWaterMark: 0 },
  );

/** `plaintext` encrypted with age to `recipient`, as a stream. The library loads on first use, off the startup path. */
export async function encryptExport(
  recipient: string,
  plaintext: ReadableStream<Uint8Array>,
): Promise<ReadableStream<Uint8Array>> {
  const { Encrypter } = await import("age-encryption");
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  return encrypter.encrypt(plaintext);
}

/** `ciphertext` decrypted with the age `identity` (`AGE-SECRET-KEY-1…`), as a stream. */
export async function decryptExport(
  identity: string,
  ciphertext: ReadableStream<Uint8Array>,
): Promise<ReadableStream<Uint8Array>> {
  const { Decrypter } = await import("age-encryption");
  const decrypter = new Decrypter();
  decrypter.addIdentity(identity);
  return decrypter.decrypt(ciphertext);
}

/** Whether `recipient` is an age X25519 public key, its checksum included, so a typo is caught before approval. */
export async function validRecipient(recipient: string): Promise<boolean> {
  if (!AGE_RECIPIENT.test(recipient)) return false;
  const { Encrypter } = await import("age-encryption");
  try {
    new Encrypter().addRecipient(recipient);
    return true;
  } catch {
    return false;
  }
}

/** A fresh age identity and its public key, for tests and for a person with no age key of their own. */
export async function newExportKey(): Promise<{ readonly identity: string; readonly recipient: string }> {
  const { generateX25519Identity, identityToRecipient } = await import("age-encryption");
  const identity = await generateX25519Identity();
  return { identity, recipient: await identityToRecipient(identity) };
}

/** What checking an export found. `ok` only when every entry is there, whole, and as the manifest says. */
export interface Verified {
  readonly ok: boolean;
  readonly problems: ReadonlyArray<string>;
  readonly manifest: ExportManifest | undefined;
  readonly entries: number;
  readonly bytes: number;
}

async function* chunks(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Checks a decrypted export against its own manifest, independently of whoever built it: every entry's size and
 * SHA-256, every table's row count, notes and files counted against the snapshot's, nothing extra and nothing
 * missing. `onEntry` sees each entry as it is read (`kipi export open` writes them out). A damaged or cut-short
 * archive is a problem, never a pass.
 */
export async function verifyExport(
  plaintext: ReadableStream<Uint8Array>,
  onEntry?: (entry: { readonly name: string; readonly bytes: Uint8Array }) => void | Promise<void>,
): Promise<Verified> {
  const problems: Array<string> = [];
  const seen = new Map<string, { bytes: number; sha256: string; lines: number }>();
  let manifest: ExportManifest | undefined;
  let total = 0;
  try {
    for await (const entry of readZip(chunks(plaintext))) {
      total += entry.bytes.length;
      if (entry.name === "manifest.json") {
        manifest = JSON.parse(new TextDecoder().decode(entry.bytes)) as ExportManifest;
      } else {
        if (manifest) problems.push(`${entry.name} comes after the manifest.`);
        let lines = 0;
        if (entry.name.endsWith(".jsonl")) for (const byte of entry.bytes) if (byte === 0x0a) lines++;
        seen.set(entry.name, { bytes: entry.bytes.length, sha256: sha256Of(entry.bytes), lines });
      }
      await onEntry?.(entry);
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  if (!manifest) {
    problems.push("The archive has no manifest.json.");
    return { ok: false, problems, manifest, entries: seen.size, bytes: total };
  }
  if (manifest.format !== EXPORT_FORMAT)
    problems.push(`Not a Kipi export (format ${String(manifest.format)}).`);
  const tables: unknown = manifest.counts?.tables;
  const entries: unknown = manifest.entries;
  const snapshot: unknown = manifest.snapshot;
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    typeof (snapshot as { at?: unknown }).at !== "string" ||
    typeof (snapshot as { seq?: unknown }).seq !== "number" ||
    !Array.isArray(entries) ||
    !entries.every(
      (e) => typeof e === "object" && e !== null && typeof (e as ExportEntry).path === "string",
    ) ||
    typeof tables !== "object" ||
    tables === null
  ) {
    problems.push("manifest.json is missing its snapshot, entries or counts.");
    return { ok: false, problems, manifest, entries: seen.size, bytes: total };
  }
  if (manifest.version !== EXPORT_VERSION)
    problems.push(
      `Export format version ${String(manifest.version)}; this reader knows version ${String(EXPORT_VERSION)}.`,
    );
  const listed = new Set<string>();
  for (const entry of manifest.entries) {
    if (listed.has(entry.path)) problems.push(`The manifest lists ${entry.path} twice.`);
    listed.add(entry.path);
    const found = seen.get(entry.path);
    if (!found) problems.push(`${entry.path} is missing.`);
    else if (found.bytes !== entry.bytes || found.sha256 !== entry.sha256)
      problems.push(`${entry.path} doesn't match its digest in the manifest.`);
    else if (entry.kind === "table" && found.lines !== entry.rows)
      problems.push(`${entry.path} has ${found.lines} rows; the manifest says ${String(entry.rows)}.`);
  }
  for (const name of seen.keys()) if (!listed.has(name)) problems.push(`${name} isn't in the manifest.`);
  const kinds = (kind: ExportEntry["kind"]) => manifest.entries.filter((e) => e.kind === kind);
  if (kinds("note").length !== manifest.counts.notes)
    problems.push(`${kinds("note").length} notes; the snapshot had ${manifest.counts.notes}.`);
  if (kinds("file").length !== manifest.counts.files)
    problems.push(`${kinds("file").length} files; the snapshot had ${manifest.counts.files}.`);
  for (const [table, rows] of Object.entries(manifest.counts.tables)) {
    const entry = kinds("table").find((e) => e.table === table);
    if (!entry || entry.rows !== rows) problems.push(`Table ${table} should have ${rows} rows.`);
  }
  return { ok: problems.length === 0, problems, manifest, entries: seen.size, bytes: total };
}
