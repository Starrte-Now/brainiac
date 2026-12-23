import { deepStrictEqual as same, equal, ok } from "node:assert/strict";
import { deflateSync } from "node:zlib";

import { ulid } from "@kipi/core";
import fc from "fast-check";

import {
  allowScope,
  getConnection,
  classifyFile,
  connect,
  dataKey,
  dequantize,
  dueJobs,
  enqueue,
  EMBED_MODEL,
  fileOwner,
  finishJob,
  getFile,
  grant,
  IN_FLIGHT,
  INDEX_VERSION,
  installFile,
  jobInput,
  LEASE_MS,
  markDispatched,
  mayClear,
  migrate,
  mutate,
  nextWake,
  SLOW,
  pdfHidesText,
  PERSON,
  putChunks,
  quantize,
  readText,
  recordUpload,
  reindex,
  search,
  sealFile,
  viewFile,
} from "../src/index.ts";
import type { Context, Sql } from "../src/index.ts";
import { nearestHeld, nearestStreamed } from "../src/search.ts";
import { AGENT, hitIds } from "./cases.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human: Context = { actor: "human", now: T0 };

const MRZ = "P<UTOKARIM<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<\nXK12345679UTO0103141F3105043<<<<<<<<<<<<<<04\n";
const PRINTED = "UTOPIA PASSPORT\nCode UTO\nSurname KARIM\nGiven names NADIA";
const PAGES = [
  "Northvale University transcript\nSemester 1 GPA 3.1",
  "Semester 2 GPA 3.4\nThesis on transit apps",
];

function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  const manifest = fixtures.find((f) => f.path === "okf-base.yaml");
  ok(manifest);
  sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", manifest.raw);
  return dataKey(sql, { current: "the stage's vault key", previous: undefined });
}

function uploadPdf(sql: Sql, key: Uint8Array, content: string, ctx: Context, kind?: string) {
  const bytes = Buffer.from(`%PDF-1.7\n${content}`);
  const { sha256 } = sealFile(key, bytes);
  const upload = { sha256, r2Key: `blobs/test/${sha256}`, mime: "application/pdf", bytes: bytes.length };
  const result = recordUpload(sql, key, { ...upload, text: undefined, ...(kind && { kind }) }, ctx);
  ok("file" in result, JSON.stringify(result));
  return sha256;
}

function uploadImage(sql: Sql, key: Uint8Array, content: string, ctx: Context, kind?: string) {
  const bytes = Buffer.from(`\u00ff\u00d8${content}`, "latin1");
  const { sha256 } = sealFile(key, bytes);
  const upload = { sha256, r2Key: `blobs/test/${sha256}`, mime: "image/jpeg", bytes: bytes.length };
  const result = recordUpload(sql, key, { ...upload, text: undefined, ...(kind && { kind }) }, ctx);
  ok("file" in result, JSON.stringify(result));
  return sha256;
}

function fileJob(sql: Sql, sha256: string) {
  const job = dueJobs(sql, T0).find((j) => j.noteId === fileOwner(sha256));
  ok(job, "no file job");
  const input = jobInput(sql, job.id);
  ok(input && "file" in input);
  return { id: job.id, file: input.file };
}

const text = (pages: ReadonlyArray<string>) => ({ text: pages.join("\n"), pages });
const vectors = (n: number) => Array.from({ length: n }, (_, i) => quantize([i + 1, -0.5, 0.25]));

const flatePdf = (stream: Uint8Array) =>
  Buffer.concat([
    Buffer.from("%PDF-1.7\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n"),
    stream,
    Buffer.from("\nendstream\n"),
  ]);

const applied = (result: { readonly status: string }) =>
  equal(result.status, "applied", JSON.stringify(result));

const items = (sql: Sql, n: number, now: number) =>
  Array.from({ length: n }, (_, i) => {
    const id = ulid(now);
    const raw = `---\nid: ${id}\ntype: InboxItem\n---\nItem ${i}\n`;
    const path = `inbox/${id.toLowerCase()}.md`;
    const made = mutate(sql, { op: "create", path, raw, class: "normal" }, { ...human, now });
    ok(made.status === "applied");
    return made.noteId;
  });

