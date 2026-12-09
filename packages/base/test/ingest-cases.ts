// Conformance cases for ingest: a PDF's extracted text goes through the vault's checks before anything is
// indexed, a cleared file's pages are searched only by who may see them, results for an older revision never
// install, and vectors are stored as int8 with their model. cases.ts runs them on both engines.
import { deepStrictEqual as same, equal, ok } from "node:assert/strict";
import { deflateSync } from "node:zlib";

import { ulid } from "@brainiac/core";
import fc from "fast-check";

import {
  classifyFile,
  connect,
  dataKey,
  dequantize,
  dueJobs,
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

// The fixture student's passport, issued by ICAO's specimen state Utopia (UTO): nobody real.
const MRZ = "P<UTOKARIM<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<\nXK12345679UTO0103141F3105043<<<<<<<<<<<<<<04\n";
// What OCR reads of that passport's printed zone, above its MRZ.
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

/** A PDF as the DO records it: sealed, no text until a `file` job extracts it. */
function uploadPdf(sql: Sql, key: Uint8Array, content: string, ctx: Context, kind?: string) {
  const bytes = Buffer.from(`%PDF-1.7\n${content}`);
  const { sha256 } = sealFile(key, bytes);
  const upload = { sha256, r2Key: `blobs/test/${sha256}`, mime: "application/pdf", bytes: bytes.length };
  const result = recordUpload(sql, key, { ...upload, text: undefined, ...(kind && { kind }) }, ctx);
  ok("file" in result, JSON.stringify(result));
  return sha256;
}

/** A photo as the DO records it: sealed, unread until a `file` job reads it with OCR. */
function uploadImage(sql: Sql, key: Uint8Array, content: string, ctx: Context, kind?: string) {
  const bytes = Buffer.from(`\u00ff\u00d8${content}`, "latin1");
  const { sha256 } = sealFile(key, bytes);
  const upload = { sha256, r2Key: `blobs/test/${sha256}`, mime: "image/jpeg", bytes: bytes.length };
  const result = recordUpload(sql, key, { ...upload, text: undefined, ...(kind && { kind }) }, ctx);
  ok("file" in result, JSON.stringify(result));
  return sha256;
}

/** The file's pending job, as the consumer gets it. */
function fileJob(sql: Sql, sha256: string) {
  const job = dueJobs(sql, T0).find((j) => j.noteId === fileOwner(sha256));
  ok(job, "no file job");
  const input = jobInput(sql, job.id);
  ok(input && "file" in input);
  return { id: job.id, file: input.file };
}

const text = (pages: ReadonlyArray<string>) => ({ text: pages.join("\n"), pages });
// One vector per page, as the consumer embeds `chunkFile`'s chunks.
const vectors = (n: number) => Array.from({ length: n }, (_, i) => quantize([i + 1, -0.5, 0.25]));

/** A one-stream PDF, as far as `pdfHidesText` reads one. */
const flatePdf = (stream: Uint8Array) =>
  Buffer.concat([
    Buffer.from("%PDF-1.7\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n"),
    stream,
    Buffer.from("\nendstream\n"),
  ]);

/** Fails unless a write was applied. */
const applied = (result: { readonly status: string }) =>
  equal(result.status, "applied", JSON.stringify(result));

export const ingestCases: Record<string, Case> = {
  "a PDF is extracted before its checks run, and only a cleared one's pages are searched": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    const sha256 = uploadPdf(sql, key, PAGES.join("\f"), human, "transcript");
    // Nothing has read it yet: unclassified, and a job to extract it.
    same([getFile(sql, sha256)?.checks, getFile(sql, sha256)?.class], ["unreadable", "unclassified"]);
    const job = fileJob(sql, sha256);
    equal(mayClear(job.file), true);
    same(hitIds(search(sql, PERSON, "transit")), []);

    equal(installFile(sql, key, job.id, text(PAGES), vectors(2), T0), "installed");
    const file = getFile(sql, sha256);
    same([file?.checks, file?.class, file?.pages], ["clean", "sensitive", 2]);
    // Cleared files are sensitive: the person finds the page, a connection without the scope finds nothing.
    same(
      search(sql, PERSON, "transit").hits.map((hit) => ("page" in hit ? [hit.fileSha, hit.page] : hit)),
      [[sha256, 2]],
    );
    same(hitIds(search(sql, AGENT, "transit")), []);
    same(hitIds(search(sql, { sensitive: true, types: ["Education"] }, "transit")), []);
    // Stored as int8 with the model, one per page.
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

  "what extraction finds keeps a PDF in the vault, and its passport is written as the uploader": (
    sql,
    fixtures,
  ) => {
    const key = record(sql, fixtures);
    // An agent's upload waits as a proposal, as it would have at upload time.
    const floor = connect(sql, { kind: "cli" }, T0);
    const signed = { credentialId: "passkey-1", counter: 1, assertion: "{}" };
    const granted = grant(sql, { ...floor, connectionId: floor.id, sensitive: true }, signed);
    ok("connection" in granted, JSON.stringify(granted));
    const agent = granted.connection;
    const via: Context = { actor: `connection:${agent.id}`, connection: agent, now: T0 };
    const other = uploadPdf(sql, key, `Passport\n${MRZ}`, via);
    equal(installFile(sql, key, fileJob(sql, other).id, text([`Passport\n${MRZ}`]), [], T0), "installed");
    same([getFile(sql, other)?.class, getFile(sql, other)?.noteId], ["vault", null]);
    // The upload's sidecar note waits too, and so does the passport's.
    same(
      sql.all<{ actor: string }>("SELECT actor FROM proposals WHERE status = 'open'").map((p) => p.actor),
      [via.actor, via.actor],
    );

    const sha256 = uploadPdf(sql, key, MRZ, human);
    const job = fileJob(sql, sha256);
    // Unconfirmed, so the consumer embeds nothing.
    equal(mayClear(job.file), false);
    equal(installFile(sql, key, job.id, text([MRZ]), [], T0), "installed");
    const file = getFile(sql, sha256);
    same([file?.checks, file?.findings, file?.class], ["found", '["mrz"]', "vault"]);
    // The person's own upload writes the note; the agent's proposal never took its path.
    ok(file?.noteId);
    same(hitIds(search(sql, PERSON, "UTO")), []);
    // Confirming any kind keeps it there, and nothing is indexed.
    ok("file" in classifyFile(sql, sha256, "transcript", human));
    equal(getFile(sql, sha256)?.class, "vault");
    same(sql.all("SELECT id FROM chunks WHERE noteId = ?", fileOwner(sha256)), []);
    // What the checks found means the job embeds nothing next time.
    const vaulted = getFile(sql, sha256);
    ok(vaulted);
    equal(mayClear(vaulted), false);

    // A later extraction (a new pipeline) of the agent's passport doesn't parse it again: its proposal waits.
    sql.all("UPDATE files SET pipelineVersion = 0 WHERE sha256 = ?", other);
    reindex(sql);
    equal(installFile(sql, key, fileJob(sql, other).id, text([`Passport\n${MRZ}`]), [], T0), "installed");
    // Its sidecar's proposal and its passport's, still the only two.
    equal(sql.all("SELECT id FROM proposals WHERE status = 'open'").length, 2);
  },

  "a page that needs reading keeps the whole file unclassified": (sql, fixtures) => {
    const key = record(sql, fixtures);
    const sha256 = uploadPdf(sql, key, `${PAGES[0]}\f`, human, "transcript");
    const job = fileJob(sql, sha256);
    // Page 2's text came out garbled: what it says isn't what the checks read.
    equal(
      installFile(sql, key, job.id, text([PAGES[0] ?? "", "\uFFFD\uFFFD 3.\uFFFD"]), vectors(1), T0),
      "installed",
    );
    same([getFile(sql, sha256)?.checks, getFile(sql, sha256)?.class], ["unreadable", "unclassified"]);
    same(hitIds(search(sql, PERSON, "Northvale")), []);
    // So is a PDF with no text at all: outlines, say, which the checks can't read.
    const outlines = uploadPdf(sql, key, "\f", human, "transcript");
    equal(installFile(sql, key, fileJob(sql, outlines).id, text(["\n", "\n\n"]), [], T0), "installed");
    equal(getFile(sql, outlines)?.class, "unclassified");
    // A blank page among pages with text is read.
    const blank = uploadPdf(sql, key, `${PAGES[0]}\f\f`, human, "transcript");
    equal(
      installFile(sql, key, fileJob(sql, blank).id, text([PAGES[0] ?? "", "\n"]), vectors(1), T0),
      "installed",
    );
    equal(getFile(sql, blank)?.class, "sensitive");
    // Text that isn't in toMarkdown's page shape is unread too.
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
    // A phone photo of a transcript the person named: OCR found nothing, but it can't vouch it saw everything.
    const photo = uploadImage(sql, key, "photo of a transcript", human, "transcript");
    const read = { text: undefined, pages: undefined, ocr: [{ text: transcript, printed: "" }] };
    equal(installFile(sql, key, fileJob(sql, photo).id, read, [], T0), "installed");
    same([getFile(sql, photo)?.checks, getFile(sql, photo)?.class], ["unreadable", "unclassified"]);
    // Its text was for the checks: search holds none of it.
    same(hitIds(search(sql, PERSON, "Northvale")), []);
    same(sql.all("SELECT id FROM chunks WHERE noteId = ?", fileOwner(photo)), []);
    // Even given pages, a photo isn't read.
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

    // What OCR does read is checked: one digit misread fails mod 97, which OCR's text doesn't need.
    const statement = uploadImage(sql, key, "photo of a statement", human, "transcript");
    const iban = {
      text: undefined,
      pages: undefined,
      ocr: [{ text: "Bank statement\nIBAN GB29 NWBK 6016 1331 9268 18", printed: "" }],
    };
    equal(installFile(sql, key, fileJob(sql, statement).id, iban, [], T0), "installed");
    same([getFile(sql, statement)?.findings, getFile(sql, statement)?.class], ['["iban"]', "vault"]);

    // A scanned PDF: no text layer, so unread, whatever OCR found in its scan.
    const scan = uploadPdf(sql, key, "\f", human, "transcript");
    const scanned = { text: "\n\n", pages: ["\n", "\n"], ocr: [{ text: transcript, printed: "" }] };
    equal(installFile(sql, key, fileJob(sql, scan).id, scanned, [], T0), "installed");
    equal(getFile(sql, scan)?.class, "unclassified");

    // A photographed passport: vaulted, and its MRZ (which OCR read) parsed into a note, its number into the vault.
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
    // The sex, one letter, nothing confirms: it's left for the person, though the page prints it.
    ok(note.raw.includes("KARIM") && !note.raw.includes("sex:") && !note.raw.includes("XK1234567"), note.raw);

    // A name the printed zone doesn't say too was misread in the MRZ (no check digit covers it): it's left out.
    const misread = uploadImage(sql, key, "another passport photo", human);
    // A second passport (number and expiry its own, so its note has its own path), its surname and nationality
    // misread.
    const karin =
      "P<UTOKARIN<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<\nXK12345680UTD0103141F3205046<<<<<<<<<<<<<<<2\n";
    const misreadOcr = {
      text: undefined,
      pages: undefined,
      // The English pass's reading of the MRZ (fillers as letters, spaced out, in fragments) is in the text, but only
      // the printed zone above the MRZ confirms anything, so `KARIN` and `UTD` aren't.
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
    // The issuer, which no check digit covers either, must be printed too: unseen (or nothing printed, as for a
    // picture of two passports), no note is written, and the file stays in the vault for its MRZ.
    const unprinted = uploadImage(sql, key, "a third passport photo", human);
    // Nor from another image of the same file: each passport is confirmed against its own image.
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
      // A CV with a headshot: its text is all read and clean, and the picture isn't read at all.
      const cv = { ...text(PAGES), more: true };
      const sha256 = uploadPdf(sql, key, PAGES.join("\f"), human);
      equal(installFile(sql, key, fileJob(sql, sha256).id, cv, [], T0), "installed");
      const unclassified = () => {
        const file = getFile(sql, sha256);
        return [file?.class, file?.checks, file?.textRead];
      };
      same(unclassified(), ["unclassified", "unreadable", 1]);
      // Nobody said what it is yet: nothing is searched.
      same(hitIds(search(sql, PERSON, "transit")), []);

      // The person confirms it: the file stays where it was, and its job indexes the pages.
      ok("file" in classifyFile(sql, sha256, "cv", human));
      const job = fileJob(sql, sha256);
      equal(mayClear(job.file), true);
      equal(installFile(sql, key, job.id, cv, vectors(2), T0), "installed");
      same(unclassified(), ["unclassified", "unreadable", 2]);
      const pagesOf = (who: Parameters<typeof search>[1], vector?: ReadonlyArray<number>) =>
        search(sql, who, "transit", vector ? { vector } : {}).hits.flatMap((hit) =>
          "page" in hit ? [[hit.fileSha, hit.page]] : [],
        );
      // As sensitive: the person, by words and by meaning; no connection without the scope, none under a type scope.
      same(pagesOf(PERSON), [[sha256, 2]]);
      same(pagesOf(PERSON, [2, -0.5, 0.25])[0], [sha256, 2]);
      // By meaning on both vector paths: a record too large to hold its vectors reads them from SQLite.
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
      // A connection is told no more about the file itself than before, only that its text is searched.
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

      // Said to be a kind that prints secrets, it leaves search in the same transaction.
      classifyFile(sql, sha256, "bank-statement", human);
      equal(getFile(sql, sha256)?.class, "vault");
      same(pagesOf(PERSON), []);
      // And the person isn't told confirming would make it searchable.
      const vaulted = getFile(sql, sha256);
      const seen = vaulted && viewFile(undefined, vaulted);
      ok(seen && !("text" in seen), JSON.stringify(seen));

      // What the checks find in its text keeps it in the vault, picture or not.
      const iban = uploadPdf(sql, key, "statement", human, "cv");
      const found = { ...text(["CV\nIBAN: DE89 3704 0044 0532 0130 00"]), more: true };
      equal(installFile(sql, key, fileJob(sql, iban).id, found, [], T0), "installed");
      same([getFile(sql, iban)?.class, getFile(sql, iban)?.textRead], ["vault", 0]);
      // A page that needs reading leaves none of it searched, and so does a text layer its pages don't print (a scan
      // with its software's reading under it), which comes without pages.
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

      // One confirmed before this rule, read since or still waiting for its first extraction, has no consent (the
      // migration leaves it 0): it waits, and confirming it again hands agents its text, so that needs a passkey.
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
      // Tightening it back needs nothing.
      ok("file" in classifyFile(sql, older, "passport", human));
      same(hitIds(search(sql, PERSON, "orienteering")), []);

      // Nor does a kind changed on such a file before its text is read hand its text over once it is.
      const unread = uploadPdf(sql, key, "unread CV", human, "cv");
      sql.all("UPDATE files SET textConsent = 0 WHERE sha256 = ?", unread);
      ok("file" in classifyFile(sql, unread, "resume", human));
      const unreadCv = { ...text(["Hobbies: rowing"]), more: true };
      equal(installFile(sql, key, fileJob(sql, unread).id, unreadCv, vectors(1), T0), "installed");
      same([getFile(sql, unread)?.textConsent, getFile(sql, unread)?.textRead], [0, 1]);
      same(hitIds(search(sql, PERSON, "rowing")), []);

      // The person uploading the same bytes again with a kind is a first confirmation, and consents.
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
    // A table with no numbers would need reading in a PDF; in plain text every byte is there.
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
    // Tightening needs no passkey, and no job has run since.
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
    // A record whose index an older version built.
    sql.all("INSERT INTO meta (key, value) VALUES ('index', 'chunks-0')");
    equal(reindex(sql), true);
    // The file's sidecar note is a note like any other.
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
    // Re-indexed by the same extraction, it stays searched while its job runs.
    equal(hitIds(search(sql, PERSON, "transit")).length, 1);

    // Read by an older extraction, it leaves search in the same transaction, until this one judges it again.
    sql.all("UPDATE files SET pipelineVersion = 2 WHERE sha256 = ?", sha256);
    sql.all("DELETE FROM jobs");
    sql.all("UPDATE meta SET value = 'chunks-0' WHERE key = 'index'");
    equal(reindex(sql), true);
    same(hitIds(search(sql, PERSON, "transit")), []);
    equal(installFile(sql, key, fileJob(sql, sha256).id, text(PAGES), vectors(2), T0), "installed");
    equal(hitIds(search(sql, PERSON, "transit")).length, 1);
  },

  // The PDF check opens streams with node:zlib, which must behave the same in workerd and Bun.
  "a PDF's compressed text passes, and an image compressed twice inside it doesn't": () => {
    equal(pdfHidesText(flatePdf(deflateSync("BT /F1 12 Tf (Semester 1 GPA 3.1) Tj ET"))), false);
    equal(pdfHidesText(flatePdf(deflateSync(deflateSync("q BI /W 8 /H 8 ID \u0000 EI Q")))), true);
  },

  "no more than IN_FLIGHT jobs are out at once, and the newest goes first": (sql, fixtures) => {
    record(sql, fixtures);
    const created = (n: number, now: number) =>
      Array.from({ length: n }, (_, i) => {
        const id = ulid(now);
        const raw = `---\nid: ${id}\ntype: InboxItem\n---\nItem ${i}\n`;
        const path = `inbox/${id.toLowerCase()}.md`;
        const made = mutate(sql, { op: "create", path, raw, class: "normal" }, { ...human, now });
        ok(made.status === "applied");
        return made.noteId;
      });
    // A backlog (a re-index, say), then an upload a moment later.
    const backlog = created(IN_FLIGHT + 5, T0);
    const [fresh] = created(1, T0);
    const first = dueJobs(sql, T0 + 1_000);
    equal(first.length, IN_FLIGHT);
    equal(first[0]?.noteId, fresh);
    markDispatched(
      sql,
      first.map((job) => job.id),
      T0 + 1_000,
    );
    // Full: nothing more goes out, and the record wakes when a lease runs out, not at once.
    same(dueJobs(sql, T0 + 1_000), []);
    equal(nextWake(sql, T0 + 1_000), T0 + 1_000 + LEASE_MS);
    // An install makes room for one more, from what is still waiting.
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
    // Later, the first jobs' leases ran out while newer ones fill the queue: those are due, but can't go until
    // there's room, so the record doesn't wake for them over and over.
    const later = T0 + 1_000 + LEASE_MS;
    markDispatched(
      sql,
      dueJobs(sql, later).map((job) => job.id),
      later,
    );
    same(dueJobs(sql, later), []);
    equal(nextWake(sql, later), later + LEASE_MS);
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
    // Same note, same revision: only the job the re-index made may install.
    const stale = { family: "normal", header: "[Role]", text: "built the old way" } as const;
    equal(
      finishJob(sql, old.id, () => putChunks(sql, created.noteId, created.rev, [stale])),
      "dropped",
    );
    same(hitIds(search(sql, PERSON, "built the old way")), []);
    equal(dueJobs(sql, T0).length, 1);
  },

  // Search holds a record's vectors in memory between questions. Whatever happens to the record in between, that
  // must answer exactly what reading every vector from SQLite for the question answers: the same chunks, in the
  // same order, with the same marks, for the person, an agent and a connection scoped to one type.
  "the nearest chunks from memory are the ones read from SQLite, whatever was indexed, hidden, edited or deleted since (property)":
    (sql) => {
      migrate(sql);
      const person = { actor: "human", now: T0 };
      let made = 0;
      const live: Array<{ id: string; rev: number; sensitive: boolean }> = [];
      const component = fc.integer({ min: -4, max: 4 });
      /** A chunk's vector: usually as wide as the question, sometimes not, sometimes all zeros. */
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
          // Indexed as the note's class says, or (a job that raced a change of class) as the other family.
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
