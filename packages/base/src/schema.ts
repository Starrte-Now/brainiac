import { classifyGrades } from "./mutate.ts";
import { purgeFiles } from "./jobs.ts";
import type { Sql } from "./sql.ts";
import { placeExistingUploads } from "./vault.ts";

/**
 * Every migration, in order; migration `i` takes a record from version `i` to `i + 1`. Version 0 is the
 * shape before this package: only the `meta` table.
 *
 * Migrations are additive for one release (new tables, new columns, new indexes, or rebuilding a derived table
 * with the same name and columns), so the previous Worker still runs on a record the new one has migrated, and a
 * rollback never needs a down migration. Removing
 * or renaming anything waits until no deployed code reads it. Never edit a migration that has shipped:
 * append a new one.
 *
 * Column names are camelCase, so rows read as TypeScript objects without a mapping layer.
 */
export const MIGRATIONS: ReadonlyArray<ReadonlyArray<string | ((sql: Sql) => void)>> = [
  [
    // Notes are stored as raw text; `fm` is the front-matter parsed from it, as JSON. `type` and the hot
    // fields queries filter and sort on are generated from `fm`, so they can never disagree with the text.
    `CREATE TABLE notes (
      id TEXT PRIMARY KEY,
      path TEXT NOT NULL,
      raw TEXT NOT NULL,
      fm TEXT NOT NULL,
      rev INTEGER NOT NULL,
      hash TEXT NOT NULL,
      seq INTEGER NOT NULL,
      class TEXT NOT NULL CHECK (class IN ('normal', 'sensitive')),
      deletedAt INTEGER,
      type TEXT GENERATED ALWAYS AS (fm ->> '$.type') VIRTUAL,
      title TEXT GENERATED ALWAYS AS (fm ->> '$.title') VIRTUAL,
      kind TEXT GENERATED ALWAYS AS (fm ->> '$.kind') VIRTUAL,
      status TEXT GENERATED ALWAYS AS (fm ->> '$.status') VIRTUAL,
      date TEXT GENERATED ALWAYS AS (fm ->> '$.date') VIRTUAL,
      deadline TEXT GENERATED ALWAYS AS (fm ->> '$.deadline') VIRTUAL,
      expires TEXT GENERATED ALWAYS AS (fm ->> '$.expires') VIRTUAL
    )`,
    // A tombstone keeps its path, so a new note may take it.
    "CREATE UNIQUE INDEX notes_path ON notes (path) WHERE deletedAt IS NULL",
    "CREATE INDEX notes_type_date ON notes (type, date)",
    "CREATE INDEX notes_status ON notes (status) WHERE status IS NOT NULL",
    "CREATE INDEX notes_deadline ON notes (deadline) WHERE deadline IS NOT NULL",
    "CREATE INDEX notes_expires ON notes (expires) WHERE expires IS NOT NULL",
    "CREATE INDEX notes_seq ON notes (seq)",

    // `patch` is the inverse patch that undoes this revision.
    `CREATE TABLE revisions (
      noteId TEXT NOT NULL,
      rev INTEGER NOT NULL,
      raw TEXT NOT NULL,
      patch TEXT NOT NULL,
      actor TEXT NOT NULL,
      runId TEXT,
      at INTEGER NOT NULL,
      PRIMARY KEY (noteId, rev)
    ) WITHOUT ROWID`,
    "CREATE INDEX revisions_run ON revisions (runId) WHERE runId IS NOT NULL",

    `CREATE TABLE changes (
      seq INTEGER PRIMARY KEY,
      noteId TEXT NOT NULL,
      rev INTEGER NOT NULL,
      op TEXT NOT NULL,
      actor TEXT NOT NULL,
      at INTEGER NOT NULL
    )`,
    "CREATE INDEX changes_at ON changes (at)",

    `CREATE TABLE clients (
      clientId TEXT PRIMARY KEY,
      highWater INTEGER NOT NULL DEFAULT 0,
      lastHash TEXT,
      lastSeenAt INTEGER,
      appVersion TEXT
    )`,
    `CREATE TABLE results (
      clientId TEXT NOT NULL,
      clientSeq INTEGER NOT NULL,
      digest TEXT NOT NULL,
      result TEXT NOT NULL,
      PRIMARY KEY (clientId, clientSeq)
    ) WITHOUT ROWID`,

    `CREATE TABLE proposals (
      id TEXT PRIMARY KEY,
      noteId TEXT,
      patch TEXT NOT NULL,
      actor TEXT NOT NULL,
      autoApplyAt INTEGER,
      status TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('change', 'conflict', 'schema'))
    )`,
    "CREATE INDEX proposals_note ON proposals (noteId) WHERE noteId IS NOT NULL",
    "CREATE INDEX proposals_due ON proposals (autoApplyAt) WHERE autoApplyAt IS NOT NULL",

    `CREATE TABLE approvals (
      id TEXT PRIMARY KEY,
      planHash TEXT NOT NULL,
      items TEXT NOT NULL,
      assertion TEXT NOT NULL,
      credentialId TEXT NOT NULL,
      at INTEGER NOT NULL,
      usedAt INTEGER
    )`,
    `CREATE TABLE review_runs (
      nonce TEXT PRIMARY KEY,
      items TEXT NOT NULL,
      assertion TEXT NOT NULL,
      credentialId TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    )`,
    `CREATE TABLE passkey_keys (
      credentialId TEXT PRIMARY KEY,
      publicKey BLOB NOT NULL,
      counter INTEGER NOT NULL
    )`,

    `CREATE TABLE connections (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('oauth', 'cli')),
      oauthClientId TEXT,
      level TEXT NOT NULL CHECK (level IN ('read', 'propose', 'write')),
      scopes TEXT NOT NULL,
      sensitive INTEGER NOT NULL DEFAULT 0,
      holdDays INTEGER NOT NULL DEFAULT 3,
      createdAt INTEGER NOT NULL
    )`,
    `CREATE TABLE tokens (
      id TEXT PRIMARY KEY,
      connectionId TEXT NOT NULL,
      hash TEXT NOT NULL UNIQUE,
      expiresAt INTEGER,
      revokedAt INTEGER
    )`,

    `CREATE TABLE inbox_leases (
      itemId TEXT PRIMARY KEY,
      agent TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    )`,
    `CREATE TABLE questions (
      id TEXT PRIMARY KEY,
      noteId TEXT,
      field TEXT,
      input TEXT NOT NULL,
      suggested TEXT,
      why TEXT NOT NULL,
      priority INTEGER NOT NULL,
      status TEXT NOT NULL,
      class TEXT NOT NULL CHECK (class IN ('normal', 'sensitive'))
    )`,
    `CREATE TABLE checks (
      id TEXT PRIMARY KEY,
      noteId TEXT NOT NULL,
      field TEXT,
      detector TEXT NOT NULL,
      evidence TEXT NOT NULL,
      suggestion TEXT NOT NULL,
      status TEXT NOT NULL
    )`,
    "CREATE INDEX checks_note ON checks (noteId)",

    // The transactional outbox: written in the mutation's transaction, dispatched by the alarm.
    `CREATE TABLE jobs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      noteId TEXT NOT NULL,
      rev INTEGER NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      dispatchedAt INTEGER
    )`,
    "CREATE INDEX jobs_status ON jobs (status)",

    `CREATE TABLE files (
      sha256 TEXT PRIMARY KEY,
      r2Key TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      pages INTEGER,
      class TEXT NOT NULL DEFAULT 'unclassified'
        CHECK (class IN ('unclassified', 'vault', 'normal', 'sensitive')),
      encrypted INTEGER NOT NULL,
      pipelineVersion INTEGER NOT NULL DEFAULT 0
    )`,

    // Each family has its own FTS table, so a search can only ever reach the families it names.
    // FTS rows share their chunk's rowid.
    `CREATE TABLE chunks (
      id INTEGER PRIMARY KEY,
      noteId TEXT NOT NULL,
      rev INTEGER NOT NULL,
      family TEXT NOT NULL CHECK (family IN ('normal', 'sensitive')),
      fileSha TEXT,
      page INTEGER,
      header TEXT NOT NULL,
      text TEXT NOT NULL
    )`,
    "CREATE INDEX chunks_note ON chunks (noteId)",
    "CREATE VIRTUAL TABLE chunks_fts_normal USING fts5(header, text, tokenize = 'unicode61 remove_diacritics 2')",
    "CREATE VIRTUAL TABLE chunks_fts_sensitive USING fts5(header, text, tokenize = 'unicode61 remove_diacritics 2')",
    `CREATE TABLE vectors (
      chunkId INTEGER PRIMARY KEY,
      model TEXT NOT NULL,
      q BLOB NOT NULL
    )`,

    // Stored with inverses. `from` and `to` are SQL keywords, hence the Id suffix.
    `CREATE TABLE edges (
      fromId TEXT NOT NULL,
      toId TEXT NOT NULL,
      rel TEXT NOT NULL,
      PRIMARY KEY (fromId, toId, rel)
    ) WITHOUT ROWID`,
    "CREATE INDEX edges_to ON edges (toId)",

    // The OKF manifest (types and fields), not the SQL schema version, which lives in `meta`.
    `CREATE TABLE schema (
      version INTEGER PRIMARY KEY,
      manifest TEXT NOT NULL
    )`,
    `CREATE TABLE secrets (
      name TEXT PRIMARY KEY,
      ciphertext BLOB NOT NULL,
      policy TEXT NOT NULL,
      domain TEXT
    )`,
    `CREATE TABLE audit (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      actor TEXT NOT NULL,
      tool TEXT NOT NULL,
      noteIds TEXT NOT NULL,
      secretName TEXT,
      approvalId TEXT
    )`,
  ],
  // The alarm's purge reads these on every wake.
  [
    "CREATE INDEX revisions_at ON revisions (at)",
    "CREATE INDEX notes_deleted ON notes (deletedAt) WHERE deletedAt IS NOT NULL",
  ],
  // The highest ackedUpTo a client has sent: a hello below it comes from a restored or copied client.
  ["ALTER TABLE clients ADD COLUMN ackedUpTo INTEGER NOT NULL DEFAULT 0"],
  // Every sync change the record has answered, by its changeId, with the answer: a change replayed under
  // another client id (after a repair) gets the same answer, whatever has happened to the note since.
  [
    `CREATE TABLE landed (
      changeId TEXT PRIMARY KEY,
      result TEXT NOT NULL,
      at INTEGER NOT NULL
    ) WITHOUT ROWID`,
    "CREATE INDEX landed_at ON landed (at)",
  ],
  // Who opened a review session: only they may use it.
  ["ALTER TABLE review_runs ADD COLUMN actor TEXT NOT NULL DEFAULT ''"],
  // Connections and held proposals. A grant's signature covers the connection's `rev`, which every change to
  // its grants bumps, so a signature can't raise a connection again after it was lowered. A proposal keeps the
  // change it holds (`action`), to run when it's released.
  [
    "ALTER TABLE connections ADD COLUMN rev INTEGER NOT NULL DEFAULT 0",
    "CREATE UNIQUE INDEX connections_oauth ON connections (oauthClientId) WHERE oauthClientId IS NOT NULL",
    "CREATE INDEX tokens_connection ON tokens (connectionId)",
    "ALTER TABLE proposals ADD COLUMN action TEXT",
    "ALTER TABLE proposals ADD COLUMN runId TEXT",
  ],
  // The principal a client's cursor was earned under, so a hello under another one gets a snapshot; the note
  // each stored answer is about, so a replay shows it only while the client may still see that note; and which
  // change a landed answer answers, so a change id reused for another change never gets it. Rows from before
  // this have none of it; there are none, since no deployed route forwarded a sync socket before it shipped.
  [
    "ALTER TABLE clients ADD COLUMN reader TEXT",
    "ALTER TABLE results ADD COLUMN noteId TEXT",
    "ALTER TABLE landed ADD COLUMN noteId TEXT",
    "ALTER TABLE landed ADD COLUMN digest TEXT",
  ],
  // The vault: what the checks made of each upload, what the person confirmed it is, and the note its parse
  // wrote. A file the checks never read is `unreadable`, so it can't be cleared.
  [
    `ALTER TABLE files ADD COLUMN checks TEXT NOT NULL DEFAULT 'unreadable'
      CHECK (checks IN ('clean', 'found', 'unreadable'))`,
    "ALTER TABLE files ADD COLUMN findings TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE files ADD COLUMN kind TEXT",
    "ALTER TABLE files ADD COLUMN confirmedAt INTEGER",
    "ALTER TABLE files ADD COLUMN noteId TEXT",
    // Bumped by every confirmation; a passkey signature over a kind change names the rev it was signed at.
    "ALTER TABLE files ADD COLUMN rev INTEGER NOT NULL DEFAULT 0",
  ],
  // Single-use file tokens for the usercontent origin: only a hash of each token, the file it opens, the site
  // origin that asked (the only one its bytes may be read from) and when it stops working.
  [
    `CREATE TABLE file_tokens (
      hash TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      origin TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    ) WITHOUT ROWID`,
  ],
  // The account page reads each connection's calls, newest first.
  ["CREATE INDEX audit_actor ON audit (actor, id)"],
  // Who uploaded each file, so a passport its extraction parses later is written as them.
  ["ALTER TABLE files ADD COLUMN uploadedBy TEXT"],
  // The repos the GitHub connector proposed a project for, by GitHub's node id (stable across renames), so a
  // project the person rejected or deleted is never proposed again; and the latest `synced:` block GitHub gave
  // for each, which a project accepted after it changed catches up to.
  [
    `CREATE TABLE github_repos (
      repoId TEXT PRIMARY KEY,
      proposalId TEXT NOT NULL,
      snapshot TEXT NOT NULL
    ) WITHOUT ROWID`,
  ],
  // unicode61 splits words at combining marks by default, so a Bangla or Hindi word became fragments (and a
  // fragment matched inside other words): marks are word characters now. Same names and columns, so the
  // previous Worker still reads and writes them; refilled from the chunks, which carry search until the
  // re-index (`CHUNKS`) stores them folded.
  (["normal", "sensitive"] as const).flatMap((family) => [
    `DROP TABLE chunks_fts_${family}`,
    `CREATE VIRTUAL TABLE chunks_fts_${family} USING fts5(header, text,
      tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'")`,
    `INSERT INTO chunks_fts_${family} (rowid, header, text)
      SELECT id, header, text FROM chunks WHERE family = '${family}'`,
  ]),
  // The revision of the item a lease handed out, so `done` deletes only what the agent read.
  ["ALTER TABLE inbox_leases ADD COLUMN rev INTEGER NOT NULL DEFAULT 0"],
  // The fill path (secrets.ts): each fill an agent asked for waits here, holding field names, the agent's own values
  // and secrets' names, never a secret's value.
  [
    `CREATE TABLE fills (
      id TEXT PRIMARY KEY,
      connectionId TEXT,
      url TEXT NOT NULL,
      host TEXT NOT NULL,
      fields TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    ) WITHOUT ROWID`,
  ],
  // The actor that registered each sync client id; only it may use the id. Rows from before have none and go
  // to the next actor that uses them.
  ["ALTER TABLE clients ADD COLUMN actor TEXT"],
  // The proposal that brought each secret in (a passport's number, waiting with its note's proposal), so turning
  // the proposal down takes the secret with it. The person's own saves have none.
  ["ALTER TABLE secrets ADD COLUMN proposalId TEXT"],
  // Each upload's place in the record (`documents/files/<name>`, which its sidecar note's `file:` resolves to in
  // the cloud and on a laptop alike) and the person's own name for it, which only they ever see. Uploads from
  // before have neither until they are uploaded again.
  [
    "ALTER TABLE files ADD COLUMN path TEXT",
    "ALTER TABLE files ADD COLUMN name TEXT",
    "CREATE UNIQUE INDEX files_path ON files (path)",
  ],
  // Which calls a background run made (the daemon's headless filer), since it shares the device's connection
  // with the person's own sessions. Rows from before say foreground.
  ["ALTER TABLE audit ADD COLUMN background INTEGER NOT NULL DEFAULT 0"],
  // Each ORCID work the connector proposed as a paper (orcid.ts), by ORCID's put-code and its DOI, so one the person
  // turned down is never proposed again. The linked iD itself is in `meta`.
  [
    `CREATE TABLE orcid_works (
      key TEXT PRIMARY KEY,
      proposalId TEXT NOT NULL
    ) WITHOUT ROWID`,
  ],
  // When each file was uploaded, and whether the person lets their agents see a photo itself (vault.ts,
  // `shareFile`): when they turned that on, and how many times they turned it on or off, which a passkey
  // signature names so it can't be used twice. Uploads from before have no upload time.
  [
    "ALTER TABLE files ADD COLUMN uploadedAt INTEGER",
    "ALTER TABLE files ADD COLUMN sharedAt INTEGER",
    "ALTER TABLE files ADD COLUMN shares INTEGER NOT NULL DEFAULT 0",
  ],
  // The expiry reminder each note last reached (reminders.ts): for which expiry, which of 60, 30, 7 or 0 days, and
  // whether its email went out, so each one is sent once and a changed expiry starts again.
  [
    `CREATE TABLE reminders (
      noteId TEXT PRIMARY KEY,
      expires TEXT NOT NULL,
      stage INTEGER NOT NULL,
      sent INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID`,
  ],
  // A counter every change to a proposal bumps, so the record tells the person's open tabs their list of proposals
  // changed without reading the proposals on each write.
  [
    "INSERT OR IGNORE INTO meta (key, value) VALUES ('proposals', '0')",
    `CREATE TRIGGER proposals_added AFTER INSERT ON proposals
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'proposals'; END`,
    `CREATE TRIGGER proposals_changed AFTER UPDATE ON proposals
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'proposals'; END`,
  ],
  // Each manifest version's run and actor (organize.ts), so undoing a run takes its type changes back with its notes.
  // Versions from before belong to no run.
  [
    "ALTER TABLE schema ADD COLUMN runId TEXT",
    "ALTER TABLE schema ADD COLUMN actor TEXT",
    "ALTER TABLE schema ADD COLUMN at INTEGER",
    "CREATE INDEX schema_run ON schema (runId) WHERE runId IS NOT NULL",
  ],
  // A plan a change needs signed is kept from the moment it's asked (approvals.ts, `pend`), unsigned (an empty
  // assertion) until the person signs it on the site, with who asked. Approvals from before were signed by the
  // person's own tab.
  [
    "ALTER TABLE approvals ADD COLUMN actor TEXT NOT NULL DEFAULT ''",
    "CREATE INDEX approvals_plan ON approvals (planHash)",
  ],
  // Apps the person disconnected (connections.ts `blockApp`). Whoever signs people in can go on issuing a
  // disconnected app tokens the record can't recall, so the record keeps the app out itself until they let it back.
  ["CREATE TABLE blocked_apps (oauthClientId TEXT PRIMARY KEY, at INTEGER NOT NULL)"],
  // A word finds its other forms ("courses" a "course", "mentoring" a "mentor"): Porter's stemmer cuts English
  // endings and leaves every other script's words as they are. Same names and columns again, so the previous Worker
  // still reads and writes them. Refilled with the text each table held, which is the chunks' text already folded
  // (search.ts `fold`), so nothing stops matching and no record has to re-index.
  (["normal", "sensitive"] as const).flatMap((family) => [
    `CREATE TABLE fts_kept_${family} AS SELECT rowid AS id, header, text FROM chunks_fts_${family}`,
    `DROP TABLE chunks_fts_${family}`,
    `CREATE VIRTUAL TABLE chunks_fts_${family} USING fts5(header, text,
      tokenize = "porter unicode61 remove_diacritics 2 categories 'L* N* Co M*'")`,
    `INSERT INTO chunks_fts_${family} (rowid, header, text) SELECT id, header, text FROM fts_kept_${family}`,
    `DROP TABLE fts_kept_${family}`,
  ]),
  // A PDF whose text the checks read whole and found clean, but which shows more than its text (a CV with a
  // headshot): the file is never cleared, and its text is searched once the person confirms its kind under this rule
  // (vault.ts `textClass`). No file confirmed before it, or waiting for its first extraction, has that consent.
  [
    "ALTER TABLE files ADD COLUMN textRead INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE files ADD COLUMN textConsent INTEGER NOT NULL DEFAULT 0",
  ],
  // A counter every change to a file bumps (its checks, its text's state, its kind, its path), so the record tells the
  // person's open tabs their file list changed without reading the files on each write.
  [
    "INSERT OR IGNORE INTO meta (key, value) VALUES ('files', '0')",
    `CREATE TRIGGER files_added AFTER INSERT ON files
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'files'; END`,
    `CREATE TRIGGER files_changed AFTER UPDATE ON files
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'files'; END`,
    `CREATE TRIGGER files_removed AFTER DELETE ON files
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'files'; END`,
  ],
  // Keep the encrypted upload when its sidecar is deleted, but hide it even after that tombstone is purged.
  [
    "ALTER TABLE notes ADD COLUMN deletedFile TEXT",
    "ALTER TABLE files ADD COLUMN deletedBy TEXT",
    placeExistingUploads,
  ],
  // Grades are sensitive (contract §5): Education notes and notes with a grade field were normal before.
  [classifyGrades],
  // Whether a PDF holds JPEG page images `photos` can hand over (`pdfJpegs`), recorded by its `file` job:
  // 1 when it does, 0 when it doesn't, null while unknown (files read before this column, non-PDFs).
  ["ALTER TABLE files ADD COLUMN pageImages INTEGER"],
  // The blobs of files the purge removed (jobs.ts `purgeFiles`), which the alarm deletes from R2 after the purge
  // commits, since the record's transactions never await R2; one whose delete failed waits for `at`. Files whose
  // tombstone was purged before this go now, and the wake after the migration deletes their blobs.
  [
    "CREATE TABLE IF NOT EXISTS blobs_gone (r2Key TEXT PRIMARY KEY, sha256 TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID",
    // Live code: if `purgeFiles` ever reads a column a later migration adds, give this step its own copy.
    (sql) => purgeFiles(sql, Date.now()),
  ],
  // Whether a call ran a search (`search`, or `ask` for context, not `verify`), which the calls after it are
  // judged against for telemetry (audit.ts `followUp`). Rows from before say no.
  ["ALTER TABLE audit ADD COLUMN searched INTEGER NOT NULL DEFAULT 0"],
  // Each connection's last search's ranking (held-search.ts), so the call after it can say why a note it opened
  // wasn't shown even after the record slept. One row a connection, replaced by its next search.
  ["CREATE TABLE last_searches (actor TEXT PRIMARY KEY, at INTEGER NOT NULL, ranking TEXT NOT NULL)"],
  // Existing sensitive grants keep file access. Nobody has approved direct vault reads separately yet.
  ["ALTER TABLE connections ADD COLUMN directReads INTEGER NOT NULL DEFAULT 0"],
  // Identical approval plans share a signature. Keep the first actor for attribution.
  ["ALTER TABLE approvals ADD COLUMN requesters TEXT NOT NULL DEFAULT '[]'"],
  // Legacy audit rows include failures, so they cannot prove a successful read.
  [
    "ALTER TABLE audit ADD COLUMN successSeq INTEGER",
    "ALTER TABLE audit ADD COLUMN createdNote TEXT",
    "CREATE INDEX audit_created ON audit (createdNote) WHERE createdNote IS NOT NULL",
  ],
  // Exports of the whole record (export.ts): each one's state, the change it snapshots and its progress, and the
  // snapshot itself, copied row by row at approval (`export_rows`) so the build streams it a page at a time.
  [
    `CREATE TABLE exports (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL
        CHECK (status IN ('building', 'ready', 'failed', 'canceled', 'expired', 'replaced')),
      recipient TEXT NOT NULL,
      seq INTEGER NOT NULL,
      snapshotAt INTEGER NOT NULL,
      schemaVersion INTEGER NOT NULL,
      leaseUntil INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      uploadId TEXT,
      filesDone INTEGER NOT NULL DEFAULT 0,
      filesTotal INTEGER NOT NULL,
      bytesDone INTEGER NOT NULL DEFAULT 0,
      bytesTotal INTEGER NOT NULL,
      archiveBytes INTEGER,
      archiveSha256 TEXT,
      finishedAt INTEGER,
      expiresAt INTEGER,
      error TEXT,
      cleanedAt INTEGER
    )`,
    `CREATE TABLE export_rows (
      exportId TEXT NOT NULL,
      part TEXT NOT NULL,
      ord INTEGER NOT NULL,
      line TEXT NOT NULL,
      ref TEXT,
      PRIMARY KEY (exportId, part, ord)
    ) WITHOUT ROWID`,
    "CREATE INDEX export_rows_ref ON export_rows (ref) WHERE ref IS NOT NULL",
  ],
];