export const ingestCases: Record<string, Case> = {
  "a PDF is extracted before its checks run, and only a cleared one's pages are searched": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const sha256 = uploadPdf(sql, key, PAGES.join("\f"), human, "transcript");
    same([getFile(sql, sha256)?.checks, getFile(sql, sha256)?.class], ["unreadable", "unclassified"]);
    const job = fileJob(sql, sha256);
    equal(mayClear(job.file), true);
    same(hitIds(search(sql, PERSON, "transit")), []);

    equal(installFile(sql, key, job.id, text(PAGES), vectors(2), T0), "installed");
    const file = getFile(sql, sha256);
    same([file?.checks, file?.class, file?.pages], ["clean", "sensitive", 2]);
    same(
      search(sql, PERSON, "transit").hits.map((hit) => ("page" in hit ? [hit.fileSha, hit.page] : hit)),
      [[sha256, 2]],
    );
    same(hitIds(search(sql, AGENT, "transit")), []);
    same(hitIds(search(sql, { sensitive: true, types: ["Education"] }, "transit")), []);
    const stored = sql.all<{ model: string; q: ArrayBuffer | Uint8Array }>(
      `SELECT model, q FROM vectors JOIN chunks ON chunks.id = vectors.chunkId WHERE chunks.noteId = ?
       ORDER BY chunks.page`,
      fileOwner(sha256),
    );
    same(
      stored.map((row) => [row.model, Array.from(dequantize(row.q))]),
      [
        [EMBED_MODEL, [127, -63, 32]],
        [EMBED_MODEL, [127, -32, 16]],
      ],
    );
  },

  "a laptop's PDF opens once it's read, only when it was added after the person let it": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const { id } = connect(sql, { kind: "cli" }, T0);
    const laptop = (at: number): Context => {
      const connection = getConnection(sql, id);
      ok(connection);
      return { actor: `connection:${id}`, connection: { ...connection, level: "write" }, now: at };
    };
    const before = uploadPdf(sql, key, "Added before\fthe switch", laptop(Date.now() - 1000));
    const asked = allowScope(sql, id, "opensFiles", true);
    ok("status" in asked);
    const signature = { credentialId: "passkey-9", counter: 1, assertion: "{}" };
    ok("connection" in allowScope(sql, id, "opensFiles", true, { challenge: asked.challenge, signature }));
    const after = uploadPdf(sql, key, PAGES.join("\f"), laptop(Date.now() + 1000));

    equal(
      installFile(sql, key, fileJob(sql, before).id, text(["Added before", "the switch"]), [], T0),
      "installed",
    );
    const early = getFile(sql, before);
    same([early?.checks, early?.class, early?.openedBy], ["clean", "unclassified", null]);

    equal(installFile(sql, key, fileJob(sql, after).id, text(PAGES), [], T0), "installed");
    const opened = getFile(sql, after);
    same([opened?.class, opened?.kind, opened?.openedBy], ["sensitive", "document", id]);
    // Read once more, now that it may be searched by meaning too.
    const again = fileJob(sql, after);
    equal(mayClear(again.file), true);
    equal(installFile(sql, key, again.id, text(PAGES), vectors(2), T0), "installed");
    same(hitIds(search(sql, AGENT, "transit")), []);
    equal(search(sql, PERSON, "transit").hits.length, 1);
  },

  "what extraction finds keeps a PDF in the vault, and its passport is written as the uploader": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const floor = connect(sql, { kind: "cli" }, T0);
    const signed = { credentialId: "passkey-1", counter: 1, assertion: "{}" };
    const granted = grant(sql, { ...floor, connectionId: floor.id, sensitive: true }, signed);
    ok("connection" in granted, JSON.stringify(granted));
    const agent = granted.connection;
    const via: Context = { actor: `connection:${agent.id}`, connection: agent, now: T0 };
    const other = uploadPdf(sql, key, `Passport\n${MRZ}`, via);
    equal(installFile(sql, key, fileJob(sql, other).id, text([`Passport\n${MRZ}`]), [], T0), "installed");
    same([getFile(sql, other)?.class, getFile(sql, other)?.noteId], ["vault", null]);
    same(
      sql.all<{ actor: string }>("SELECT actor FROM proposals WHERE status = 'open'").map((p) => p.actor),
      [via.actor, via.actor],
    );

    const sha256 = uploadPdf(sql, key, MRZ, human);
    const job = fileJob(sql, sha256);
    equal(mayClear(job.file), false);
    equal(installFile(sql, key, job.id, text([MRZ]), [], T0), "installed");
    const file = getFile(sql, sha256);
    same([file?.checks, file?.findings, file?.class], ["found", '["mrz"]', "vault"]);
    ok(file?.noteId);
    same(hitIds(search(sql, PERSON, "UTO")), []);
    ok("file" in classifyFile(sql, sha256, "transcript", human));
    equal(getFile(sql, sha256)?.class, "vault");
    same(sql.all("SELECT id FROM chunks WHERE noteId = ?", fileOwner(sha256)), []);
    const vaulted = getFile(sql, sha256);
    ok(vaulted);
    equal(mayClear(vaulted), false);

    sql.all("UPDATE files SET pipelineVersion = 0 WHERE sha256 = ?", other);
    reindex(sql);
    equal(installFile(sql, key, fileJob(sql, other).id, text([`Passport\n${MRZ}`]), [], T0), "installed");
    equal(sql.all("SELECT id FROM proposals WHERE status = 'open'").length, 2);
  },

  "a page that needs reading keeps the whole file unclassified": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const sha256 = uploadPdf(sql, key, `${PAGES[0]}\f`, human, "transcript");
    const job = fileJob(sql, sha256);
    equal(
      installFile(sql, key, job.id, text([PAGES[0] ?? "", "\uFFFD\uFFFD 3.\uFFFD"]), vectors(1), T0),
      "installed",
    );
    same([getFile(sql, sha256)?.checks, getFile(sql, sha256)?.class], ["unreadable", "unclassified"]);
    same(hitIds(search(sql, PERSON, "Northvale")), []);
    const outlines = uploadPdf(sql, key, "\f", human, "transcript");
    equal(installFile(sql, key, fileJob(sql, outlines).id, text(["\n", "\n\n"]), [], T0), "installed");
    equal(getFile(sql, outlines)?.class, "unclassified");
    const blank = uploadPdf(sql, key, `${PAGES[0]}\f\f`, human, "transcript");
    equal(
      installFile(sql, key, fileJob(sql, blank).id, text([PAGES[0] ?? "", "\n"]), vectors(1), T0),
      "installed",
    );
    equal(getFile(sql, blank)?.class, "sensitive");
    const other = uploadPdf(sql, key, "odd", human, "transcript");
    equal(
      installFile(sql, key, fileJob(sql, other).id, { text: "odd", pages: undefined }, [], T0),
      "installed",
    );
    equal(getFile(sql, other)?.checks, "unreadable");
  },

  "what OCR reads keeps a photo or a scan in the vault, never clears one, and never reaches search": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const transcript = "Northvale University\nOfficial Transcript\nCumulative GPA: 3.82 on a scale of 4.00\n";
    const photo = uploadImage(sql, key, "photo of a transcript", human, "transcript");
    const read = { text: undefined, pages: undefined, ocr: [{ text: transcript, printed: "" }] };
    equal(installFile(sql, key, fileJob(sql, photo).id, read, [], T0), "installed");
    same([getFile(sql, photo)?.checks, getFile(sql, photo)?.class], ["unreadable", "unclassified"]);
    same(hitIds(search(sql, PERSON, "Northvale")), []);
    same(sql.all("SELECT id FROM chunks WHERE noteId = ?", fileOwner(photo)), []);
    const pages = uploadImage(sql, key, "photo with pages", human, "transcript");
    equal(
      installFile(
        sql,
        key,
        fileJob(sql, pages).id,
        { text: "", pages: [""], ocr: [{ text: transcript, printed: "" }] },
        [],
        T0,
      ),
      "installed",
    );
    equal(getFile(sql, pages)?.class, "unclassified");

    const statement = uploadImage(sql, key, "photo of a statement", human, "transcript");
    const iban = {
      text: undefined,
      pages: undefined,
      ocr: [{ text: "Bank statement\nIBAN GB29 NWBK 6016 1331 9268 18", printed: "" }],
    };
    equal(installFile(sql, key, fileJob(sql, statement).id, iban, [], T0), "installed");
    same([getFile(sql, statement)?.findings, getFile(sql, statement)?.class], ['["iban"]', "vault"]);

    const scan = uploadPdf(sql, key, "\f", human, "transcript");
    const scanned = { text: "\n\n", pages: ["\n", "\n"], ocr: [{ text: transcript, printed: "" }] };
    equal(installFile(sql, key, fileJob(sql, scan).id, scanned, [], T0), "installed");
    equal(getFile(sql, scan)?.class, "unclassified");

    const passport = uploadImage(sql, key, "passport photo", human);
    const mrz = {
      text: undefined,
      pages: undefined,
      ocr: [{ text: `${PRINTED}\nSex F\n${MRZ}`, printed: `${PRINTED}\nSex F` }],
    };
    equal(installFile(sql, key, fileJob(sql, passport).id, mrz, [], T0), "installed");
    const vaulted = getFile(sql, passport);
    same([vaulted?.class, vaulted?.findings], ["vault", '["mrz"]']);
    ok(vaulted?.noteId);
    const [note] = sql.all<{ type: string; raw: string }>(
      "SELECT type, raw FROM notes WHERE id = ?",
      vaulted.noteId,
    );
    equal(note?.type, "IdDocument");
    ok(note.raw.includes("KARIM") && !note.raw.includes("sex:") && !note.raw.includes("XK1234567"), note.raw);

    const misread = uploadImage(sql, key, "another passport photo", human);
    const karin =
      "P<UTOKARIN<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<\nXK12345680UTD0103141F3205046<<<<<<<<<<<<<<<2\n";
    const misreadOcr = {
      text: undefined,
      pages: undefined,
      ocr: [
        {
          text: `${PRINTED}\nP c UTO KARIN cc\nNADIA cccc cccc\nXK12345680 UTD 0103141 F 3205046 cccc\n${karin}`,
          printed: PRINTED,
        },
      ],
    };
    equal(installFile(sql, key, fileJob(sql, misread).id, misreadOcr, [], T0), "installed");
    const [unnamed] = sql.all<{ raw: string }>(
      "SELECT raw FROM notes WHERE id = ?",
      getFile(sql, misread)?.noteId ?? "",
    );
    ok(unnamed && !/surname|given_names|KARIN|nationality|UTD|sex/.test(unnamed.raw), unnamed?.raw);
    const unprinted = uploadImage(sql, key, "a third passport photo", human);
    const bare = {
      text: undefined,
      pages: undefined,
      ocr: [
        { text: `PASSPORT\nKARIM\nNADIA\n${MRZ}`, printed: "PASSPORT\nKARIM\nNADIA" },
        { text: PRINTED, printed: "" },
      ],
    };
    equal(installFile(sql, key, fileJob(sql, unprinted).id, bare, [], T0), "installed");
    same([getFile(sql, unprinted)?.class, getFile(sql, unprinted)?.noteId], ["vault", null]);
  },

  "a PDF that shows more than its text is never cleared, and its text is searched once the person confirms it":
    (sql, fixtures) => {
      const key = record(sql, fixtures);
      const cv = { ...text(PAGES), more: true };
      const sha256 = uploadPdf(sql, key, PAGES.join("\f"), human);
      equal(installFile(sql, key, fileJob(sql, sha256).id, cv, [], T0), "installed");
      const unclassified = () => {
        const file = getFile(sql, sha256);
        return [file?.class, file?.checks, file?.textRead];
      };
      same(unclassified(), ["unclassified", "unreadable", 1]);
      same(hitIds(search(sql, PERSON, "transit")), []);

      ok("file" in classifyFile(sql, sha256, "cv", human));
      const job = fileJob(sql, sha256);
      equal(mayClear(job.file), true);
      equal(installFile(sql, key, job.id, cv, vectors(2), T0), "installed");
      same(unclassified(), ["unclassified", "unreadable", 2]);
      const pagesOf = (who: Parameters<typeof search>[1], vector?: ReadonlyArray<number>) =>
        search(sql, who, "transit", vector ? { vector } : {}).hits.flatMap((hit) =>
          "page" in hit ? [[hit.fileSha, hit.page]] : [],
        );
      same(pagesOf(PERSON), [[sha256, 2]]);
      same(pagesOf(PERSON, [2, -0.5, 0.25])[0], [sha256, 2]);
      for (const nearest of [nearestHeld, nearestStreamed])
        same(
          [
            ...new Set(
              nearest(sql, PERSON, ["normal", "sensitive"], null, [2, -0.5, 0.25]).near.map(
                (n) => n.candidate.owner,
              ),
            ),
          ],
          [fileOwner(sha256)],
        );
      for (const who of [AGENT, { sensitive: true, types: ["Education"] }]) {
        same(pagesOf(who), []);
        same(pagesOf(who, [2, -0.5, 0.25]), []);
      }
      const floor = connect(sql, { kind: "cli" }, T0);
      const granted = grant(
        sql,
        { ...floor, connectionId: floor.id, sensitive: true },
        { credentialId: "passkey-1", counter: 1, assertion: "{}" },
      );
      ok("connection" in granted, JSON.stringify(granted));
      const searched = getFile(sql, sha256);
      ok(searched);
      same(viewFile(granted.connection, searched), {
        sha256,
        class: "unclassified",
        summary:
          "Unclassified document: the person let its text be searched; the file itself opens only for them.",
      });

      classifyFile(sql, sha256, "bank-statement", human);
      equal(getFile(sql, sha256)?.class, "vault");
      same(pagesOf(PERSON), []);
      const vaulted = getFile(sql, sha256);
      const seen = vaulted && viewFile(undefined, vaulted);
      ok(seen && !("text" in seen), JSON.stringify(seen));

      const iban = uploadPdf(sql, key, "statement", human, "cv");
      const found = { ...text(["CV\nIBAN: DE89 3704 0044 0532 0130 00"]), more: true };
      equal(installFile(sql, key, fileJob(sql, iban).id, found, [], T0), "installed");
      same([getFile(sql, iban)?.class, getFile(sql, iban)?.textRead], ["vault", 0]);
      for (const [name, extracted] of [
        ["garbled", { ...text([PAGES[0] ?? "", "\uFFFD\uFFFD 3.\uFFFD"]), more: true }],
        ["scan", { text: PAGES.join("\n"), pages: undefined, more: true }],
      ] as const) {
        const other = uploadPdf(sql, key, name, human, "cv");
        equal(installFile(sql, key, fileJob(sql, other).id, extracted, [], T0), "installed");
        same([getFile(sql, other)?.class, getFile(sql, other)?.textRead], ["unclassified", 0]);
        same(sql.all("SELECT id FROM chunks WHERE noteId = ?", fileOwner(other)), []);
      }
      same(hitIds(search(sql, PERSON, "Northvale")), []);

      const older = uploadPdf(sql, key, "older CV", human, "cv");
      sql.all("UPDATE files SET textConsent = 0 WHERE sha256 = ?", older);
      const olderCv = { ...text(["Hobbies: orienteering"]), more: true };
      equal(installFile(sql, key, fileJob(sql, older).id, olderCv, vectors(1), T0), "installed");
      equal(getFile(sql, older)?.textRead, 1);
      same(hitIds(search(sql, PERSON, "orienteering")), []);
      const asked = classifyFile(sql, older, "cv", human);
      ok("status" in asked && asked.status === "needsApproval", JSON.stringify(asked));
      equal(getFile(sql, older)?.textRead, 1);
      const signature = { credentialId: "passkey-1", counter: 7, assertion: "{}" };
      ok("file" in classifyFile(sql, older, "cv", human, { challenge: asked.challenge, signature }));
      equal(installFile(sql, key, fileJob(sql, older).id, olderCv, vectors(1), T0), "installed");
      same(hitIds(search(sql, PERSON, "orienteering")), [older]);
      ok("file" in classifyFile(sql, older, "passport", human));
      same(hitIds(search(sql, PERSON, "orienteering")), []);

      const unread = uploadPdf(sql, key, "unread CV", human, "cv");
      sql.all("UPDATE files SET textConsent = 0 WHERE sha256 = ?", unread);
      ok("file" in classifyFile(sql, unread, "resume", human));
      const unreadCv = { ...text(["Hobbies: rowing"]), more: true };
      equal(installFile(sql, key, fileJob(sql, unread).id, unreadCv, vectors(1), T0), "installed");
      same([getFile(sql, unread)?.textConsent, getFile(sql, unread)?.textRead], [0, 1]);
      same(hitIds(search(sql, PERSON, "rowing")), []);

      const again = uploadPdf(sql, key, "again CV", human);
      const againCv = { ...text(["Hobbies: fencing"]), more: true };
      equal(installFile(sql, key, fileJob(sql, again).id, againCv, [], T0), "installed");
      equal(getFile(sql, again)?.textRead, 1);
      equal(uploadPdf(sql, key, "again CV", human, "cv"), again);
      equal(installFile(sql, key, fileJob(sql, again).id, againCv, vectors(1), T0), "installed");
      same(hitIds(search(sql, PERSON, "fencing")), [again]);
    },

  "a cleared plain-text file is indexed as one page, read whole": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const notes = "| Course | Teacher |\n| --- | --- |\n| Thesis | Dr Okafor |\n";
    const bytes = Buffer.from(notes);
    const { sha256 } = sealFile(key, bytes);
    const upload = { sha256, r2Key: `blobs/test/${sha256}`, mime: "text/markdown", bytes: bytes.length };
    ok(
      "file" in
        recordUpload(sql, key, { ...upload, text: readText(bytes, "text/markdown"), kind: "notes" }, human),
    );
    equal(getFile(sql, sha256)?.class, "sensitive");
    equal(installFile(sql, key, fileJob(sql, sha256).id, text([notes]), vectors(1), T0), "installed");
    equal(getFile(sql, sha256)?.class, "sensitive");
    same(hitIds(search(sql, PERSON, "Okafor")), [sha256]);
  },

  "a result for a file the person confirmed since is dropped, and the new revision has its own job": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const sha256 = uploadPdf(sql, key, PAGES.join("\f"), human);
    const old = fileJob(sql, sha256);
    ok("file" in classifyFile(sql, sha256, "transcript", human));
    equal(installFile(sql, key, old.id, text(PAGES), [], T0), "dropped");
    same([getFile(sql, sha256)?.checks, getFile(sql, sha256)?.pipelineVersion], ["unreadable", 0]);
    const fresh = fileJob(sql, sha256);
    equal(fresh.file.rev, 1);
    equal(installFile(sql, key, fresh.id, text(PAGES), vectors(2), T0), "installed");
    equal(hitIds(search(sql, PERSON, "transit")).length, 1);
  },

  "a file moved to the vault leaves search in the same transaction": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const sha256 = uploadPdf(sql, key, PAGES.join("\f"), human, "transcript");
    equal(installFile(sql, key, fileJob(sql, sha256).id, text(PAGES), vectors(2), T0), "installed");
    equal(hitIds(search(sql, PERSON, "transit")).length, 1);
    equal(getFile(sql, sha256)?.class, "sensitive");
    classifyFile(sql, sha256, "bank-statement", human);
    equal(getFile(sql, sha256)?.class, "vault");
    same(hitIds(search(sql, PERSON, "transit")), []);
    same(sql.all("SELECT chunkId FROM vectors"), []);
  },

  "a new index version re-indexes every note and cleared file once": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const role = fixtures.find((f) => f.path === "facts/roles/acme-intern-2025.md");
    ok(role);
    const created = mutate(sql, { op: "create", path: role.path, raw: role.raw, class: "normal" }, human);
    ok(created.status === "applied");
    const sha256 = uploadPdf(sql, key, PAGES.join("\f"), human, "transcript");
    equal(installFile(sql, key, fileJob(sql, sha256).id, text(PAGES), vectors(2), T0), "installed");
    sql.all("DELETE FROM jobs");
    sql.all("INSERT INTO meta (key, value) VALUES ('index', 'chunks-0')");
    equal(reindex(sql), true);
    const [sidecar] = sql.all<{ id: string }>("SELECT id FROM notes WHERE type = 'Document'");
    ok(sidecar);
    same(sql.all<{ kind: string; noteId: string }>("SELECT kind, noteId FROM jobs ORDER BY kind, noteId"), [
      { kind: "file", noteId: fileOwner(sha256) },
      ...[
        { kind: "index", noteId: created.noteId },
        { kind: "index", noteId: sidecar.id },
      ].toSorted((a, b) => a.noteId.localeCompare(b.noteId)),
    ]);
    same(sql.all("SELECT value FROM meta WHERE key = 'index'"), [{ value: INDEX_VERSION }]);
    equal(reindex(sql), false);
    equal(hitIds(search(sql, PERSON, "transit")).length, 1);

    sql.all("UPDATE files SET pipelineVersion = 2 WHERE sha256 = ?", sha256);
    sql.all("DELETE FROM jobs");
    sql.all("UPDATE meta SET value = 'chunks-0' WHERE key = 'index'");
    equal(reindex(sql), true);
    same(hitIds(search(sql, PERSON, "transit")), []);
    equal(installFile(sql, key, fileJob(sql, sha256).id, text(PAGES), vectors(2), T0), "installed");
    equal(hitIds(search(sql, PERSON, "transit")).length, 1);
  },

  "a PDF's compressed text passes, and an image compressed twice inside it doesn't": () => {
    equal(pdfHidesText(flatePdf(deflateSync("BT /F1 12 Tf (Semester 1 GPA 3.1) Tj ET"))), false);
    equal(pdfHidesText(flatePdf(deflateSync(deflateSync("q BI /W 8 /H 8 ID \u0000 EI Q")))), true);
  },

  "no more than IN_FLIGHT jobs are out at once, and the newest goes first": (sql, fixtures) => {
    record(sql, fixtures);
    const backlog = items(sql, IN_FLIGHT + 5, T0);
    const [fresh] = items(sql, 1, T0);
    const first = dueJobs(sql, T0 + 1_000);
    equal(first.length, IN_FLIGHT);
    equal(first[0]?.noteId, fresh);
    markDispatched(
      sql,
      first.map((job) => job.id),
      T0 + 1_000,
    );
    same(dueJobs(sql, T0 + 1_000), []);
    equal(nextWake(sql, T0 + 1_000), T0 + 1_000 + LEASE_MS);
    const [done] = first;
    ok(done);
    equal(
      finishJob(sql, done.id, () => {}),
      "installed",
    );
    equal(nextWake(sql, T0 + 1_000), T0 + 1_000);
    const [next, ...none] = dueJobs(sql, T0 + 1_000);
    same(none, []);
    ok(next && backlog.includes(next.noteId) && !first.some((job) => job.id === next.id));
    markDispatched(sql, [next.id], T0 + 1_000);
    const later = T0 + 1_000 + LEASE_MS;
    markDispatched(
      sql,
      dueJobs(sql, later).map((job) => job.id),
      later,
    );
    same(dueJobs(sql, later), []);
    equal(nextWake(sql, later), later + LEASE_MS);
  },

  "a note is indexed however many slow jobs are out, and they never take its place": (sql, fixtures) => {
    record(sql, fixtures);
    dueJobs(sql, T0);
    sql.all("DELETE FROM jobs");
    for (const id of items(sql, IN_FLIGHT + 5, T0)) enqueue(sql, "link", id, 1);
    const first = dueJobs(sql, T0);
    equal(first.filter(({ kind }) => SLOW[kind]).length, IN_FLIGHT);
    equal(first.filter(({ kind }) => !SLOW[kind]).length, IN_FLIGHT);
    markDispatched(
      sql,
      first.map((job) => job.id),
      T0,
    );
    const [done] = first.filter(({ kind }) => kind === "index");
    ok(done);
    finishJob(sql, done.id, () => {});
    const [fresh = ""] = items(sql, 1, T0);
    enqueue(sql, "link", fresh, 1);
    equal(nextWake(sql, T0), T0);
    same(
      dueJobs(sql, T0).map(({ kind, noteId }) => [kind, noteId]),
      [["index", fresh]],
    );

    // With the slow queue down, its waiting jobs wake nobody, and asking again for the notes that are out still does.
    const quick = dueJobs(sql, T0).map((job) => job.id);
    markDispatched(sql, quick, T0);
    const [read] = first.filter(({ kind }) => SLOW[kind]);
    ok(read);
    finishJob(sql, read.id, () => {});
    equal(nextWake(sql, T0 + 1), T0 + 1);
    equal(nextWake(sql, T0 + 1, new Set([true])), T0 + LEASE_MS);
  },

  "a job dispatched before a re-index never installs over it": (sql, fixtures) => {
    record(sql, fixtures);
    const role = fixtures.find((f) => f.path === "facts/roles/acme-intern-2025.md");
    ok(role);
    const created = mutate(sql, { op: "create", path: role.path, raw: role.raw, class: "normal" }, human);
    ok(created.status === "applied");
    const [old] = dueJobs(sql, T0);
    ok(old);
    markDispatched(sql, [old.id], T0);
    sql.all("INSERT INTO meta (key, value) VALUES ('index', 'chunks-0')");
    equal(reindex(sql), true);
    const stale = { family: "normal", header: "[Role]", text: "built the old way" } as const;
    equal(
      finishJob(sql, old.id, () => putChunks(sql, created.noteId, created.rev, [stale])),
      "dropped",
    );
    same(hitIds(search(sql, PERSON, "built the old way")), []);
    equal(dueJobs(sql, T0).length, 1);
  },

  "the nearest chunks from memory are the ones read from SQLite, whatever was indexed, hidden, edited or deleted since (property)":
    (sql) => {
      migrate(sql);
      const person = { actor: "human", now: T0 };
      let made = 0;
      const live: Array<{ id: string; rev: number; sensitive: boolean }> = [];
      const component = fc.integer({ min: -4, max: 4 });
      const stored = fc.oneof(
        fc.array(component, { minLength: 8, maxLength: 8 }),
        fc.array(component, { minLength: 8, maxLength: 8 }),
        fc.constant([0, 0, 0, 0, 0, 0, 0, 0]),
        fc.array(component, { minLength: 4, maxLength: 4 }),
      );
      const step = fc.oneof(
        fc.record({
          does: fc.constant("add" as const),
          type: fc.constantFrom("Fact", "Project"),
          sensitive: fc.boolean(),
        }),
        fc.record({
          does: fc.constant("index" as const),
          pick: fc.nat(),
          asItsClass: fc.boolean(),
          vectors: fc.array(stored, { maxLength: 4 }),
        }),
        fc.record({
          does: fc.constantFrom("hide" as const, "edit" as const, "delete" as const),
          pick: fc.nat(),
        }),
        fc.record({
          does: fc.constant("ask" as const),
          question: fc.array(fc.double({ min: -1, max: 1, noNaN: true }), { minLength: 8, maxLength: 8 }),
        }),
      );
      fc.assert(
        fc.property(fc.array(step, { maxLength: 14 }), (steps) => {
          for (const action of steps) {
            const note = "pick" in action ? live[action.pick % Math.max(live.length, 1)] : undefined;
            if (action.does === "add") {
              const id = ulid(T0 + ++made);
              const raw = `---\nid: ${id}\ntype: ${action.type}\ntitle: Note ${made}\n---\nBody\n`;
              const cls = action.sensitive ? "sensitive" : "normal";
              applied(mutate(sql, { op: "create", path: `notes/n${made}.md`, raw, class: cls }, person));
              live.push({ id, rev: 1, sensitive: action.sensitive });
            } else if (action.does === "ask") {
              for (const principal of [
                PERSON,
                { sensitive: false },
                { sensitive: false, types: ["Fact"] },
                { sensitive: true, types: ["Project"] },
              ]) {
                const families = principal.sensitive
                  ? (["normal", "sensitive"] as const)
                  : (["normal"] as const);
                const types = "types" in principal ? JSON.stringify(principal.types) : null;
                same(
                  nearestHeld(sql, principal, families, types, action.question),
                  nearestStreamed(sql, principal, families, types, action.question),
                  JSON.stringify([steps, principal]),
                );
              }
            } else if (!note) {
              continue;
            } else if (action.does === "index") {
              const family = note.sensitive === action.asItsClass ? "sensitive" : "normal";
              putChunks(
                sql,
                note.id,
                note.rev,
                action.vectors.map((vector, i) => ({
                  family,
                  header: "Note",
                  text: `chunk ${i}`,
                  vector: quantize(vector),
                })),
              );
            } else if (action.does === "hide" && !note.sensitive) {
              applied(
                mutate(
                  sql,
                  { op: "classify", noteId: note.id, baseRev: note.rev, class: "sensitive" },
                  person,
                ),
              );
              Object.assign(note, { rev: note.rev + 1, sensitive: true });
            } else if (action.does === "edit") {
              const ops = [{ op: "set" as const, path: ["tags"], value: [`t${++made}`] }];
              applied(mutate(sql, { op: "patch", noteId: note.id, baseRev: note.rev, ops }, person));
              note.rev++;
            } else if (action.does === "delete") {
              applied(mutate(sql, { op: "delete", noteId: note.id, baseRev: note.rev }, person));
              live.splice(live.indexOf(note), 1);
            }
          }
        }),
        { numRuns: 120, includeErrorInReport: true },
      );
    },
};
