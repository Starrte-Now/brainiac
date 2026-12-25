import { deepStrictEqual as same, equal, match, ok } from "node:assert/strict";

import { parseNote } from "@kipi/core";

import {
  backupView,
  callTool,
  decide,
  dueJobs,
  getNote,
  getNoteByPath,
  installBackup,
  listDeleted,
  listNotes,
  migrate,
  mutate,
  PERSON,
  readBackup,
  takeBackup,
  undoRun,
} from "../src/index.ts";
import type { Backup, Sql } from "../src/index.ts";
import type { Case, Fixture } from "./cases.ts";
import { as, connection, indexed, record } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const DAY = 24 * 60 * 60_000;
const human = { actor: "human", now: T0 };
const SCAN = "a".repeat(64);
const PDF = "b".repeat(64);
const DIGEST = "e".repeat(64);
/** A new record has its own key, so it calls the same bytes something else. */
const here = (id: string) => ({
  sha256: id.replaceAll(/./g, (c) => (c === "a" ? "c" : "d")),
  r2Key: `blobs/new/${id}`,
  digest: DIGEST,
  bytes: 1000,
});
const sent = new Map([SCAN, PDF].map((id) => [id, here(id)]));
const NONE: ReadonlySet<string> = new Set();
/** A backup whose files have been read, as the zip's index has them. */
const taken = (sql: Sql, now: number): Backup => {
  const draft = takeBackup(sql, now, NONE);
  return { ...draft, files: draft.files.map((file) => ({ ...file, digest: DIGEST })) };
};

/** A record with a past: an edit, a deleted note, a checked value, two files, a password and a waiting suggestion. */
function lived(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  const ids = record(sql, fixtures);
  const edited = mutate(
    sql,
    {
      op: "patch",
      noteId: ids.role,
      baseRev: 1,
      ops: [{ op: "set", path: ["title_short"], value: "Intern" }],
    },
    { ...human, now: T0 + 1 },
  );
  ok(edited.status === "applied", JSON.stringify(edited));
  const gone = getNoteByPath(sql, "people/dr-okafor.md");
  ok(gone);
  const deleted = mutate(
    sql,
    { op: "delete", noteId: gone.id, baseRev: gone.rev },
    { ...human, now: T0 + 2 },
  );
  equal(deleted.status, "applied", JSON.stringify(deleted));
  for (const [sha256, cls, kind, path] of [
    [SCAN, "vault", "passport", "documents/files/passport.pdf"],
    [PDF, "sensitive", "transcript", "documents/files/transcript-bsc.pdf"],
  ] as const)
    sql.all(
      `INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path, name, kind, confirmedAt, checks)
       VALUES (?, 'blobs/old/x', 'application/pdf', 1000, ?, 1, ?, 'a.pdf', ?, 5, 'clean')`,
      sha256,
      cls,
      path,
      kind,
    );
  sql.all("INSERT INTO secrets (name, ciphertext, policy) VALUES ('portal.tum', X'00', 'ask')");
  const waits = callTool(
    sql,
    "create",
    { type: "Fact", path: "facts/waits.md", fields: { title: "Waits" } },
    as(connection(sql, { level: "propose" })),
  );
  ok(waits.ok, JSON.stringify(waits));
  return { ...ids, run: edited.runId, gone: gone.id };
}

const past = (sql: Sql) =>
  sql.all("SELECT noteId, rev, raw, patch, actor, runId, at FROM revisions ORDER BY noteId, rev");
const live = (sql: Sql) =>
  listNotes(sql)
    .map(({ id, path, raw, rev, class: cls }) => ({ id, path, raw, rev, class: cls }))
    .toSorted((a, b) => (a.id < b.id ? -1 : 1));

function read(text: string): Backup {
  const backup = readBackup(text);
  ok(!("error" in backup), JSON.stringify(backup));
  return backup;
}

/** Empties this record, as a new account's is, and gives what it held. Each case has one database. */
function startOver(sql: Sql) {
  const before = { notes: live(sql), past: past(sql) };
  for (const table of [
    "notes",
    "revisions",
    "files",
    "proposals",
    "changes",
    "jobs",
    "secrets",
    "schema",
    "chunks",
  ])
    sql.all(`DELETE FROM ${table}`);
  return before;
}

