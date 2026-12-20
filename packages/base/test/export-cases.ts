// Conformance cases for exporting the whole record (export.ts), the record's half: every table is either written or
// left out for a stated reason, starting one takes the person's passkey over the record, key and snapshot, the
// snapshot is one consistent copy that later edits never reach, it carries every note, revision, file, check,
// question and protected item but no secret value or credential, and the export's lifecycle (build, cancel,
// expire, retry) never leaves a canceled or expired archive downloadable. cases.ts runs them on both engines.
import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import {
  cancelExport,
  claimExport,
  cleanedExport,
  downloadableExport,
  EXPORT_ATTEMPTS,
  EXPORT_LEASE_MS,
  EXPORT_TABLES,
  EXPORT_TTL_MS,
  exportHash,
  exportHolds,
  exportProgress,
  exportsToClean,
  exportState,
  failExport,
  finishExport,
  mutate,
  nextExportWake,
  recordTables,
  requestExport,
  retryCleanup,
  saveSecret,
  storedSnapshot,
} from "../src/index.ts";
import type { Context, RecordSnapshot, Sql } from "../src/index.ts";
import type { Case } from "./cases.ts";
import { record, signature } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human = (now = T0): Context => ({ actor: "human", now });
const BASE = "base-1";
const KEY = `age1${"q".repeat(58)}`;
const OTHER_KEY = `age1${"p".repeat(58)}`;

const count = (sql: Sql, query: string) => sql.all<{ n: number }>(query)[0]?.n ?? 0;

/**
 * The fixture record and more of what a record holds: an edit (a second revision), a trashed note, two files (one
 * vault-class), a check, a question, a vault secret and an approval, all fictional.
 */
function filled(sql: Sql, fixtures: Parameters<Case>[1]) {
  const ids = record(sql, fixtures);
  const rev = (id: string) => sql.all<{ rev: number }>("SELECT rev FROM notes WHERE id = ?", id)[0]?.rev ?? 0;
  const edited = mutate(
    sql,
    {
      op: "patch",
      noteId: ids.role,
      baseRev: rev(ids.role),
      ops: [{ op: "set", path: ["title_short"], value: "Intern" }],
    },
    human(),
  );
  ok(edited.status === "applied", JSON.stringify(edited));
  const trashed = mutate(sql, { op: "delete", noteId: ids.okafor, baseRev: rev(ids.okafor) }, human());
  ok(trashed.status === "applied", JSON.stringify(trashed));
  sql.all(
    `INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path, name)
     VALUES ('t1', 'blobs/base-1/t1', 'application/pdf', 1000, 'normal', 1, 'documents/files/transcript-bsc.pdf', 'transcript.pdf'),
            ('v1', 'blobs/base-1/v1', 'application/pdf', 2000, 'vault', 1, 'documents/files/ielts-trf-2026.pdf', 'trf.pdf')`,
  );
  sql.all(
    "INSERT INTO checks (id, noteId, field, detector, evidence, suggestion, status) VALUES ('c1', ?, 'cgpa', 'fixture', '{}', '{}', 'open')",
    ids.bsc,
  );
  sql.all(
    "INSERT INTO questions (id, noteId, field, input, why, priority, status, class) VALUES ('q1', ?, 'end', 'date', 'fixture', 1, 'open', 'normal')",
    ids.role,
  );
  sql.all("INSERT INTO secrets (name, ciphertext, policy) VALUES ('portal.fixture', X'0102', 'ask')");
  sql.all("INSERT OR REPLACE INTO meta (key, value) VALUES ('dataKey', 'wrapped-key'), ('vaultKeyId', 'k1')");
  return ids;
}

/** Starts an export the way the site does: asked, signed for the challenge it answered, started. */
function start(sql: Sql, now = T0, recipient = KEY) {
  const asked = requestExport(sql, BASE, recipient, human(now));
  ok("challenge" in asked, JSON.stringify(asked));
  const started = requestExport(sql, BASE, recipient, human(now), {
    challenge: asked.challenge,
    signature: signature(),
  });
  ok("export" in started, JSON.stringify(started));
  const snapshot = storedSnapshot(sql, started.export.id);
  ok(snapshot);
  return { export: started.export, snapshot };
}

const parsed = (lines: Iterable<string>): Array<Record<string, unknown>> =>
  [...lines].map((line) => JSON.parse(line) as Record<string, unknown>);

const rows = (snapshot: RecordSnapshot, table: string): Array<Record<string, unknown>> =>
  parsed(snapshot.lines(snapshot.tables.find((t) => t.table === table)?.file ?? ""));

