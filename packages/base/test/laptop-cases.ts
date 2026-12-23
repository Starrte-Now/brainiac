import { MIGRATIONS } from "../src/schema.ts";
import { lockIdentityFiles } from "../src/vault.ts";
import { deepStrictEqual as same, equal, notEqual, ok } from "node:assert/strict";

import {
  classifyFile,
  chunkFile,
  connect,
  dataKey,
  getConnection,
  getFile,
  getNote,
  laptopFiles,
  laptopFilesDigest,
  laptopFileText,
  migrate,
  mutate,
  putFileChunks,
  readText,
  recordUpload,
  restrict,
  savingInFolder,
  SCHEMA_VERSION,
  sealFile,
} from "../src/index.ts";
import type { Connection, Context, Sql } from "../src/index.ts";
import { PIPELINE } from "../src/pages.ts";
import type { Case } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human: Context = { actor: "human", now: T0 };
const TRANSCRIPT = "Northvale University\nCGPA 3.82 on a scale of 4\n";
const LETTER = "Nadia Karim joined our lab in 2025.\n";
const STATEMENT = "Monthly statement\nIBAN: DE89 3704 0044 0532 0130 00\n";

function record(sql: Sql) {
  migrate(sql);
  const key = dataKey(sql, { current: "the stage's vault key", previous: undefined });
  const upload = (text: string, ctx: Context, kind?: string, mime = "text/plain") => {
    const bytes = Buffer.from(text);
    const { sha256 } = sealFile(key, bytes);
    const file = { sha256, r2Key: sha256, mime, bytes: bytes.length, text: readText(bytes, mime) };
    const result = recordUpload(sql, key, { ...file, ...(kind && { kind }) }, ctx);
    ok("file" in result, JSON.stringify(result));
    return { sha256, sidecar: result.sidecar ?? "" };
  };
  return upload;
}

function laptop(sql: Sql, sensitive: boolean): Connection {
  const { id } = connect(sql, { kind: "cli" }, T0);
  sql.all("UPDATE connections SET sensitive = ? WHERE id = ?", sensitive ? 1 : 0, id);
  return now(sql, id);
}

function now(sql: Sql, id: string): Connection {
  const connection = getConnection(sql, id);
  ok(connection);
  return connection;
}

const ids = (sql: Sql, connection: Connection, keepsSensitive = true) =>
  laptopFiles(sql, connection, keepsSensitive).map((file) => file.id);