export const backupCases: Record<string, Case> = {
  "a backup restores every note, version, file and type as they were, and what it leaves out is named": (
    sql,
    fixtures,
  ) => {
    const { role, run, gone } = lived(sql, fixtures);
    const { empty, secrets, proposals, files } = backupView(sql);
    same([empty, secrets, proposals, files], [false, ["portal.tum"], 1, 2]);
    const types = sql.all("SELECT manifest FROM schema ORDER BY version DESC LIMIT 1");
    const text = JSON.stringify(taken(sql, T0 + DAY));
    const before = startOver(sql);

    const restored = installBackup(sql, read(text), { genuine: true, now: T0 + 2 * DAY, sent });
    same(restored, {
      notes: before.notes.length,
      versions: before.past.length,
      files: 2,
      unchecked: 0,
      secrets: ["portal.tum"],
    });
    same(live(sql), before.notes);
    same(past(sql), before.past);
    same(sql.all("SELECT manifest FROM schema ORDER BY version DESC LIMIT 1"), types);
    same(sql.all("SELECT sha256, r2Key, class, kind, confirmedAt FROM files ORDER BY sha256"), [
      {
        sha256: here(SCAN).sha256,
        r2Key: here(SCAN).r2Key,
        class: "vault",
        kind: "passport",
        confirmedAt: 5,
      },
      {
        sha256: here(PDF).sha256,
        r2Key: here(PDF).r2Key,
        class: "sensitive",
        kind: "transcript",
        confirmedAt: 5,
      },
    ]);
    same(
      listDeleted(sql, PERSON, T0 + 2 * DAY).map(({ id }) => id),
      [gone],
    );
    equal(dueJobs(sql, T0 + 2 * DAY).filter(({ kind }) => kind === "index").length, before.notes.length);

    // It works as a record from here: search finds it, and an edit made before the backup can still be undone.
    indexed(sql);
    const found = callTool(sql, "search", { text: "telemetry dashboard" }, as(connection(sql)));
    ok(found.ok && JSON.stringify(found.value).includes(role), JSON.stringify(found));
    const undone = undoRun(sql, run, { actor: "human", now: T0 + 2 * DAY + 1 });
    ok(!("issues" in undone), JSON.stringify(undone));
    equal(parseNote(getNote(sql, role)?.raw ?? "").data["title_short"], "SWE intern");
  },

  "a backup nobody can vouch for loses its checks and opens no file, and keeps every word": (
    sql,
    fixtures,
  ) => {
    lived(sql, fixtures);
    const checked = listNotes(sql).filter(({ raw }) => /^verified:/m.test(raw)).length;
    ok(checked > 0);
    const backup = taken(sql, T0 + DAY);
    const loosened = {
      ...backup,
      notes: backup.notes.map((note) => ({ ...note, class: "normal" as const })),
      files: backup.files.map((file) => ({ ...file, class: "normal" as const, checks: "clean" as const })),
    };
    const before = startOver(sql);
    const restored = installBackup(sql, read(JSON.stringify(loosened)), {
      genuine: false,
      now: T0 + DAY,
      sent,
    });
    ok("unchecked" in restored);
    equal(restored.unchecked, checked);
    same(
      live(sql).map(({ raw }) => raw),
      before.notes.map(({ raw }) => raw.replace(/^verified: .*\n/m, "")),
    );
    ok(!JSON.stringify(past(sql)).includes("verified:"));
    same(sql.all("SELECT DISTINCT class, kind, confirmedAt FROM files"), [
      { class: "unclassified", kind: null, confirmedAt: null },
    ]);
    same([...new Set(listNotes(sql).map((note) => note.class))], ["sensitive"]);
    same(sql.all("SELECT DISTINCT uploadedBy, openedBy FROM files"), [
      { uploadedBy: "connection:restored", openedBy: null },
    ]);
  },

  "a note goes on citing its file by the id the new record gives it, and a file that didn't arrive stops it all":
    (sql, fixtures) => {
      lived(sql, fixtures);
      const id = "01M6A6FT00TTWJ9B75727G2EWP";
      const raw = `---\nid: ${id}\ntype: Fact\ntitle: Grade\n---\nFrom file:${PDF}#p2.\n`;
      equal(
        mutate(sql, { op: "create", path: "facts/grade.md", raw, class: "normal" }, human).status,
        "applied",
      );
      const backup = taken(sql, T0);
      startOver(sql);
      const short = installBackup(sql, backup, {
        genuine: true,
        now: T0,
        sent: new Map([[SCAN, here(SCAN)]]),
      });
      ok("error" in short);
      match(short.error, /didn't arrive/);
      const swapped = new Map([...sent, [PDF, { ...here(PDF), digest: "f".repeat(64) }]]);
      const other = installBackup(sql, backup, { genuine: true, now: T0, sent: swapped });
      ok("error" in other);
      match(other.error, /transcript-bsc\.pdf isn't the file/);
      const smaller = { ...backup, files: backup.files.map((file) => ({ ...file, bytes: 1 })) };
      ok("error" in installBackup(sql, smaller, { genuine: true, now: T0, sent }));
      equal(backupView(sql).empty, true);
      installBackup(sql, backup, { genuine: true, now: T0, sent });
      ok(getNote(sql, id)?.raw.includes(`file:${here(PDF).sha256}#p2`));
    },

  "a backup goes only into an empty record, all of it or none": (sql, fixtures) => {
    lived(sql, fixtures);
    const backup = taken(sql, T0);
    const options = { genuine: true, now: T0, sent };
    const refused = installBackup(sql, backup, options);
    ok("error" in refused);
    match(refused.error, /isn't empty/);
    startOver(sql);
    migrate(sql);
    const [first] = backup.files;
    ok(first);
    let threw = false;
    try {
      installBackup(sql, { ...backup, files: [first, first] }, options);
    } catch {
      threw = true;
    }
    ok(threw);
    equal(backupView(sql).empty, true);
    equal(sql.all("SELECT 1 FROM revisions").length, 0);
  },

  "a damaged or newer backup is refused by name before anything is written": (sql, fixtures) => {
    lived(sql, fixtures);
    const backup = taken(sql, T0);
    const [note, other] = backup.notes;
    const [version] = backup.versions;
    ok(note && other && version);
    const why = (changed: object) => {
      const answer = readBackup(JSON.stringify({ ...backup, ...changed }));
      ok("error" in answer, JSON.stringify(changed).slice(0, 200));
      return answer.error;
    };
    match(why({ format: 2 }), /newer Kipi/);
    match(why({ notes: "x" }), /isn't one Kipi wrote/);
    match(why({ notes: [note, note] }), /id is wrong/);
    match(why({ notes: [{ ...note, raw: other.raw }] }), /isn't the note/);
    match(why({ notes: [{ ...note, path: "../../etc/passwd.md" }] }), /can't be read|isn't a path/);
    match(
      why({ notes: [note, { ...other, path: note.path.toUpperCase() }], versions: [] }),
      /two notes are at/,
    );
    const [file] = backup.files;
    ok(file);
    for (const path of ["../../etc/passwd", "/etc/passwd", "a//b.pdf", String.raw`a\b.pdf`, "cafe\u0301.pdf"])
      match(why({ files: [{ ...file, path }] }), /isn't a path a file can have/);
    match(why({ versions: [version, version] }), /history/);
    match(why({ versions: [{ ...version, rev: 99 }] }), /history/);
    match(why({ types: "types: [" }), /types/);
    const cut = readBackup(JSON.stringify(backup).slice(0, -20));
    ok("error" in cut);
    match(cut.error, /damaged/);
  },

  "a suggestion that waited isn't accepted by a restore": (sql, fixtures) => {
    lived(sql, fixtures);
    const text = JSON.stringify(taken(sql, T0));
    ok(!text.includes("facts/waits.md"));
    startOver(sql);
    installBackup(sql, read(text), { genuine: true, now: T0, sent });
    equal(getNoteByPath(sql, "facts/waits.md"), undefined);
    equal(decide(sql, "none", "accept", human).status, "invalid");
  },
};