/** The SQL schema version this code writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** The record's SQL schema version; 0 for a record that has never been migrated. */
export function schemaVersion(sql: Sql): number {
  const [row] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'schemaVersion'");
  return row ? Number(row.value) : 0;
}

/**
 * Brings a record up to `SCHEMA_VERSION` in one transaction. The DO calls it each time it wakes, so every
 * record migrates lazily the first time it is used after a deploy; an up-to-date record costs one read.
 * A record already newer than this code (a rollback) is left alone, which additive migrations make safe.
 */
export function migrate(
  sql: Sql,
  /**
   * false for a laptop's index, which holds copies of notes the record owns: it takes the schema, never a data
   * step, which would write revisions of those copies (a grade note's text) that the record never asked it to keep.
   */
  { data = true }: { readonly data?: boolean } = {},
): { from: number; to: number } {
  return sql.transaction(() => {
    sql.all("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const from = schemaVersion(sql);
    if (from >= SCHEMA_VERSION) return { from, to: from };
    for (const steps of MIGRATIONS.slice(from))
      for (const step of steps) {
        if (typeof step === "string") sql.all(step);
        else if (data) step(sql);
      }
    sql.all(
      "INSERT INTO meta (key, value) VALUES ('schemaVersion', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      String(SCHEMA_VERSION),
    );
    return { from, to: SCHEMA_VERSION };
  });
}