const copied = (sql: Sql) => count(sql, "SELECT count(*) AS n FROM export_rows");

export const exportCases: Record<string, Case> = {
  "export: every table in the record is written or left out for a stated reason": (sql, fixtures) => {
    record(sql, fixtures);
    same(recordTables(sql), Object.keys(EXPORT_TABLES).toSorted());
    for (const [table, policy] of Object.entries(EXPORT_TABLES))
      ok("file" in policy ? policy.file.startsWith("record/") : policy.excluded.length > 0, table);
    // Nothing that signs in or grants access is written.
    for (const table of ["tokens", "passkey_keys", "connections", "review_runs", "file_tokens"])
      ok("excluded" in (EXPORT_TABLES[table] ?? { file: "" }), table);
  },

  "export: starting one takes the person's passkey over the record, the key and the snapshot, once": (
    sql,
    fixtures,
  ) => {
    filled(sql, fixtures);
    const asked = requestExport(sql, BASE, KEY, human());
    ok("challenge" in asked);
    equal(asked.challenge, exportHash(BASE, KEY, asked.inventory, 0));
    // What the person sees before approving: what it holds and what it leaves out.
    same(asked.inventory.notes, {
      live: count(sql, "SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL"),
      trashed: 1,
      sensitive: count(
        sql,
        "SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL AND class = 'sensitive'",
      ),
    });
    ok(asked.inventory.notes.sensitive > 0);
    same(asked.inventory.files, { count: 2, bytes: 3000, protected: 1 });
    equal(asked.inventory.secrets, 1);
    ok(asked.inventory.excluded.some((e) => e.table === "tokens"));
    // No connection exports the record, whatever it holds.
    const connection = { id: "c1" } as unknown as NonNullable<Context["connection"]>;
    same(requestExport(sql, BASE, KEY, { ...human(), connection }), {
      status: "forbidden",
      reason: "Only you can export your record.",
    });
    // A key that isn't one, a signature for another key, or one from before an edit: nothing starts.
    ok("error" in requestExport(sql, BASE, "age1nope", human()));
    ok(
      "error" in
        requestExport(sql, BASE, OTHER_KEY, human(), { challenge: asked.challenge, signature: signature() }),
    );
    const rev = sql.all<{ id: string; rev: number }>(
      "SELECT id, rev FROM notes WHERE deletedAt IS NULL LIMIT 1",
    )[0];
    ok(rev);
    ok(
      mutate(
        sql,
        { op: "patch", noteId: rev.id, baseRev: rev.rev, ops: [{ op: "set", path: ["x"], value: 1 }] },
        human(),
      ).status === "applied",
    );
    const stale = requestExport(sql, BASE, KEY, human(), {
      challenge: asked.challenge,
      signature: signature(),
    });
    same(stale, { error: "Your record changed since you approved. Approve the export again." });
    // A secret saved meanwhile moves no note change, but it changes what was shown, so the approval is stale too.
    const shown = requestExport(sql, BASE, KEY, human());
    ok("challenge" in shown);
    ok("secret" in saveSecret(sql, new Uint8Array(32), { name: "portal.tum", value: "hunter2" }, human()));
    const moved = requestExport(sql, BASE, KEY, human());
    ok("inventory" in moved && moved.inventory.seq === shown.inventory.seq);
    same(requestExport(sql, BASE, KEY, human(), { challenge: shown.challenge, signature: signature() }), {
      error: "Your record changed since you approved. Approve the export again.",
    });
    equal(count(sql, "SELECT count(*) AS n FROM exports"), 0);
    // Signed for what the record is now, it starts, and the same signature starts nothing more.
    const now = requestExport(sql, BASE, KEY, human());
    ok("challenge" in now);
    // An agent's call landing before the signature moves nothing the person was shown: it still starts.
    sql.all("INSERT INTO audit (at, actor, tool, noteIds) VALUES (?, 'agent', 'search', '[]')", T0);
    const signed = { challenge: now.challenge, signature: signature() };
    ok("export" in requestExport(sql, BASE, KEY, human(), signed));
    ok("error" in requestExport(sql, BASE, KEY, human(), signed));
    // While one is building, another can't start.
    const again = requestExport(sql, BASE, KEY, human());
    same(again, { error: "An export is already being built. Cancel it to start another." });
    equal(count(sql, "SELECT count(*) AS n FROM approvals WHERE planHash = '" + now.challenge + "'"), 1);
  },

  "export: the snapshot holds every note, revision, file, check, question and protected item, and no credential":
    (sql, fixtures) => {
      filled(sql, fixtures);
      const { snapshot } = start(sql);
      // Counted again here, independently of the export's own counts.
      const tables = Object.fromEntries(snapshot.tables.map((t) => [t.table, t.rows]));
      equal(tables["notes"], count(sql, "SELECT count(*) AS n FROM notes"));
      equal(tables["revisions"], count(sql, "SELECT count(*) AS n FROM revisions"));
      equal(tables["changes"], count(sql, "SELECT count(*) AS n FROM changes"));
      equal(tables["files"], 2);
      equal(tables["checks"], 1);
      equal(tables["questions"], 1);
      equal(tables["secrets"], 1);
      equal(tables["schema"], count(sql, "SELECT count(*) AS n FROM schema"));
      equal(snapshot.notes, count(sql, "SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL"));
      same(
        parsed(snapshot.lines("@files")).map((f) => [f["sha256"], f["class"]]),
        [
          ["t1", "normal"],
          ["v1", "vault"],
        ],
      );
      // Sensitive notes and the trashed one are there; every revision's text too.
      ok(rows(snapshot, "notes").some((n) => n["class"] === "sensitive"));
      ok(rows(snapshot, "notes").some((n) => n["deletedAt"] !== null));
      ok(rows(snapshot, "revisions").every((r) => typeof r["raw"] === "string"));
      // No secret value, storage key, wrapped data key or passkey signature.
      same(
        rows(snapshot, "secrets").map((s) => [s["name"], s["policy"], "ciphertext" in s]),
        [["portal.fixture", "ask", false]],
      );
      ok(rows(snapshot, "files").every((f) => !("r2Key" in f)));
      ok(rows(snapshot, "meta").every((m) => m["key"] !== "dataKey" && m["key"] !== "vaultKeyId"));
      ok(rows(snapshot, "approvals").length > 0);
      ok(rows(snapshot, "approvals").every((a) => !("assertion" in a) && !("credentialId" in a)));
      for (const table of snapshot.tables)
        ok(!/wrapped-key|passkey-1/.test([...snapshot.lines(table.file)].join("\n")), table.table);
      // A file named by an export being built stays in storage through the purge until it is built.
      ok(exportHolds(sql, "blobs/base-1/v1"));
      ok(!exportHolds(sql, "blobs/base-1/elsewhere"));
    },

  "export: an edit after approval never reaches the snapshot it approved": (sql, fixtures) => {
    const ids = filled(sql, fixtures);
    const before = sql.all<{ raw: string; rev: number }>(
      "SELECT raw, rev FROM notes WHERE id = ?",
      ids.bsc,
    )[0];
    ok(before);
    const { export: started } = start(sql);
    ok(
      mutate(
        sql,
        {
          op: "patch",
          noteId: ids.bsc,
          baseRev: before.rev,
          ops: [{ op: "set", path: ["title_short"], value: "BSc" }],
        },
        human(),
      ).status === "applied",
    );
    // Read back after the edit, as the build reads it, the snapshot still holds what was approved.
    const snapshot = storedSnapshot(sql, started.id);
    ok(snapshot);
    equal(parsed(snapshot.lines("@notes")).find((n) => n["id"] === ids.bsc)?.["raw"], before.raw);
    ok(rows(snapshot, "notes").every((n) => n["id"] !== ids.bsc || n["raw"] === before.raw));
    equal(started.seq, snapshot.seq);
    ok(snapshot.seq < count(sql, "SELECT max(seq) AS n FROM changes"));
  },

  "export: built, it downloads until it expires; canceled or expired, it never does, and its copies go": (
    sql,
    fixtures,
  ) => {
    filled(sql, fixtures);
    const { export: started } = start(sql);
    // Claimed once, with a lease.
    equal(downloadableExport(sql, BASE, T0), undefined);
    const claimed = claimExport(sql, T0);
    equal(claimed?.id, started.id);
    equal(claimExport(sql, T0 + 1), undefined);
    exportProgress(sql, started.id, 1, 1000);
    same(exportState(sql).current?.progress, {
      filesDone: 1,
      filesTotal: 2,
      bytesDone: 1000,
      bytesTotal: 3000,
    });
    ok(finishExport(sql, started.id, { bytes: 4096, sha256: "ab".repeat(32) }, T0 + 10));
    same(downloadableExport(sql, BASE, T0 + 11), {
      key: `exports/${BASE}/${started.id}/archive.age`,
      bytes: 4096,
      sha256: "ab".repeat(32),
      name: "kipi-export-2026-11-15.zip.age",
    });
    same(exportState(sql).lastBackup, { at: T0, seq: started.seq });
    // Its copy of the record is gone once built; the archive stays while it can be downloaded.
    equal(copied(sql), 0);
    same(exportsToClean(sql, T0 + 11), []);
    // Expired, it can't be downloaded, and the archive goes; the last backup's date stays.
    equal(downloadableExport(sql, BASE, T0 + 10 + EXPORT_TTL_MS), undefined);
    equal(nextExportWake(sql, T0 + 13), T0 + 10 + EXPORT_TTL_MS);
    sql.all("UPDATE exports SET status = 'expired' WHERE id = ?", started.id);
    same(exportsToClean(sql, T0 + EXPORT_TTL_MS), [{ id: started.id, uploadId: null }]);
    // A cleanup that fails waits a minute, not a loop.
    retryCleanup(sql, started.id, T0 + EXPORT_TTL_MS + 60_000);
    same(exportsToClean(sql, T0 + EXPORT_TTL_MS + 1), []);
    cleanedExport(sql, started.id, T0 + EXPORT_TTL_MS + 60_000);
    same(exportsToClean(sql, T0 + EXPORT_TTL_MS + 60_000), []);
    same(exportState(sql).lastBackup, { at: T0, seq: started.seq });

    // A second one, canceled while it builds: it never finishes, and everything of it goes.
    const second = start(sql, T0 + 2 * EXPORT_TTL_MS).export;
    ok(claimExport(sql, T0 + 2 * EXPORT_TTL_MS));
    ok(copied(sql) > 0);
    same(cancelExport(sql, human(T0 + 2 * EXPORT_TTL_MS)), { canceled: true });
    equal(copied(sql), 0);
    ok(!finishExport(sql, second.id, { bytes: 1, sha256: "cd".repeat(32) }, T0 + 2 * EXPORT_TTL_MS + 1));
    equal(downloadableExport(sql, BASE, T0 + 2 * EXPORT_TTL_MS + 1), undefined);
    same(exportsToClean(sql, T0 + 2 * EXPORT_TTL_MS + 1), [{ id: second.id, uploadId: null }]);
    // A ready one canceled can't be downloaded either; a new export replaces a ready one.
    const third = start(sql, T0 + 3 * EXPORT_TTL_MS).export;
    ok(claimExport(sql, T0 + 3 * EXPORT_TTL_MS));
    ok(finishExport(sql, third.id, { bytes: 1, sha256: "ef".repeat(32) }, T0 + 3 * EXPORT_TTL_MS));
    const fourth = start(sql, T0 + 3 * EXPORT_TTL_MS + 5).export;
    equal(exportState(sql).current?.id, fourth.id);
    equal(
      sql.all<{ status: string }>("SELECT status FROM exports WHERE id = ?", third.id)[0]?.status,
      "replaced",
    );
    equal(downloadableExport(sql, BASE, T0 + 3 * EXPORT_TTL_MS + 6), undefined);
    // No connection cancels it.
    const connection = { id: "c1" } as unknown as NonNullable<Context["connection"]>;
    ok("status" in cancelExport(sql, { ...human(), connection }));
  },

  "export: an attempt cut off is taken over once its lease runs out, and fails for good after its tries": (
    sql,
    fixtures,
  ) => {
    filled(sql, fixtures);
    const { export: started } = start(sql);
    let now = T0;
    for (let attempt = 1; attempt <= EXPORT_ATTEMPTS; attempt++) {
      const claimed = claimExport(sql, now);
      equal(claimed?.attempts, attempt);
      // The record wakes when the lease runs out, to take it over.
      equal(nextExportWake(sql, now), now + EXPORT_LEASE_MS);
      now += EXPORT_LEASE_MS;
    }
    equal(claimExport(sql, now), undefined);
    const failed = exportState(sql).current;
    equal(failed?.status, "failed");
    ok(failed?.error?.includes(`after ${EXPORT_ATTEMPTS} tries`));
    equal(downloadableExport(sql, BASE, now), undefined);
    equal(copied(sql), 0);
    // And a failure keeps its reason, and gives up its copy.
    const last = start(sql, now).export;
    failExport(sql, last.id, "A file was missing from storage.", now);
    equal(exportState(sql).current?.error, "A file was missing from storage.");
    equal(copied(sql), 0);
    same(
      exportsToClean(sql, now)
        .map((c) => c.id)
        .toSorted(),
      [last.id, started.id].toSorted(),
    );
  },
};