export const laptopCases: Record<string, Case> = {
  "a laptop may keep only cleared files, and a sensitive one only with the grant and the device's setting": (
    sql,
  ) => {
    const upload = record(sql);
    const vault = [upload(STATEMENT, human, "transcript"), upload(TRANSCRIPT, human, "passport")];
    const unconfirmed = upload("Not said what it is yet.\n", human);
    const suggested = upload(
      "An agent's word for it.\n",
      { ...human, connection: laptop(sql, true) },
      "letter",
    );
    const photo = upload("not text", human, "letter", "image/jpeg");
    const pdf = upload("%PDF-1.7 a transcript", human, "transcript", "application/pdf");
    const sensitive = upload("Second semester\nCGPA 3.9\n", human, "transcript");
    const normal = upload(LETTER, human, "letter");
    for (const { sha256, sidecar } of [normal]) {
      sql.all("UPDATE files SET class = 'normal' WHERE sha256 = ?", sha256);
      sql.all("UPDATE notes SET class = 'normal' WHERE id = ?", sidecar);
    }
    for (const { sha256 } of [...vault, unconfirmed, suggested, photo, pdf])
      ok(["vault", "unclassified"].includes(getFile(sql, sha256)?.class ?? ""), sha256);

    const [granted, plain] = [laptop(sql, true), laptop(sql, false)];
    same(ids(sql, granted), [normal.sha256, sensitive.sha256], "newest first");
    for (const [connection, keeps] of [
      [granted, false],
      [plain, true],
      [plain, false],
    ] as const)
      same(ids(sql, connection, keeps), [normal.sha256]);
    const [file] = laptopFiles(sql, granted, true);
    same(file, {
      id: normal.sha256,
      path: getFile(sql, normal.sha256)?.path,
      bytes: LETTER.length,
      class: "normal",
    });
  },

  "a laptop gets a file's text only while it may keep the file, and hears when it is first read": (sql) => {
    const upload = record(sql);
    const { sha256: id } = upload(TRANSCRIPT, human, "transcript");
    const [granted, plain] = [laptop(sql, true), laptop(sql, false)];
    const text = (connection: Connection, keeps = true) => laptopFileText(sql, connection, keeps, id);
    equal(laptopFiles(sql, granted, true)[0]?.text, undefined, "not read yet");
    equal(text(granted), undefined);
    const unread = laptopFilesDigest(sql, granted);
    const pages = chunkFile({ sha256: id, kind: "transcript" }, ["Northvale", " ", "CGPA 3.82"]);
    putFileChunks(
      sql,
      id,
      0,
      pages.map((page) => ({ ...page, family: "sensitive" as const })),
    );
    sql.all("UPDATE files SET pipelineVersion = ? WHERE sha256 = ?", PIPELINE, id);
    notEqual(laptopFilesDigest(sql, granted), unread);
    const reading = getFile(sql, id)?.reading ?? "";
    same(laptopFiles(sql, granted, true)[0]?.text, { reading, mime: "text/plain", kind: "transcript" });
    same(text(granted), {
      reading,
      pages: [
        { page: 1, text: "Northvale" },
        { page: 3, text: "CGPA 3.82" },
      ],
    });
    const [first, before] = [laptopFilesDigest(sql, granted), reading];
    putFileChunks(sql, id, 0, [{ ...pages[0]!, family: "sensitive", text: "Southvale" }]);
    notEqual(
      getFile(sql, id)?.reading,
      before,
      "read again by the same pipeline, and it says something else",
    );
    notEqual(laptopFilesDigest(sql, granted), first);
    equal(text(granted, false), undefined, "the device keeps no sensitive files");
    equal(text(plain), undefined, "the connection may not see them");
    classifyFile(sql, id, "passport", human);
    equal(text(granted), undefined, "called a passport since");
  },

  "a file read before readings were told apart gives a laptop its text, and one never read gives none": (
    sql,
  ) => {
    const before = MIGRATIONS.findIndex((steps) =>
      steps.some((step) => typeof step === "string" && step.includes("ADD COLUMN reading")),
    );
    migrate(sql, { to: before });
    const [read, unread] = ["5".repeat(64), "6".repeat(64)];
    for (const id of [read, unread])
      sql.all(
        "INSERT INTO files (sha256, r2Key, mime, bytes, encrypted, pipelineVersion) VALUES (?, ?, 'text/plain', 1, 1, 3)",
        id,
        id,
      );
    sql.all(
      "INSERT INTO chunks (noteId, rev, family, fileSha, page, header, text) VALUES (?, 0, 'sensitive', ?, 1, '', 'x')",
      `file:${read}`,
      read,
    );
    same(migrate(sql), { from: before, to: SCHEMA_VERSION });
    same([getFile(sql, read)?.reading, getFile(sql, unread)?.reading], ["before 3", null]);
  },

  "a file already called an ID in other words goes into the vault, and its text leaves search": (sql) => {
    migrate(sql, { to: MIGRATIONS.findIndex((steps) => steps.includes(lockIdentityFiles)) });
    const [card, transcript] = ["7".repeat(64), "8".repeat(64)];
    for (const [id, kind] of [
      [card, "id-card"],
      [transcript, "transcript"],
    ] as const) {
      sql.all(
        "INSERT INTO files (sha256, r2Key, mime, bytes, encrypted, class, kind, confirmedAt) VALUES (?, ?, 'text/plain', 1, 1, 'sensitive', ?, 1)",
        id,
        id,
        kind,
      );
      sql.all(
        "INSERT INTO chunks (noteId, rev, family, fileSha, page, header, text) VALUES (?, 0, 'sensitive', ?, 1, '', 'x')",
        `file:${id}`,
        id,
      );
    }
    migrate(sql);
    same([getFile(sql, card)?.class, getFile(sql, transcript)?.class], ["vault", "sensitive"]);
    same(sql.all("SELECT fileSha FROM chunks"), [{ fileSha: transcript }]);
  },

  "a cleared class alone gives a laptop nothing until the checks have run and the person has confirmed": (
    sql,
  ) => {
    const upload = record(sql);
    const connection = laptop(sql, true);
    const pdf = upload("%PDF-1.7 a transcript", human, "transcript", "application/pdf");
    const set = (columns: string) => sql.all(`UPDATE files SET ${columns} WHERE sha256 = ?`, pdf.sha256);
    const read = `class = 'sensitive', checks = 'clean', confirmedAt = 1, pipelineVersion = ${PIPELINE}`;
    set(read);
    same(ids(sql, connection), [pdf.sha256]);
    for (const undone of [
      "confirmedAt = NULL",
      "checks = 'unreadable'",
      "checks = 'found'",
      `pipelineVersion = ${PIPELINE - 1}`,
      "class = 'unclassified', textRead = 2",
      "deletedBy = 'a note'",
      "path = NULL",
    ]) {
      set(undone);
      same(ids(sql, connection), [], undone);
      set(`${read}, textRead = 0, deletedBy = NULL, path = 'unorganized/files/a.pdf'`);
      sql.all(
        "UPDATE notes SET path = 'unorganized/a.md', raw = replace(raw, 'x', 'x') WHERE id = ?",
        pdf.sidecar,
      );
      sql.all("UPDATE notes SET fm = json_set(fm, '$.file', 'files/a.pdf') WHERE id = ?", pdf.sidecar);
      same(ids(sql, connection), [pdf.sha256], `after ${undone}`);
    }
  },

  "a laptop loses a file with its reclassifying, its note, its place in the selection or its grant": (
    sql,
  ) => {
    const upload = record(sql);
    const { id } = laptop(sql, true);
    const [a, b, c] = [TRANSCRIPT, LETTER, "Essay\n"].map((text) => upload(text, human, "other"));
    ok(a && b && c);
    same(ids(sql, now(sql, id)), [c.sha256, b.sha256, a.sha256]);
    classifyFile(sql, a.sha256, "passport", human);
    same(ids(sql, now(sql, id)), [c.sha256, b.sha256]);
    equal(
      mutate(sql, { op: "delete", noteId: b.sidecar, baseRev: getNote(sql, b.sidecar)?.rev ?? 0 }, human)
        .status,
      "applied",
    );
    same(ids(sql, now(sql, id)), [c.sha256]);

    const selection = { notes: [c.sidecar], folders: [], types: [] };
    restrict(sql, id, { selection });
    same(ids(sql, now(sql, id)), [c.sha256]);
    // A selected note of another type that names the file gives nothing: only its Document note does.
    sql.all("UPDATE notes SET fm = json_set(fm, '$.type', 'Letter') WHERE id = ?", c.sidecar);
    same(ids(sql, now(sql, id)), []);
    sql.all("UPDATE notes SET fm = json_set(fm, '$.type', 'Document') WHERE id = ?", c.sidecar);
    restrict(sql, id, { selection: { ...selection, notes: [] } });
    same(ids(sql, now(sql, id)), []);

    const other = laptop(sql, true);
    same(ids(sql, other), [c.sha256]);
    restrict(sql, other.id, { sensitive: false });
    same(ids(sql, now(sql, other.id)), []);
  },

  "what a laptop is told changes only with what it may keep": (sql) => {
    const upload = record(sql);
    const [granted, plain] = [laptop(sql, true), laptop(sql, false)];
    const told = () => [laptopFilesDigest(sql, granted), laptopFilesDigest(sql, plain)] as const;
    const before = told();
    const { sha256 } = upload(TRANSCRIPT, human);
    upload(STATEMENT, human, "transcript");
    same(told(), before, "an upload it may not have says nothing");
    classifyFile(sql, sha256, "transcript", human);
    notEqual(told()[0], before[0]);
    equal(told()[1], before[1], "nor does a sensitive one, without the grant");
  },

  "a file saved in a laptop's folder lands unclassified with its note, never as a proposal, and never from a read connection":
    (sql) => {
      const upload = record(sql);
      const connection = laptop(sql, false);
      const ctx = { ...human, actor: `connection:${connection.id}`, connection: savingInFolder(connection) };
      const { sha256 } = upload(TRANSCRIPT, ctx);
      const file = getFile(sql, sha256);
      same([file?.class, file?.confirmedAt, file?.uploadedBy], ["unclassified", null, ctx.actor]);
      same(sql.all("SELECT type, class FROM notes WHERE deletedAt IS NULL"), [
        { type: "Document", class: "sensitive" },
      ]);
      same(sql.all("SELECT id FROM proposals"), []);
      same(ids(sql, connection), []);
      upload(TRANSCRIPT, ctx);
      equal(sql.all("SELECT 1 FROM files").length, 1, "the same bytes again are the same file");
      restrict(sql, connection.id, { level: "read" });
      equal(savingInFolder(now(sql, connection.id)).level, "read");
    },
};
