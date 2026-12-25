import { classifyAreas, classifyGrades } from "./mutate.ts";
import { purgeFiles } from "./jobs.ts";
import type { Sql } from "./sql.ts";
import { lockIdentityFiles, placeExistingUploads, readWordFiles } from "./vault.ts";

export const MIGRATIONS: ReadonlyArray<ReadonlyArray<string | ((sql: Sql) => void)>> = [
  [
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
    "CREATE UNIQUE INDEX notes_path ON notes (path) WHERE deletedAt IS NULL",
    "CREATE INDEX notes_type_date ON notes (type, date)",
    "CREATE INDEX notes_status ON notes (status) WHERE status IS NOT NULL",
    "CREATE INDEX notes_deadline ON notes (deadline) WHERE deadline IS NOT NULL",
    "CREATE INDEX notes_expires ON notes (expires) WHERE expires IS NOT NULL",
    "CREATE INDEX notes_seq ON notes (seq)",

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

    `CREATE TABLE edges (
      fromId TEXT NOT NULL,
      toId TEXT NOT NULL,
      rel TEXT NOT NULL,
      PRIMARY KEY (fromId, toId, rel)
    ) WITHOUT ROWID`,
    "CREATE INDEX edges_to ON edges (toId)",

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
  [
    "CREATE INDEX revisions_at ON revisions (at)",
    "CREATE INDEX notes_deleted ON notes (deletedAt) WHERE deletedAt IS NOT NULL",
  ],
  ["ALTER TABLE clients ADD COLUMN ackedUpTo INTEGER NOT NULL DEFAULT 0"],
  [
    `CREATE TABLE landed (
      changeId TEXT PRIMARY KEY,
      result TEXT NOT NULL,
      at INTEGER NOT NULL
    ) WITHOUT ROWID`,
    "CREATE INDEX landed_at ON landed (at)",
  ],
  ["ALTER TABLE review_runs ADD COLUMN actor TEXT NOT NULL DEFAULT ''"],
  [
    "ALTER TABLE connections ADD COLUMN rev INTEGER NOT NULL DEFAULT 0",
    "CREATE UNIQUE INDEX connections_oauth ON connections (oauthClientId) WHERE oauthClientId IS NOT NULL",
    "CREATE INDEX tokens_connection ON tokens (connectionId)",
    "ALTER TABLE proposals ADD COLUMN action TEXT",
    "ALTER TABLE proposals ADD COLUMN runId TEXT",
  ],
  [
    "ALTER TABLE clients ADD COLUMN reader TEXT",
    "ALTER TABLE results ADD COLUMN noteId TEXT",
    "ALTER TABLE landed ADD COLUMN noteId TEXT",
    "ALTER TABLE landed ADD COLUMN digest TEXT",
  ],
  [
    `ALTER TABLE files ADD COLUMN checks TEXT NOT NULL DEFAULT 'unreadable'
      CHECK (checks IN ('clean', 'found', 'unreadable'))`,
    "ALTER TABLE files ADD COLUMN findings TEXT NOT NULL DEFAULT '[]'",
    "ALTER TABLE files ADD COLUMN kind TEXT",
    "ALTER TABLE files ADD COLUMN confirmedAt INTEGER",
    "ALTER TABLE files ADD COLUMN noteId TEXT",
    "ALTER TABLE files ADD COLUMN rev INTEGER NOT NULL DEFAULT 0",
  ],
  [
    `CREATE TABLE file_tokens (
      hash TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      origin TEXT NOT NULL,
      expiresAt INTEGER NOT NULL
    ) WITHOUT ROWID`,
  ],
  ["CREATE INDEX audit_actor ON audit (actor, id)"],
  ["ALTER TABLE files ADD COLUMN uploadedBy TEXT"],
  [
    `CREATE TABLE github_repos (
      repoId TEXT PRIMARY KEY,
      proposalId TEXT NOT NULL,
      snapshot TEXT NOT NULL
    ) WITHOUT ROWID`,
  ],
  (["normal", "sensitive"] as const).flatMap((family) => [
    `DROP TABLE chunks_fts_${family}`,
    `CREATE VIRTUAL TABLE chunks_fts_${family} USING fts5(header, text,
      tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'")`,
    `INSERT INTO chunks_fts_${family} (rowid, header, text)
      SELECT id, header, text FROM chunks WHERE family = '${family}'`,
  ]),
  ["ALTER TABLE inbox_leases ADD COLUMN rev INTEGER NOT NULL DEFAULT 0"],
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
  ["ALTER TABLE clients ADD COLUMN actor TEXT"],
  ["ALTER TABLE secrets ADD COLUMN proposalId TEXT"],
  [
    "ALTER TABLE files ADD COLUMN path TEXT",
    "ALTER TABLE files ADD COLUMN name TEXT",
    "CREATE UNIQUE INDEX files_path ON files (path)",
  ],
  ["ALTER TABLE audit ADD COLUMN background INTEGER NOT NULL DEFAULT 0"],
  [
    `CREATE TABLE orcid_works (
      key TEXT PRIMARY KEY,
      proposalId TEXT NOT NULL
    ) WITHOUT ROWID`,
  ],
  [
    "ALTER TABLE files ADD COLUMN uploadedAt INTEGER",
    "ALTER TABLE files ADD COLUMN sharedAt INTEGER",
    "ALTER TABLE files ADD COLUMN shares INTEGER NOT NULL DEFAULT 0",
  ],
  [
    `CREATE TABLE reminders (
      noteId TEXT PRIMARY KEY,
      expires TEXT NOT NULL,
      stage INTEGER NOT NULL,
      sent INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID`,
  ],
  [
    "INSERT OR IGNORE INTO meta (key, value) VALUES ('proposals', '0')",
    `CREATE TRIGGER proposals_added AFTER INSERT ON proposals
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'proposals'; END`,
    `CREATE TRIGGER proposals_changed AFTER UPDATE ON proposals
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'proposals'; END`,
  ],
  [
    "ALTER TABLE schema ADD COLUMN runId TEXT",
    "ALTER TABLE schema ADD COLUMN actor TEXT",
    "ALTER TABLE schema ADD COLUMN at INTEGER",
    "CREATE INDEX schema_run ON schema (runId) WHERE runId IS NOT NULL",
  ],
  [
    "ALTER TABLE approvals ADD COLUMN actor TEXT NOT NULL DEFAULT ''",
    "CREATE INDEX approvals_plan ON approvals (planHash)",
  ],
  ["CREATE TABLE blocked_apps (oauthClientId TEXT PRIMARY KEY, at INTEGER NOT NULL)"],
  (["normal", "sensitive"] as const).flatMap((family) => [
    `CREATE TABLE fts_kept_${family} AS SELECT rowid AS id, header, text FROM chunks_fts_${family}`,
    `DROP TABLE chunks_fts_${family}`,
    `CREATE VIRTUAL TABLE chunks_fts_${family} USING fts5(header, text,
      tokenize = "porter unicode61 remove_diacritics 2 categories 'L* N* Co M*'")`,
    `INSERT INTO chunks_fts_${family} (rowid, header, text) SELECT id, header, text FROM fts_kept_${family}`,
    `DROP TABLE fts_kept_${family}`,
  ]),
  [
    "ALTER TABLE files ADD COLUMN textRead INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE files ADD COLUMN textConsent INTEGER NOT NULL DEFAULT 0",
  ],
  [
    "INSERT OR IGNORE INTO meta (key, value) VALUES ('files', '0')",
    `CREATE TRIGGER files_added AFTER INSERT ON files
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'files'; END`,
    `CREATE TRIGGER files_changed AFTER UPDATE ON files
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'files'; END`,
    `CREATE TRIGGER files_removed AFTER DELETE ON files
     BEGIN UPDATE meta SET value = value + 1 WHERE key = 'files'; END`,
  ],
  [
    "ALTER TABLE notes ADD COLUMN deletedFile TEXT",
    "ALTER TABLE files ADD COLUMN deletedBy TEXT",
    placeExistingUploads,
  ],
  [classifyGrades],
  ["ALTER TABLE files ADD COLUMN pageImages INTEGER"],
  [
    "CREATE TABLE IF NOT EXISTS blobs_gone (r2Key TEXT PRIMARY KEY, sha256 TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID",
    (sql) => purgeFiles(sql, Date.now()),
  ],
  ["ALTER TABLE audit ADD COLUMN searched INTEGER NOT NULL DEFAULT 0"],
  ["CREATE TABLE last_searches (actor TEXT PRIMARY KEY, at INTEGER NOT NULL, ranking TEXT NOT NULL)"],
  ["ALTER TABLE connections ADD COLUMN directReads INTEGER NOT NULL DEFAULT 0"],
  ["ALTER TABLE approvals ADD COLUMN requesters TEXT NOT NULL DEFAULT '[]'"],
  [
    "ALTER TABLE audit ADD COLUMN successSeq INTEGER",
    "ALTER TABLE audit ADD COLUMN createdNote TEXT",
    "CREATE INDEX audit_created ON audit (createdNote) WHERE createdNote IS NOT NULL",
  ],
  [classifyAreas],
  [
    "ALTER TABLE changes ADD COLUMN sensitive INTEGER NOT NULL DEFAULT 0",
    // Nothing says what class a note purged before this had, so each counts as sensitive.
    "UPDATE changes SET sensitive = 1 WHERE noteId NOT IN (SELECT id FROM notes)",
  ],
  [
    "ALTER TABLE files ADD COLUMN reading TEXT",
    `UPDATE files SET reading = 'before ' || pipelineVersion
     WHERE sha256 IN (SELECT fileSha FROM chunks WHERE noteId = 'file:' || fileSha)`,
  ],
  [lockIdentityFiles],
  ["ALTER TABLE connections ADD COLUMN companies INTEGER NOT NULL DEFAULT 0"],
  [
    `CREATE TABLE kept_projects (
      company TEXT NOT NULL,
      project TEXT NOT NULL,
      name TEXT NOT NULL,
      noteId TEXT NOT NULL,
      proposalId TEXT NOT NULL,
      rev INTEGER NOT NULL,
      settled TEXT NOT NULL,
      said TEXT NOT NULL,
      PRIMARY KEY (company, project)
    ) WITHOUT ROWID`,
  ],
  [
    "ALTER TABLE connections ADD COLUMN opensFiles INTEGER NOT NULL DEFAULT 0",
    "ALTER TABLE files ADD COLUMN openedBy TEXT",
  ],
  [readWordFiles],
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export function schemaVersion(sql: Sql): number {
  const [row] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'schemaVersion'");
  return row ? Number(row.value) : 0;
}

export function migrate(
  sql: Sql,
  { data = true, to = SCHEMA_VERSION }: { readonly data?: boolean; readonly to?: number } = {},
): { from: number; to: number } {
  return sql.transaction(() => {
    sql.all("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const from = schemaVersion(sql);
    const target = Math.min(to, SCHEMA_VERSION);
    if (from >= target) return { from, to: from };
    for (const steps of MIGRATIONS.slice(from, target))
      for (const step of steps) {
        if (typeof step === "string") sql.all(step);
        else if (data) step(sql);
      }
    sql.all(
      "INSERT INTO meta (key, value) VALUES ('schemaVersion', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      String(target),
    );
    return { from, to: target };
  });
}
