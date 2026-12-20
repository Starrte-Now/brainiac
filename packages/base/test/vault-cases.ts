// Conformance cases for the vault (contract §5): every upload starts unclassified and agent-invisible, is
// cleared only by clean checks plus the person's confirmation, and a passport's number goes to the vault.
// cases.ts runs them on both engines; apps/worker/test/vault.test.ts runs the DO's sealing and R2 half.
import { deepStrictEqual as same, equal, notEqual, ok, throws } from "node:assert/strict";

import { parseNote, resolveFile, ulid } from "@kipi/core";
import fc from "fast-check";

import {
  blobGone,
  blobsDue,
  callTool,
  changesSince,
  classifyFile,
  connect,
  dataKey,
  decide,
  enqueue,
  fileOwner,
  getFile,
  getNote,
  grant,
  listDeleted,
  listFiles,
  kindHash,
  migrate,
  mintFileToken,
  mutate,
  putChunks,
  readText,
  retryBlob,
  recordUpload,
  restrict,
  rewrapDataKey,
  PERSON,
  purge,
  photoFor,
  showable,
  saveSecret,
  sealFile,
  shareFile,
  shareHash,
  SCHEMA_VERSION,
  takeFileToken,
  TOMBSTONE_MS,
  undoRun,
  unseal,
  unused,
  vaultKeyId,
  withdraw,
} from "../src/index.ts";
import type { Classified, Connection, Context, Signature, Sql, Uploaded } from "../src/index.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const DAY = 24 * 60 * 60_000;
const human: Context = { actor: "human", now: T0 };
const via = (connection: Connection): Context => ({
  actor: `connection:${connection.id}`,
  connection,
  now: T0,
});

// The fixture student's passport, issued by ICAO's specimen state Utopia (UTO): nobody real.
const PASSPORT = [
  "PASSPORT / PASSEPORT",
  "P<UTOKARIM<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<",
  "XK12345679UTO0103141F3105043<<<<<<<<<<<<<<04",
  "",
].join("\n");
/** ICAO 9303's check digit: each character's value times 7, 3, 1 in turn, summed, modulo 10. */
const checkDigit = (text: string) =>
  [...text].reduce((sum, char, i) => {
    const value = char === "<" ? 0 : /\d/.test(char) ? Number(char) : char.charCodeAt(0) - 55;
    return sum + value * (i % 3 === 0 ? 7 : i % 3 === 1 ? 3 : 1);
  }, 0) % 10;

/**
 * The fixture student's `n`th passport: another document number and another expiry day, its check digits
 * recomputed. The record tells one passport from another by issuer and expiry; 0 is the fixture's own.
 */
function passportOf(n: number): string {
  const number = `XK${String(1234567 + n).padStart(7, "0")}`;
  const day = new Date(Date.UTC(2031, 4, 4 + n)).toISOString().slice(2, 10).replaceAll("-", "");
  const [born, personal] = ["0103141", `${"<".repeat(14)}0`];
  const [numbered, expires] = [`${number}${checkDigit(number)}`, `${day}${checkDigit(day)}`];
  const line = `${numbered}UTO${born}F${expires}${personal}`;
  return PASSPORT.replace(/^XK.*$/m, `${line}${checkDigit(`${numbered}${born}${expires}${personal}`)}`);
}

const TRANSCRIPT = "Northvale University\nStudent ID: 2019331001\nCGPA 3.82 on a scale of 4\n";
const STATEMENT = "Monthly statement\nIBAN: DE89 3704 0044 0532 0130 00\n";

/** The stage's vault keys outside a rotation: one. */
const only = (current: string) => ({ current, previous: undefined });
/** The id of the vault key the record's data key is wrapped by. */
const wrappedBy = (sql: Sql) =>
  sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'vaultKeyId'")[0]?.value;

let signatures = 0;
const signed = (): Signature => ({ credentialId: "passkey-1", counter: ++signatures, assertion: "{}" });

function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  const manifest = fixtures.find((f) => f.path === "okf-base.yaml");
  ok(manifest);
  sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", manifest.raw);
  return dataKey(sql, { current: "the stage's vault key", previous: undefined });
}

function connectionFor(sql: Sql, grants: Partial<Pick<Connection, "level" | "sensitive">> = {}) {
  const made = connect(sql, { kind: "cli" }, T0);
  if (Object.keys(grants).length === 0) return made;
  const result = grant(sql, { ...made, connectionId: made.id, ...grants }, signed());
  ok("connection" in result, JSON.stringify(result));
  return result.connection;
}

function upload(
  sql: Sql,
  key: Uint8Array,
  content: string | Uint8Array,
  ctx: Context,
  kind?: string,
  name?: string,
) {
  const bytes = typeof content === "string" ? Buffer.from(content) : content;
  const { sha256 } = sealFile(key, bytes);
  const result = recordUpload(
    sql,
    key,
    {
      sha256,
      r2Key: `blobs/test/${sha256}`,
      mime: "text/plain",
      bytes: bytes.length,
      text: readText(bytes, "text/plain"),
      ...(kind && { kind }),
      ...(name && { name }),
    },
    ctx,
  );
  return { sha256, result };
}

// The fixture student's own name for her transcript, with her student id in it.
const FILENAME = "Nadia_Karim_transcript_2019331001.txt";

/** The live Document notes whose `file:` names the file at `path`. */
const sidecarsOf = (sql: Sql, path: string | null | undefined) =>
  sql
    .all<{ id: string; path: string; raw: string }>(
      "SELECT id, path, raw FROM notes WHERE deletedAt IS NULL AND type = 'Document'",
    )
    .filter((note) => {
      const file = parseNote(note.raw).data["file"];
      return typeof file === "string" && resolveFile(note.path, file) === path;
    });

const plain = (text: string, mime = "text/plain") => readText(Buffer.from(text), mime);

const fileOf = (result: Uploaded | Classified) => {
  ok("file" in result && result.file, JSON.stringify(result));
  return result.file;
};
const classOf = (sql: Sql, sha256: string) => getFile(sql, sha256)?.class;

/** A photo as the DO records it, its text as the checks got it (from OCR, in the record). */
function uploadPhoto(sql: Sql, key: Uint8Array, content: string, text: string | undefined, ctx: Context) {
  const bytes = Buffer.from(`\u00ff\u00d8\u00ff${content}`, "latin1");
  const { sha256 } = sealFile(key, bytes);
  const photo = { sha256, r2Key: `blobs/test/${sha256}`, mime: "image/jpeg", bytes: bytes.length, text };
  const result = recordUpload(sql, key, photo, ctx);
  ok("sidecar" in result && result.sidecar, JSON.stringify(result));
  return { sha256, sidecar: result.sidecar };
}

const photosOf = (sql: Sql, ctx: Context, args: object = {}) => {
  const answer = callTool(sql, "photos", args, ctx);
  ok(answer.ok, JSON.stringify(answer));
  return answer;
};

export const vaultCases: Record<string, Case> = {
  "an upload starts unclassified, and an agent's kind is only a suggestion": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const agent = connectionFor(sql, { sensitive: true });
    const { sha256, result } = upload(sql, key, TRANSCRIPT, via(agent), "transcript");
    // The agent gets the summary: no size, type, kind or text.
    same(fileOf(result), {
      sha256,
      class: "unclassified",
      summary: "Unclassified document, waiting for you.",
    });
    same(getFile(sql, sha256)?.kind, "transcript");
    equal(getFile(sql, sha256)?.confirmedAt, null);
    // Nor can it confirm the kind itself.
    equal((classifyFile(sql, sha256, "transcript", via(agent)) as { status: string }).status, "forbidden");
    equal(classOf(sql, sha256), "unclassified");
  },

  "an upload gets a place in the record and a sidecar note there, named for neither its filename nor its text":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const { sha256, result } = upload(sql, key, TRANSCRIPT, human, undefined, FILENAME);
      const path = `unorganized/files/upload-2026-11-15-${sha256.slice(0, 12)}.txt`;
      const file = fileOf(result);
      ok("name" in file);
      // The person sees their own name for it, and where it sits.
      same([file.name, file.path], [FILENAME, path]);
      ok("sidecar" in result && result.sidecar);
      const note = getNote(sql, result.sidecar);
      same(
        [note?.path, note?.class, note?.type],
        [`unorganized/upload-2026-11-15-${sha256.slice(0, 12)}.md`, "sensitive", "Document"],
      );
      // Its `file:` resolves to the file's path, as it does on a laptop copy.
      same(
        sidecarsOf(sql, path).map((n) => n.id),
        [result.sidecar],
      );
      // Nothing of the filename, or what the file says, is in the note: no kind until the person says what it is.
      ok(note && !note.raw.includes("Nadia") && !note.raw.includes("2019331001"), note?.raw);
      equal(parseNote(note?.raw ?? "").data["kind"], undefined);
      // Its extension comes from its type alone: a filename the uploader made up names nothing.
      const odd = upload(sql, key, "Scan, page 2\n", human, undefined, "scan.A1234567");
      equal(
        getFile(sql, odd.sha256)?.path,
        `unorganized/files/upload-2026-11-15-${odd.sha256.slice(0, 12)}.txt`,
      );
    },

  "an agent sees an unclassified upload's sidecar, never its filename": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const { sha256, result } = upload(sql, key, TRANSCRIPT, human, undefined, FILENAME);
    ok("sidecar" in result && result.sidecar);
    const agent = connectionFor(sql, { sensitive: true });
    const ctx = via(agent);
    const answer = callTool(sql, "get", { ids: [result.sidecar] }, ctx);
    ok(answer.ok, JSON.stringify(answer));
    const seen = JSON.stringify(answer.value);
    ok(seen.includes("Uploaded document") && !seen.includes(FILENAME) && !seen.includes("2019331001"), seen);
    // The file itself is the summary only, and stays nameless to agents once cleared.
    same(listFiles(sql, agent), [
      { sha256, class: "unclassified", summary: "Unclassified document, waiting for you." },
    ]);
    classifyFile(sql, sha256, "transcript", human);
    ok(!JSON.stringify(listFiles(sql, agent)).includes(FILENAME));
    // An agent without the sensitive scope doesn't learn the sidecar exists.
    const floor = via(connectionFor(sql));
    const hidden = callTool(sql, "get", { ids: [result.sidecar] }, floor);
    ok(!JSON.stringify(hidden).includes("Uploaded document"), JSON.stringify(hidden));
    same(upload(sql, key, TRANSCRIPT, floor).result, { file: undefined });
  },

  "uploading a file again never makes it a second sidecar, and gives back one it lost": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const first = upload(sql, key, TRANSCRIPT, human, undefined, FILENAME);
    ok("sidecar" in first.result && first.result.sidecar);
    const again = upload(sql, key, TRANSCRIPT, human, "transcript", "another-name.txt");
    ok("sidecar" in again.result);
    equal(again.result.sidecar, first.result.sidecar);
    const path = getFile(sql, first.sha256)?.path;
    same(sidecarsOf(sql, path).length, 1);
    // The first name the person gave it stays.
    equal(getFile(sql, first.sha256)?.name, FILENAME);
    // Deleted, its sidecar comes back with the next upload, where it was.
    const note = getNote(sql, first.result.sidecar);
    ok(note);
    equal(mutate(sql, { op: "delete", noteId: note.id, baseRev: note.rev }, human).status, "applied");
    const restored = upload(sql, key, TRANSCRIPT, human);
    ok("sidecar" in restored.result && restored.result.sidecar);
    notEqual(restored.result.sidecar, note.id);
    same(
      sidecarsOf(sql, path).map((n) => [n.id, n.path]),
      [[restored.result.sidecar, note.path]],
    );
    // An upload from before files had places gets one, and its note.
    sql.all("UPDATE files SET path = NULL, name = NULL WHERE sha256 = ?", first.sha256);
    const old = getNote(sql, restored.result.sidecar);
    ok(old);
    mutate(sql, { op: "delete", noteId: old.id, baseRev: old.rev }, human);
    const placed = upload(sql, key, TRANSCRIPT, human, undefined, FILENAME);
    ok("sidecar" in placed.result && placed.result.sidecar);
    same([getFile(sql, first.sha256)?.path, getFile(sql, first.sha256)?.name], [path, FILENAME]);
  },

  "a file follows its sidecar into Recently deleted and comes back with the same bytes and path": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const { sha256, result } = upload(sql, key, TRANSCRIPT, human, "transcript", FILENAME);
    ok("sidecar" in result && result.sidecar);
    const note = getNote(sql, result.sidecar);
    const file = getFile(sql, sha256);
    ok(note && file);
    const token = () =>
      mintFileToken(sql, "a", sha256, human, { origin: "https://kipi.test", passkey: true });
    const minted = token();
    ok("token" in minted);
    equal(mutate(sql, { op: "delete", noteId: note.id, baseRev: note.rev }, human).status, "applied");
    same(listFiles(sql, undefined), []);
    same(token(), { error: "No such file." });
    equal(takeFileToken(sql, minted.token, T0), undefined);
    const [deleted] = listDeleted(sql, PERSON, T0);
    ok(deleted);
    same(
      [deleted.id, deleted.path, deleted.file, deleted.expiresAt],
      [note.id, note.path, FILENAME, T0 + TOMBSTONE_MS],
    );
    const agent = connectionFor(sql, { sensitive: true });
    const visible = callTool(sql, "query", { type: "Deleted" }, via(agent));
    ok(visible.ok);
    same(visible.value, {
      rows: [
        {
          id: note.id,
          fields: {
            title: note.title,
            path: note.path,
            rev: deleted.rev,
            type: "Document",
            deleted_at: new Date(T0).toISOString(),
          },
        },
      ],
      next: null,
    });
    same(callTool(sql, "query", { type: "Deleted" }, via(connectionFor(sql))), {
      ok: true,
      value: { rows: [], next: null },
    });

    equal(
      mutate(sql, { op: "put", noteId: note.id, baseRev: deleted.rev, raw: note.raw }, human).status,
      "applied",
    );
    same(listDeleted(sql, PERSON, T0), []);
    same(
      listFiles(sql, undefined).map((item) => item.sha256),
      [sha256],
    );
    same(getFile(sql, sha256), file);

    const removed = mutate(sql, { op: "delete", noteId: note.id, baseRev: deleted.rev + 1 }, human);
    ok(removed.status === "applied");
    const occupant = ulid(T0);
    equal(
      mutate(
        sql,
        {
          op: "create",
          path: note.path,
          class: "normal",
          raw: `---\nid: ${occupant}\ntype: Document\ntitle: New occupant\n---\n`,
        },
        human,
      ).status,
      "applied",
    );
    const renamed = mutate(
      sql,
      {
        op: "put",
        noteId: note.id,
        baseRev: removed.rev,
        raw: note.raw,
        path: note.path.replace(/\.md$/, "-restored.md"),
      },
      human,
    );
    ok(renamed.status === "applied");
    equal(undoRun(sql, renamed.runId, human).status, "applied");
    equal(getNote(sql, occupant)?.deletedAt, null);
    same(listFiles(sql, undefined), []);
    same(listDeleted(sql, PERSON, T0 + TOMBSTONE_MS), []);
    purge(sql, T0 + TOMBSTONE_MS);
    same(listFiles(sql, undefined), []);
    // Nothing can restore it now, so it goes too, and its blob waits for the alarm to delete it.
    equal(getFile(sql, sha256), undefined);
    same(blobsDue(sql, T0 + TOMBSTONE_MS), [{ r2Key: file.r2Key, sha256 }]);
  },

  "a file goes 30 days after the last note that could bring it back, with its text, and never while one can":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const { sha256, result } = upload(sql, key, TRANSCRIPT, human, "transcript");
      ok("sidecar" in result && result.sidecar);
      const owner = fileOwner(sha256);
      // Its pages as an extraction indexes them, and a job still waiting on it.
      putChunks(sql, owner, 1, [
        {
          family: "sensitive",
          fileSha: sha256,
          page: 1,
          header: "Transcript",
          text: "CGPA 3.82",
          vector: new Uint8Array(4),
        },
      ]);
      enqueue(sql, "file", owner, 1);
      const fileRows = () =>
        [
          sql.all("SELECT 1 FROM chunks WHERE noteId = ?", owner).length,
          sql.all("SELECT 1 FROM vectors").length,
          sql.all("SELECT 1 FROM jobs WHERE noteId = ?", owner).length,
        ] as const;
      same(fileRows(), [1, 1, 1]);
      const first = getNote(sql, result.sidecar);
      ok(first);
      equal(mutate(sql, { op: "delete", noteId: first.id, baseRev: first.rev }, human).status, "applied");
      // Uploaded again a day later, then deleted again: the newer tombstone can still restore it.
      const later = { ...human, now: T0 + DAY };
      const again = upload(sql, key, TRANSCRIPT, later);
      ok("sidecar" in again.result && again.result.sidecar);
      const second = getNote(sql, again.result.sidecar);
      ok(second);
      equal(mutate(sql, { op: "delete", noteId: second.id, baseRev: second.rev }, later).status, "applied");
      purge(sql, T0 + TOMBSTONE_MS);
      equal(getNote(sql, first.id), undefined);
      ok(getFile(sql, sha256));
      same(fileRows(), [1, 1, 1]);
      same(blobsDue(sql, T0 + TOMBSTONE_MS), []);
      // And it brings it back, text and all.
      const restored = mutate(
        sql,
        { op: "put", noteId: second.id, baseRev: second.rev + 1, raw: second.raw },
        later,
      );
      equal(restored.status, "applied", JSON.stringify(restored));
      same(
        listFiles(sql, undefined).map((item) => item.sha256),
        [sha256],
      );
      const back = getNote(sql, second.id);
      ok(back);
      equal(mutate(sql, { op: "delete", noteId: second.id, baseRev: back.rev }, later).status, "applied");
      // Once that one's 30 days are up too, the file and everything read from it go, and its blob is reported.
      purge(sql, T0 + DAY + TOMBSTONE_MS - 1);
      ok(getFile(sql, sha256));
      purge(sql, T0 + DAY + TOMBSTONE_MS);
      equal(getFile(sql, sha256), undefined);
      same(fileRows(), [0, 0, 0]);
      same(blobsDue(sql, T0 + DAY + TOMBSTONE_MS), [{ r2Key: `blobs/test/${sha256}`, sha256 }]);
      // A failed delete waits a minute; a done one is gone from the outbox.
      retryBlob(sql, `blobs/test/${sha256}`, T0 + DAY + TOMBSTONE_MS + 60_000);
      same(blobsDue(sql, T0 + DAY + TOMBSTONE_MS), []);
      blobGone(sql, `blobs/test/${sha256}`);
      same(blobsDue(sql, Infinity), []);
      // The same bytes uploaded after the purge are a new file, with a sidecar of their own.
      const fresh = upload(sql, key, TRANSCRIPT, { ...human, now: T0 + DAY + TOMBSTONE_MS });
      ok("sidecar" in fresh.result && fresh.result.sidecar);
      equal(getFile(sql, sha256)?.deletedBy, null);
    },

  "an agent's re-upload of a deleted file waits for the person: accepted it brings the file back, rejected it goes":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const agent = connectionFor(sql);
      const hideAndReupload = (content: string) => {
        const { sha256, result } = upload(sql, key, content, human);
        ok("sidecar" in result && result.sidecar);
        const sidecar = getNote(sql, result.sidecar);
        ok(sidecar);
        equal(
          mutate(sql, { op: "delete", noteId: sidecar.id, baseRev: sidecar.rev }, human).status,
          "applied",
        );
        const open = () => sql.all<{ id: string }>("SELECT id FROM proposals WHERE status = 'open'");
        const before = new Set(open().map((row) => row.id));
        upload(sql, key, content, { ...via(agent), now: T0 + DAY });
        const [proposal] = open().filter((row) => !before.has(row.id));
        ok(proposal);
        // Still hidden while the person hasn't said.
        ok(getFile(sql, sha256)?.deletedBy);
        return { sha256, proposal: proposal.id };
      };
      const rejected = hideAndReupload(TRANSCRIPT);
      const accepted = hideAndReupload(STATEMENT);
      const withdrawn = hideAndReupload("Offer letter\nNorthvale University\n");
      // Past the deleted sidecar's 30 days, the waiting proposals keep them.
      purge(sql, T0 + TOMBSTONE_MS);
      ok(getFile(sql, rejected.sha256));
      ok(getFile(sql, accepted.sha256));
      equal(decide(sql, accepted.proposal, "accept", human).status, "applied");
      equal(getFile(sql, accepted.sha256)?.deletedBy, null);
      equal(decide(sql, rejected.proposal, "reject", human).status, "rejected");
      same(
        listFiles(sql, undefined).map((file) => file.sha256),
        [accepted.sha256],
      );
      // Turned down after the tombstone's 30 days, the file goes at once: no tombstone is left to wake the purge.
      equal(getFile(sql, rejected.sha256), undefined);
      ok(getFile(sql, accepted.sha256));
      // Withdrawn by its agent, the same.
      equal(withdraw(sql, withdrawn.proposal, via(agent)).status, "withdrawn");
      equal(getFile(sql, withdrawn.sha256), undefined);
      same(
        blobsDue(sql, Infinity)
          .map((blob) => blob.sha256)
          .toSorted(),
        [rejected.sha256, withdrawn.sha256].toSorted(),
      );
    },

  "a note the person writes naming a hidden file brings it back, and it outlives the old sidecar's tombstone":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const { sha256, result } = upload(sql, key, TRANSCRIPT, human);
      ok("sidecar" in result && result.sidecar);
      const sidecar = getNote(sql, result.sidecar);
      ok(sidecar);
      equal(mutate(sql, { op: "delete", noteId: sidecar.id, baseRev: sidecar.rev }, human).status, "applied");
      // Another note names the hidden file after its sidecar went.
      const raw = `---\nid: ${ulid(T0)}\ntype: Document\ntitle: Copy\nfile: ${String(parseNote(sidecar.raw).data["file"])}\n---\n`;
      equal(
        mutate(
          sql,
          { op: "create", path: sidecar.path.replace(/\.md$/, "-copy.md"), raw, class: "sensitive" },
          human,
        ).status,
        "applied",
      );
      equal(getFile(sql, sha256)?.deletedBy, null);
      purge(sql, T0 + TOMBSTONE_MS);
      ok(getFile(sql, sha256));
      same(blobsDue(sql, T0 + TOMBSTONE_MS), []);
    },

  "a migrated upload gets a sidecar, and an older deleted sidecar keeps its file hidden": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const old = upload(sql, key, TRANSCRIPT, human);
    const archived = upload(sql, key, "A different upload", human);
    const purged = upload(sql, key, "An upload whose note was purged", human);
    ok("sidecar" in purged.result && purged.result.sidecar);
    ok(
      "sidecar" in old.result &&
        old.result.sidecar &&
        "sidecar" in archived.result &&
        archived.result.sidecar,
    );
    // The oldest upload predates sidecars. The other file's note was deleted before files followed their notes.
    sql.all("DELETE FROM notes WHERE id = ?", old.result.sidecar);
    sql.all("DELETE FROM notes WHERE id = ?", purged.result.sidecar);
    sql.all("UPDATE files SET path = NULL WHERE sha256 = ?", old.sha256);
    sql.all("UPDATE notes SET deletedAt = ? WHERE id = ?", T0, archived.result.sidecar);
    sql.all("ALTER TABLE notes DROP COLUMN deletedFile");
    sql.all("ALTER TABLE files DROP COLUMN deletedBy");
    sql.all("ALTER TABLE files DROP COLUMN pageImages");
    sql.all("ALTER TABLE audit DROP COLUMN searched");
    sql.all("DROP TABLE last_searches");
    sql.all("ALTER TABLE approvals DROP COLUMN requesters");
    sql.all("ALTER TABLE connections DROP COLUMN directReads");
    sql.all("DROP INDEX audit_created");
    sql.all("ALTER TABLE audit DROP COLUMN createdNote");
    sql.all("ALTER TABLE audit DROP COLUMN successSeq");
    sql.all("DROP TABLE export_rows");
    sql.all("DROP TABLE exports");
    sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 10));
    same(migrate(sql), { from: SCHEMA_VERSION - 10, to: SCHEMA_VERSION });
    const deleted = [archived.result.sidecar];
    for (const stored of [old, purged]) {
      const file = getFile(sql, stored.sha256);
      ok(file?.path);
      const [note] = sidecarsOf(sql, file.path);
      ok(note);
      const migrated = getNote(sql, note.id);
      ok(migrated);
      equal(
        mutate(sql, { op: "delete", noteId: migrated.id, baseRev: migrated.rev }, human).status,
        "applied",
      );
      deleted.push(migrated.id);
    }
    same(listFiles(sql, undefined), []);
    same(
      listDeleted(sql, PERSON, T0)
        .map(({ id }) => id)
        .toSorted(),
      deleted.toSorted(),
    );
    equal(getFile(sql, archived.sha256)?.deletedBy, archived.result.sidecar);
  },

  "a case-insensitive sidecar keeps its file when a re-upload is moved and the old note is restored": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const { sha256, result } = upload(sql, key, TRANSCRIPT, human);
    ok("sidecar" in result && result.sidecar);
    const old = getNote(sql, result.sidecar);
    ok(old);
    const raw = old.raw.replace("file: files/", "file: FILES/");
    notEqual(raw, old.raw);
    const changed = mutate(sql, { op: "put", noteId: old.id, baseRev: old.rev, raw }, human);
    ok(changed.status === "applied");
    const deleted = mutate(sql, { op: "delete", noteId: old.id, baseRev: changed.rev }, human);
    ok(deleted.status === "applied");
    same(listFiles(sql, undefined), []);

    const again = upload(sql, key, TRANSCRIPT, human);
    ok("sidecar" in again.result && again.result.sidecar);
    const newer = getNote(sql, again.result.sidecar);
    ok(newer);
    const moved = mutate(
      sql,
      { op: "move", noteId: newer.id, baseRev: newer.rev, path: "documents/new.md" },
      human,
    );
    ok(moved.status === "applied");
    equal(mutate(sql, { op: "put", noteId: old.id, baseRev: deleted.rev, raw }, human).status, "applied");
    const restored = getNote(sql, old.id);
    ok(restored);
    equal(restored.path, old.path);
    equal(
      resolveFile(restored.path, String(parseNote(restored.raw).data["file"])),
      getFile(sql, sha256)?.path,
    );

    const root = mutate(
      sql,
      { op: "move", noteId: old.id, baseRev: restored.rev, path: "restored.md" },
      human,
    );
    ok(root.status === "applied");
    const atRoot = getNote(sql, old.id);
    ok(atRoot);
    equal(resolveFile(atRoot.path, String(parseNote(atRoot.raw).data["file"])), getFile(sql, sha256)?.path);
    const realPath = getFile(sql, sha256)?.path;
    ok(realPath);
    const unrelated = upload(
      sql,
      key,
      "An attachment at the path the rewritten link would resolve to",
      human,
    );
    const unrelatedPath = `unorganized/${realPath}`;
    sql.all("UPDATE files SET path = ? WHERE sha256 = ?", unrelatedPath, unrelated.sha256);
    equal(undoRun(sql, root.runId, human).status, "applied");
    equal(getNote(sql, old.id)?.path, old.path);
    equal(getFile(sql, unrelated.sha256)?.path, unrelatedPath);

    const movedAgain = mutate(
      sql,
      { op: "move", noteId: newer.id, baseRev: moved.rev, path: "filed/new.md" },
      human,
    );
    ok(movedAgain.status === "applied");
    const linked = getNote(sql, old.id);
    ok(linked);
    equal(resolveFile(linked.path, String(parseNote(linked.raw).data["file"])), getFile(sql, sha256)?.path);
    equal(mutate(sql, { op: "delete", noteId: newer.id, baseRev: movedAgain.rev }, human).status, "applied");
    equal(getFile(sql, sha256)?.deletedBy, null);
  },

  "the person's confirmation clears a file the checks found clean": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const { sha256 } = upload(sql, key, TRANSCRIPT, human);
    const file = fileOf(classifyFile(sql, sha256, "transcript", human));
    ok("checks" in file);
    same([file.class, file.checks, file.findings, file.confirmed], ["sensitive", "clean", [], true]);
    // Cleared files are sensitive: no scope, no file; with it, what it is but still not its contents.
    same(upload(sql, key, TRANSCRIPT, via(connectionFor(sql))).result, { file: undefined });
    same(fileOf(upload(sql, key, TRANSCRIPT, via(connectionFor(sql, { sensitive: true }))).result), {
      sha256,
      class: "sensitive",
      kind: "transcript",
      mime: "text/plain",
      bytes: TRANSCRIPT.length,
    });
  },

  "a kind chosen at upload never skips the checks": (sql, fixtures) => {
    const key = record(sql, fixtures);
    // Mislabelled: a bank statement called a certificate stays in the vault.
    const { sha256, result } = upload(sql, key, STATEMENT, human, "certificate");
    const file = fileOf(result);
    ok("checks" in file);
    same([file.class, file.checks, file.findings, file.confirmed], ["vault", "found", ["iban"], true]);
    // So do grouped identity numbers, whatever they're called.
    for (const typed of [
      "Passport Number: XK 1234567",
      "National ID Number: 1990 1234 56789",
      "Visa No.: 12345678",
    ])
      equal(classOf(sql, upload(sql, key, typed, human, "certificate").sha256), "vault", typed);
    // Whatever kind the person picks later, what the checks found keeps it there.
    equal(fileOf(classifyFile(sql, sha256, "transcript", human)).class, "vault");
    // An agent with every scope gets the summary only.
    const agent = connectionFor(sql, { sensitive: true, level: "write" });
    same(fileOf(upload(sql, key, STATEMENT, via(agent)).result), {
      sha256,
      class: "vault",
      summary: "Vault document: only you can open it.",
      kind: "transcript",
      noteId: null,
    });
  },

  "a file the checks can't read is never cleared": (sql, fixtures) => {
    const key = record(sql, fixtures);
    // Only plain text, markdown or CSV can be read whole, and only bytes that hide nothing.
    equal(plain("CGPA 3.82"), "CGPA 3.82");
    equal(plain("CGPA 3.82", "text/markdown; charset=utf-8"), "CGPA 3.82");
    equal(plain("CGPA 3.82", "image/svg+xml"), undefined);
    equal(plain("CGPA 3.82", "text/html"), undefined);
    equal(plain("\n%PDF-1.7\nP<UTOKARIM<<NADIA"), undefined);
    equal(plain("<svg><text>IBAN DE&#56;&#57; 3704</text></svg>"), undefined);
    equal(plain("IBAN DE&#56;&#57; 3704 0044 0532 0130 00"), undefined);
    equal(plain(`![scan](data:image/png;base64,${"iVBORw0KGgo".repeat(30)})`), undefined);
    equal(readText(Uint8Array.of(0x50, 0x00, 0x41), "text/plain"), undefined);
    equal(readText(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0), "text/plain"), undefined);
    equal(plain(`Scan: ${"89 50 4E 47 0D 0A 1A 0A ".repeat(20)}`), undefined);
    equal(plain("89 50 4E 47 0D 0A 1A 0A 00 00 00 0D 49 48 44 52\n".repeat(16)), undefined);
    // Marks with letter grades or `AB` for absent aren't a hex dump.
    const marks = Array.from({ length: 70 }, (_, i) => (i % 9 === 0 ? "AB" : String(40 + (i % 50)))).join(
      " ",
    );
    equal(plain(marks), marks);
    const grades = Array.from(
      { length: 40 },
      (_, i) => `${["AA", "BA", "BB", "CB", "CC"][i % 5]} ${60 + i}`,
    ).join("\n");
    equal(plain(grades), grades);
    const sheet = Array.from(
      { length: 32 },
      (_, i) => `${["EEE", "ECE", "CE", "BE", "ACC"][i % 5]}${101 + i * 7} ${60 + i}`,
    ).join("\n");
    equal(plain(sheet), sheet);
    // An MRZ's fillers aren't markup.
    equal(plain(PASSPORT), PASSPORT);
    const { sha256 } = upload(sql, key, Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3), human, "transcript");
    const file = getFile(sql, sha256);
    same([file?.class, file?.checks, file?.confirmedAt], ["unclassified", "unreadable", T0]);
  },

  "a passport's MRZ goes to an IdDocument note and its number to the vault, sealed": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const { sha256, result } = upload(sql, key, PASSPORT, human);
    ok("note" in result && result.note?.status === "applied", JSON.stringify(result));
    const file = getFile(sql, sha256);
    same([file?.class, file?.checks, JSON.parse(file?.findings ?? "")], ["vault", "found", ["mrz"]]);
    const note = getNote(sql, file?.noteId ?? "");
    same([note?.path, note?.class], ["identity/passport-uto-2031-05-04.md", "sensitive"]);
    const name = `passport.uto.${sha256.slice(0, 12)}`;
    const { id: _, ...fields } = parseNote(note?.raw ?? "").data;
    same(fields, {
      type: "IdDocument",
      title: "Passport, UTO",
      kind: "passport",
      issuer: "UTO",
      number: `secret:${name}`,
      surname: "KARIM",
      given_names: "NADIA",
      nationality: "UTO",
      birth_date: "2001-03-14",
      sex: "F",
      expires: "2031-05-04",
    });
    // The number is nowhere in the record but sealed in its secret.
    const [secret] = sql.all<{ name: string; ciphertext: string; policy: string }>(
      "SELECT name, ciphertext, policy FROM secrets",
    );
    same([secret?.name, secret?.policy], [name, "ask"]);
    const sealed = Buffer.from(secret?.ciphertext ?? "", "base64");
    ok(!sealed.toString("latin1").includes("XK1234567"));
    equal(Buffer.from(unseal(key, sealed, `secret:${name}`)).toString(), "XK1234567");
    throws(() => unseal(key, sealed, "secret:another"));
    const everything =
      JSON.stringify(sql.all("SELECT * FROM notes")) + JSON.stringify(sql.all("SELECT * FROM files"));
    ok(!everything.includes("XK1234567"));
  },

  "an agent that uploads a passport learns nothing it couldn't see": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const blind = connectionFor(sql, { level: "write" });
    const { sha256, result } = upload(sql, key, PASSPORT, via(blind));
    // No note result (it's sensitive), no kind, no note id.
    same(result, { file: { sha256, class: "vault", summary: "Vault document: only you can open it." } });
    const noteId = getFile(sql, sha256)?.noteId;
    ok(noteId && getNote(sql, noteId));
    // With the scope it sees which note holds the fields, never the file.
    const scoped = connectionFor(sql, { sensitive: true });
    same(fileOf(upload(sql, key, PASSPORT, via(scoped)).result), {
      sha256,
      class: "vault",
      summary: "Vault document: only you can open it.",
      kind: null,
      noteId,
    });
  },

  "a passport that parses stays in the vault whatever kind the person picks": (sql, fixtures) => {
    const key = record(sql, fixtures);
    // Names fill the top line and optional data the bottom: no filler pair anywhere.
    const full =
      "P<UTOKARIMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\nXK12345679UTO0103141F31050431234567890123454\n";
    const { sha256 } = upload(sql, key, full, human, "certificate");
    same([classOf(sql, sha256), getFile(sql, sha256)?.checks], ["vault", "found"]);
  },

  "a second scan of the same passport keeps the first note and secret": (sql, fixtures) => {
    const key = record(sql, fixtures);
    upload(sql, key, PASSPORT, human);
    const { sha256, result } = upload(sql, key, `Scanned again\n${PASSPORT}`, human);
    ok("note" in result && result.note?.status === "invalid", JSON.stringify(result));
    equal(getFile(sql, sha256)?.class, "vault");
    equal(getFile(sql, sha256)?.noteId, null);
    equal(sql.all("SELECT name FROM secrets").length, 1);
  },

  "a passport purged with its scan comes back from the same scan, its number kept for its note": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const { sha256, result } = upload(sql, key, PASSPORT, human);
    ok("sidecar" in result && result.sidecar);
    const sidecar = getNote(sql, result.sidecar);
    ok(sidecar);
    equal(mutate(sql, { op: "delete", noteId: sidecar.id, baseRev: sidecar.rev }, human).status, "applied");
    purge(sql, T0 + TOMBSTONE_MS);
    equal(getFile(sql, sha256), undefined);
    // The number stays with the IdDocument note, which still names it.
    same(
      sql.all<{ name: string }>("SELECT name FROM secrets").map((secret) => secret.name),
      [`passport.uto.${sha256.slice(0, 12)}`],
    );
    const again = upload(sql, key, PASSPORT, { ...human, now: T0 + TOMBSTONE_MS });
    ok("sidecar" in again.result && again.result.sidecar, JSON.stringify(again.result));
    equal(getFile(sql, sha256)?.class, "vault");
    equal(sql.all("SELECT name FROM secrets").length, 1);
  },

  "a record whose sidecar tombstone was purged before files went with it loses the file when it migrates": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const { sha256, result } = upload(sql, key, TRANSCRIPT, human);
    ok("sidecar" in result && result.sidecar);
    const sidecar = getNote(sql, result.sidecar);
    ok(sidecar);
    equal(mutate(sql, { op: "delete", noteId: sidecar.id, baseRev: sidecar.rev }, human).status, "applied");
    // As the purge before this left it: the tombstone gone, the hidden file kept.
    sql.all("DELETE FROM notes WHERE id = ?", sidecar.id);
    sql.all("DROP TABLE blobs_gone");
    sql.all("ALTER TABLE audit DROP COLUMN searched");
    sql.all("DROP TABLE last_searches");
    sql.all("ALTER TABLE approvals DROP COLUMN requesters");
    sql.all("ALTER TABLE connections DROP COLUMN directReads");
    sql.all("DROP INDEX audit_created");
    sql.all("ALTER TABLE audit DROP COLUMN createdNote");
    sql.all("ALTER TABLE audit DROP COLUMN successSeq");
    sql.all("DROP TABLE export_rows");
    sql.all("DROP TABLE exports");
    sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 7));
    same(migrate(sql), { from: SCHEMA_VERSION - 7, to: SCHEMA_VERSION });
    equal(getFile(sql, sha256), undefined);
    same(
      blobsDue(sql, Infinity).map((blob) => blob.sha256),
      [sha256],
    );
  },

  "a passport proposal the person rejects or its agent withdraws takes its secret with it": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const agent = connectionFor(sql);
    const secrets = () =>
      sql.all<{ name: string }>("SELECT name FROM secrets ORDER BY name").map((s) => s.name);
    const proposalOf = (sha256: string) => {
      const [row] = sql.all<{ id: string; action: string }>(
        "SELECT id, action FROM proposals WHERE status = 'open' AND action LIKE ?",
        `%passport.uto.${sha256.slice(0, 12)}%`,
      );
      ok(row);
      return { id: row.id, raw: (JSON.parse(row.action) as { raw: string }).raw };
    };
    // Rejected by the person.
    const first = upload(sql, key, PASSPORT, via(agent)).sha256;
    same(secrets(), [`passport.uto.${first.slice(0, 12)}`]);
    equal(decide(sql, proposalOf(first).id, "reject", human).status, "rejected");
    same(secrets(), []);
    // Withdrawn by its agent.
    const second = upload(sql, key, `Scanned again\n${PASSPORT}`, via(agent)).sha256;
    equal(withdraw(sql, proposalOf(second).id, via(agent)).status, "withdrawn");
    same(secrets(), []);
    // One the person saved a domain for while it waited is theirs now.
    const third = upload(sql, key, `Third scan\n${PASSPORT}`, via(agent)).sha256;
    const name = `passport.uto.${third.slice(0, 12)}`;
    ok("secret" in saveSecret(sql, key, { name, domain: "visa.uto.example" }, human));
    equal(decide(sql, proposalOf(third).id, "reject", human).status, "rejected");
    same(secrets(), [name]);
  },

  // #126 as a rule over every order of events: a passport number is in the vault exactly while something holds it.
  "the vault holds a passport's number exactly while its proposal waits, its note lives, or the person kept it (property)":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const agent = connectionFor(sql);
      // The generator makes real passports: the fixture's own second line, from its number.
      equal(passportOf(0), PASSPORT);
      const open = (sha256: string) =>
        sql.all<{ id: string }>(
          "SELECT id FROM proposals WHERE status = 'open' AND action LIKE ?",
          `%passport.uto.${sha256.slice(0, 12)}%`,
        )[0]?.id;
      /** Every secret the vault should hold, across the runs so far: the record keeps what earlier runs left. */
      const expected = new Set<string>();
      let passports = 0;
      const step = fc.record({
        scan: fc.integer({ min: 0, max: 2 }),
        does: fc.constantFrom("upload", "reject", "withdraw", "accept", "keep"),
      });
      fc.assert(
        fc.property(fc.array(step, { maxLength: 10 }), (steps) => {
          const scans = new Map<
            number,
            { name: string; sha256: string; kept: boolean; state: "open" | "gone" | "live" }
          >();
          for (const { scan, does } of steps) {
            const at = scans.get(scan);
            if (does === "upload" && !at) {
              // A passport of its own each time: another scan of one the record has as a note is never proposed.
              const { sha256 } = upload(sql, key, passportOf(++passports), via(agent));
              const name = `passport.uto.${sha256.slice(0, 12)}`;
              scans.set(scan, { name, sha256, kept: false, state: "open" });
              expected.add(name);
            }
            const id = at?.state === "open" ? open(at.sha256) : undefined;
            if (at && id !== undefined) {
              if (does === "keep") {
                ok("secret" in saveSecret(sql, key, { name: at.name, domain: "visa.uto.example" }, human));
                at.kept = true;
              } else if (does === "reject" || does === "withdraw") {
                const result =
                  does === "reject" ? decide(sql, id, "reject", human) : withdraw(sql, id, via(agent));
                equal(result.status, does === "reject" ? "rejected" : "withdrawn", JSON.stringify(result));
                at.state = "gone";
                // Turned down, the number goes with the proposal, unless the person made it theirs meanwhile.
                if (!at.kept) expected.delete(at.name);
              } else if (does === "accept") {
                const result = decide(sql, id, "accept", human);
                equal(result.status, "applied", JSON.stringify(result));
                at.state = "live";
              }
            }
            same(
              sql
                .all<{ name: string }>("SELECT name FROM secrets ORDER BY name")
                .map((secret) => secret.name),
              [...expected].toSorted(),
              JSON.stringify(steps),
            );
          }
        }),
        { numRuns: 60, includeErrorInReport: true },
      );
    },

  "a rejected proposal never takes a secret something else names": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const agent = connectionFor(sql);
    const { sha256 } = upload(sql, key, PASSPORT, via(agent));
    const name = `passport.uto.${sha256.slice(0, 12)}`;
    const [proposal] = sql.all<{ id: string; action: string }>(
      "SELECT id, action FROM proposals WHERE status = 'open'",
    );
    ok(proposal);
    const { raw } = JSON.parse(proposal.action) as { raw: string };
    // The person wrote the passport's note themselves before turning the agent's down: its number stays.
    const own = mutate(
      sql,
      { op: "create", path: "identity/my-passport.md", raw, class: "sensitive" },
      human,
    );
    equal(own.status, "applied", JSON.stringify(own));
    equal(decide(sql, proposal.id, "reject", human).status, "rejected");
    same(
      sql.all<{ name: string }>("SELECT name FROM secrets").map((s) => s.name),
      [name],
    );
    // A secret the person saved stays when an agent's proposal naming it is turned down.
    ok("secret" in saveSecret(sql, key, { name: "portal.tum", value: "hunter2" }, human));
    const named = mutate(
      sql,
      {
        op: "create",
        path: "identity/portal.md",
        raw: raw.replace(/^id: .*$/m, "id: 01KA0000000000000000000000").replace(name, "portal.tum"),
        class: "sensitive",
      },
      via(agent),
    );
    ok(named.status === "proposed", JSON.stringify(named));
    equal(decide(sql, named.proposalId, "reject", human).status, "rejected");
    same(
      sql.all<{ name: string }>("SELECT name FROM secrets ORDER BY name").map((s) => s.name),
      [name, "portal.tum"],
    );
  },

  "loosening a confirmed kind needs the person's passkey, tightening doesn't": (sql, fixtures) => {
    const key = record(sql, fixtures);
    // A transcript the person called a passport: in the vault, though the checks found nothing.
    const { sha256 } = upload(sql, key, TRANSCRIPT, human, "passport");
    equal(classOf(sql, sha256), "vault");
    const asked = classifyFile(sql, sha256, "transcript", human);
    ok("status" in asked && asked.status === "needsApproval", JSON.stringify(asked));
    const file = getFile(sql, sha256);
    ok(file);
    equal(asked.challenge, kindHash(file, "transcript"));
    // A signature over another change doesn't do.
    const other = classifyFile(sql, sha256, "transcript", human, {
      challenge: kindHash(file, "certificate"),
      signature: signed(),
    });
    ok("error" in other);
    equal(classOf(sql, sha256), "vault");
    const signature = signed();
    equal(
      fileOf(classifyFile(sql, sha256, "transcript", human, { challenge: asked.challenge, signature })).class,
      "sensitive",
    );
    // The record keeps the passkey proof for loosening a confirmed kind, used at once (contract §4).
    const [kindProof] = sql.all<{
      planHash: string;
      items: string;
      assertion: string;
      credentialId: string;
      at: number;
      usedAt: number | null;
      actor: string;
    }>(
      "SELECT planHash, items, assertion, credentialId, at, usedAt, actor FROM approvals WHERE planHash = ?",
      asked.challenge,
    );
    same(kindProof && { ...kindProof, items: JSON.parse(kindProof.items) }, {
      planHash: asked.challenge,
      items: { kind: { sha256, kind: "transcript", from: "vault", rev: file.rev } },
      assertion: signature.assertion,
      credentialId: signature.credentialId,
      at: T0,
      usedAt: T0,
      actor: "human",
    });
    same(unused(sql), []);
    // Tightening needs nothing; loosening again asks again, for a new challenge, and the old signature is spent.
    equal(fileOf(classifyFile(sql, sha256, "visa", human)).class, "vault");
    const reasked = classifyFile(sql, sha256, "transcript", human);
    ok("status" in reasked && reasked.status === "needsApproval");
    notEqual(reasked.challenge, asked.challenge);
    ok(
      "error" in classifyFile(sql, sha256, "transcript", human, { challenge: reasked.challenge, signature }),
    );
  },

  "a read connection can't upload": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const restricted = restrict(sql, connectionFor(sql).id, { level: "read" });
    ok("connection" in restricted);
    same(upload(sql, key, TRANSCRIPT, via(restricted.connection)).result, {
      status: "forbidden",
      reason: "This connection can only read.",
    });
    equal(sql.all("SELECT sha256 FROM files").length, 0);
  },

  "the data key is made once, kept wrapped, and opens only with its vault key": (sql) => {
    migrate(sql);
    const key = dataKey(sql, only("vault key one"));
    same(dataKey(sql, only("vault key one")), key);
    const [stored] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'dataKey'");
    ok(stored && !Buffer.from(stored.value, "base64").includes(Buffer.from(key)));
    throws(() => dataKey(sql, only("vault key two")));
    equal(sql.all("SELECT key FROM meta WHERE key = 'dataKey'").length, 1);
  },

  "rotating the vault key rewraps the data key under the new one, and the old key opens nothing after": (
    sql,
  ) => {
    migrate(sql);
    const key = dataKey(sql, only("vault key one"));
    equal(wrappedBy(sql), vaultKeyId("vault key one"));
    const rotating = { current: "vault key two", previous: "vault key one" };
    same(dataKey(sql, rotating), key);
    equal(wrappedBy(sql), vaultKeyId("vault key two"));
    same(dataKey(sql, only("vault key two")), key);
    throws(() => dataKey(sql, only("vault key one")), /wrapped by vault key/);
  },

  "a record that missed the rotation fails loudly once the old key is gone, and keeps its data key": (
    sql,
  ) => {
    migrate(sql);
    dataKey(sql, only("vault key one"));
    const before = sql.all("SELECT key, value FROM meta WHERE key IN ('dataKey', 'vaultKeyId') ORDER BY key");
    throws(() => dataKey(sql, only("vault key two")), new RegExp(vaultKeyId("vault key one")));
    throws(() => rewrapDataKey(sql, only("vault key two")), /wrapped by vault key/);
    same(sql.all("SELECT key, value FROM meta WHERE key IN ('dataKey', 'vaultKeyId') ORDER BY key"), before);
  },

  "a data key sealed before key ids were kept opens with either key, and rewraps under the current": (
    sql,
  ) => {
    migrate(sql);
    const key = dataKey(sql, only("vault key one"));
    sql.all("DELETE FROM meta WHERE key = 'vaultKeyId'");
    same(dataKey(sql, { current: "vault key two", previous: "vault key one" }), key);
    equal(wrappedBy(sql), vaultKeyId("vault key two"));
  },

  "the rotation sweep makes no data key for a record that has none": (sql) => {
    migrate(sql);
    equal(
      rewrapDataKey(sql, { current: "vault key two", previous: "vault key one" }),
      vaultKeyId("vault key two"),
    );
    equal(sql.all("SELECT key FROM meta WHERE key IN ('dataKey', 'vaultKeyId')").length, 0);
  },

  "an upload lands in unorganized/, and moving its note takes its file along and every link to it": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const { sha256, result } = upload(sql, key, TRANSCRIPT, human);
    ok("sidecar" in result && result.sidecar);
    const sidecar = getNote(sql, result.sidecar);
    ok(sidecar);
    const stem = `upload-2026-11-15-${sha256.slice(0, 12)}`;
    same(
      [sidecar.path, getFile(sql, sha256)?.path],
      [`unorganized/${stem}.md`, `unorganized/files/${stem}.txt`],
    );
    // A referee whose note links to the scan, and the scan's note naming what it proves.
    const okafor = mutate(
      sql,
      {
        op: "create",
        path: "people/dr-okafor.md",
        raw: `---\nid: 01JD7QA1ZK8M3V5X6Y7Z8A9BCE\ntype: Person\ntitle: Dr. Okafor\nrole: referee\n---\nHer letter cites [the transcript](../unorganized/${stem}.md#grades).\n`,
        class: "normal",
      },
      human,
    );
    equal(okafor.status, "applied");
    const proving = mutate(
      sql,
      {
        op: "patch",
        noteId: sidecar.id,
        baseRev: sidecar.rev,
        ops: [{ op: "set", path: ["proves"], value: ["../people/dr-okafor.md", "notes.md"] }],
      },
      human,
    );
    ok(proving.status === "applied");
    const before = changesSince(sql, null, PERSON);
    ok(before.type === "snapshot");

    const moved = mutate(
      sql,
      { op: "move", noteId: sidecar.id, baseRev: proving.rev, path: "identity/scans/transcript-bsc.md" },
      { ...human, runId: "01JD7QA1ZK8M3V5X6Y7Z8A9MOV" },
    );
    ok(moved.status === "applied", JSON.stringify(moved));
    const note = getNote(sql, sidecar.id);
    equal(note?.path, "identity/scans/transcript-bsc.md");
    // Its file went with it, so `file:` still names it, as a laptop copy resolves it.
    equal(getFile(sql, sha256)?.path, `identity/scans/files/${stem}.txt`);
    same(
      sidecarsOf(sql, `identity/scans/files/${stem}.txt`).map((n) => n.id),
      [sidecar.id],
    );
    // Its relation to a note still reaches it; text naming no note stays as it was.
    same(parseNote(note?.raw ?? "").data["proves"], ["../../people/dr-okafor.md", "notes.md"]);
    // The referee's link follows it, heading and all.
    ok(
      getNote(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9BCE")?.raw.includes(
        "(../identity/scans/transcript-bsc.md#grades)",
      ),
    );
    // Every device hears of the move through the feed, as a note at its new path.
    const feed = changesSince(sql, before.seq, PERSON);
    ok(feed.type === "changes");
    ok(feed.items.some((item) => !item.deleted && item.noteId === sidecar.id && item.path === note?.path));

    // A place that's taken moves nothing.
    const taken = mutate(
      sql,
      { op: "move", noteId: sidecar.id, baseRev: moved.rev, path: "People/Dr-Okafor.md" },
      human,
    );
    equal(taken.status, "invalid");
    equal(getNote(sql, sidecar.id)?.path, "identity/scans/transcript-bsc.md");

    // Undoing the move puts the note, its file and the links back.
    const undone = undoRun(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9MOV", human);
    ok(undone.status === "applied" && undone.conflicts.length === 0, JSON.stringify(undone));
    equal(getNote(sql, sidecar.id)?.path, `unorganized/${stem}.md`);
    equal(getFile(sql, sha256)?.path, `unorganized/files/${stem}.txt`);
    same(parseNote(getNote(sql, sidecar.id)?.raw ?? "").data["proves"], [
      "../people/dr-okafor.md",
      "notes.md",
    ]);
    ok(getNote(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9BCE")?.raw.includes(`(../unorganized/${stem}.md#grades)`));

    // Into a folder with a space, the link is still one a reader follows.
    const spaced = mutate(
      sql,
      {
        op: "move",
        noteId: sidecar.id,
        baseRev: getNote(sql, sidecar.id)?.rev ?? 0,
        path: `my scans/${stem}.md`,
      },
      { ...human, runId: "01JD7QA1ZK8M3V5X6Y7Z8A9SPC" },
    );
    equal(spaced.status, "applied");
    ok(getNote(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9BCE")?.raw.includes(`(../my%20scans/${stem}.md#grades)`));
    // A move whose old place is taken since goes back not at all, so links never point at another note.
    mutate(
      sql,
      {
        op: "create",
        path: `unorganized/${stem}.md`,
        raw: "---\nid: 01JD7QA1ZK8M3V5X6Y7Z8A9TKN\ntype: Person\ntitle: Someone else\nrole: referee\n---\n",
        class: "normal",
      },
      human,
    );
    const stuck = undoRun(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9SPC", human);
    equal(stuck.status, "invalid");
    equal(getNote(sql, sidecar.id)?.path, `my scans/${stem}.md`);
    ok(getNote(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9BCE")?.raw.includes(`(../my%20scans/${stem}.md#grades)`));
  },

  "a connection can't move a note that notes it can't see link to": (sql, fixtures) => {
    record(sql, fixtures);
    const made = (id: string, path: string, body: string, cls: "normal" | "sensitive") =>
      mutate(
        sql,
        {
          op: "create",
          path,
          raw: `---\nid: ${id}\ntype: Person\ntitle: ${id}\nrole: referee\n---\n${body}\n`,
          class: cls,
        },
        human,
      );
    equal(made("01JD7QA1ZK8M3V5X6Y7Z8A9AAA", "people/okafor.md", "", "normal").status, "applied");
    // A sensitive note that links to it, with something private in it.
    const canary = "CANARY-7Q3X";
    equal(
      made(
        "01JD7QA1ZK8M3V5X6Y7Z8A9BBB",
        "health/notes.md",
        `[ref](../people/okafor.md) ${canary}`,
        "sensitive",
      ).status,
      "applied",
    );
    const agent = connectionFor(sql, { level: "write" });
    const answer = callTool(
      sql,
      "update",
      { id: "01JD7QA1ZK8M3V5X6Y7Z8A9AAA", rev: 1, move: "referees/okafor.md" },
      via(agent),
    );
    ok(answer.ok);
    const seen = JSON.stringify(answer.value);
    ok(seen.includes('"invalid"') && !seen.includes(canary), seen);
    equal(getNote(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9AAA")?.path, "people/okafor.md");
    ok(getNote(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9BBB")?.raw.includes("(../people/okafor.md)"));
    // The person moves it, and the link follows.
    equal(
      mutate(
        sql,
        { op: "move", noteId: "01JD7QA1ZK8M3V5X6Y7Z8A9AAA", baseRev: 1, path: "referees/okafor.md" },
        human,
      ).status,
      "applied",
    );
    ok(getNote(sql, "01JD7QA1ZK8M3V5X6Y7Z8A9BBB")?.raw.includes("(../referees/okafor.md)"));
  },

  "an agent's move of a photo waits for the person when its level says so, and files it once accepted": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const { sidecar } = uploadPhoto(sql, key, "a certificate", "Certificate of merit\n", human);
    const agent = connectionFor(sql, { sensitive: true });
    const note = getNote(sql, sidecar);
    ok(note);
    const answer = callTool(
      sql,
      "update",
      { id: sidecar, rev: note.rev, move: "documents/merit.md" },
      via(agent),
    );
    ok(answer.ok);
    const value = answer.value as { status: string; proposal: string };
    equal(value.status, "proposed");
    equal(getNote(sql, sidecar)?.path, note.path);
    ok("status" in decide(sql, value.proposal, "accept", human));
    equal(getNote(sql, sidecar)?.path, "documents/merit.md");
  },

  "a photo reaches an agent only once the person shares it with their passkey, a vaulted passport too": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    // A photographed passport: the checks found its MRZ, so it is in the vault.
    const passport = uploadPhoto(sql, key, "passport photo", PASSPORT, human);
    equal(classOf(sql, passport.sha256), "vault");
    const agent = connectionFor(sql, { sensitive: true });
    const ctx = via(agent);

    // Not shared: the agent learns only that a photo waits to be filed, and can't have it.
    const waiting = JSON.stringify(photosOf(sql, ctx).value);
    ok(waiting.includes(passport.sidecar) && waiting.includes('"shared":false'), waiting);
    ok(!waiting.includes("mrz") && !waiting.includes("vault"), waiting);
    const refused = callTool(sql, "photos", { id: passport.sidecar }, ctx);
    ok(!refused.ok && refused.error.includes("hasn't let you see"), JSON.stringify(refused));
    // Only the person shares, and only with their passkey over this turn.
    equal((shareFile(sql, passport.sha256, true, ctx) as { status: string }).status, "forbidden");
    const file = getFile(sql, passport.sha256);
    ok(file);
    const asked = shareFile(sql, passport.sha256, true, human);
    same(asked, { status: "needsApproval", challenge: shareHash(file) });
    const wrong = shareFile(sql, passport.sha256, true, human, { challenge: "another", signature: signed() });
    ok("error" in wrong);
    equal(getFile(sql, passport.sha256)?.sharedAt, null);
    const signature = { challenge: shareHash(file), signature: signed() };
    ok("file" in shareFile(sql, passport.sha256, true, human, signature));
    // The record keeps the passkey proof for sharing a photo, used at once (contract §4).
    const [shareProof] = sql.all<{
      planHash: string;
      items: string;
      assertion: string;
      credentialId: string;
      at: number;
      usedAt: number | null;
      actor: string;
    }>(
      "SELECT planHash, items, assertion, credentialId, at, usedAt, actor FROM approvals WHERE planHash = ?",
      signature.challenge,
    );
    same(shareProof && { ...shareProof, items: JSON.parse(shareProof.items) }, {
      planHash: signature.challenge,
      items: { share: { sha256: passport.sha256, shares: file.shares } },
      assertion: signature.signature.assertion,
      credentialId: signature.signature.credentialId,
      at: T0,
      usedAt: T0,
      actor: "human",
    });
    same(unused(sql), []);

    // Shared: what Kipi knows about it, and the photo itself, still nothing of its text.
    const shared = JSON.stringify(photosOf(sql, ctx).value);
    ok(shared.includes('"shared":true') && shared.includes('"found":["mrz"]'), shared);
    ok(!shared.includes("XK1234567") && !shared.includes("KARIM"), shared);
    const got = photosOf(sql, ctx, { id: passport.sidecar });
    ok(got.ok && got.attach?.sha256 === passport.sha256, JSON.stringify(got));
    // Its class is unchanged: still a vault document to every other read surface.
    equal(classOf(sql, passport.sha256), "vault");
    same(listFiles(sql, agent), [
      {
        sha256: passport.sha256,
        class: "vault",
        summary: "Vault document: only you can open it.",
        kind: null,
        noteId: getFile(sql, passport.sha256)?.noteId,
      },
    ]);

    // Turned off: no passkey needed, and the old signature can't turn it on again.
    ok("file" in shareFile(sql, passport.sha256, false, human));
    ok(!callTool(sql, "photos", { id: passport.sidecar }, ctx).ok);
    ok("error" in shareFile(sql, passport.sha256, true, human, signature));
    equal(getFile(sql, passport.sha256)?.sharedAt, null);

    // Shared again, it still never reaches a connection without the sensitive scope, or a background run.
    const again = getFile(sql, passport.sha256);
    ok(again);
    ok(
      "file" in
        shareFile(sql, passport.sha256, true, human, { challenge: shareHash(again), signature: signed() }),
    );
    const floorConnection = connectionFor(sql);
    const floor = via(floorConnection);
    same((photosOf(sql, floor).value as { photos: Array<unknown> }).photos, []);
    ok(!callTool(sql, "photos", { id: passport.sidecar }, floor).ok);
    const background = { ...ctx, background: true };
    same((photosOf(sql, background).value as { photos: Array<unknown> }).photos, []);
    ok(!callTool(sql, "photos", { id: passport.sidecar }, background).ok);
    // A normal note naming the photo's file doesn't reach it without the sensitive scope either.
    const stand = mutate(
      sql,
      {
        op: "create",
        path: "notes/passport-copy.md",
        raw: `---\nid: 01JD7QA1ZK8M3V5X6Y7Z8A9NRM\ntype: Document\ntitle: Copy\nfile: ../${getFile(sql, passport.sha256)?.path}\n---\n`,
        class: "normal",
      },
      human,
    );
    equal(stand.status, "applied");
    // As the record asks again after reading the bytes.
    ok("error" in photoFor(sql, floorConnection, "01JD7QA1ZK8M3V5X6Y7Z8A9NRM"));
    ok("view" in photoFor(sql, agent, "01JD7QA1ZK8M3V5X6Y7Z8A9NRM"));
    // Only a photo or a scan can be shared at all.
    const transcript = upload(sql, key, TRANSCRIPT, human);
    ok("error" in shareFile(sql, transcript.sha256, true, human, { challenge: "x", signature: signed() }));
  },

  "a scanned transcript reaches an agent with the sensitive scope only once shared, and a cleared PDF never this way":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      // A scan: its pages are images, so the checks can't read it all and it stays unclassified.
      const bytes = Buffer.from(
        "%PDF-1.7\n1 0 obj << /Subtype /Image /Filter /DCTDecode >> stream\n\u00ff\u00d8\u00ff",
        "latin1",
      );
      const { sha256 } = sealFile(key, bytes);
      const scan = {
        sha256,
        r2Key: `blobs/test/${sha256}`,
        mime: "application/pdf",
        bytes: bytes.length,
        text: undefined,
      };
      const uploaded = recordUpload(sql, key, scan, human);
      ok("sidecar" in uploaded && uploaded.sidecar, JSON.stringify(uploaded));
      const sidecar = uploaded.sidecar;
      equal(classOf(sql, sha256), "unclassified");
      const agent = connectionFor(sql, { sensitive: true });
      const ctx = via(agent);

      // Listed as waiting, never handed over unshared.
      const waiting = JSON.stringify(photosOf(sql, ctx).value);
      ok(
        waiting.includes(sidecar) &&
          waiting.includes('"mime":"application/pdf"') &&
          waiting.includes('"shared":false'),
        waiting,
      );
      ok(!callTool(sql, "photos", { id: sidecar }, ctx).ok);

      // Shared with the person's passkey: the record attaches it, for its pages to be read from R2.
      const file = getFile(sql, sha256);
      ok(file);
      ok("file" in shareFile(sql, sha256, true, human, { challenge: shareHash(file), signature: signed() }));
      const got = photosOf(sql, ctx, { id: sidecar });
      ok(got.ok && got.attach?.sha256 === sha256, JSON.stringify(got));
      // Without the sensitive scope, or in a background run, it is neither listed nor handed over.
      const floor = via(connectionFor(sql));
      same((photosOf(sql, floor).value as { photos: Array<unknown> }).photos, []);
      ok(!callTool(sql, "photos", { id: sidecar }, floor).ok);
      ok(!callTool(sql, "photos", { id: sidecar }, { ...ctx, background: true }).ok);

      // A cleared PDF's text already reaches agents through get, so it isn't a scan to share.
      ok(showable(file));
      ok(!showable({ ...file, class: "normal" }));
      ok(!showable({ ...file, class: "sensitive" }));
    },
};
