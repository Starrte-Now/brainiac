// Repro for #298, run in the pinned Bun by repro-298.test.ts. The retrieval eval's CV upload goes into a record
// through its own upload and install path; the cloud finds its page text, then a real daemon syncs the record, the
// laptop goes offline, and neither the local copy (state.db) nor the local index (index.db) holds any page text.
// It passes on main by asserting today's behaviour: offline search can't answer the four upload-only questions.
import { deepStrictEqual as same, equal, ok } from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { callTool, chunkNote, getFile, listNotes, putChunks } from "@brainiac/base";

import { CASES, addFiles, FILES } from "../../../evals/retrieval/cases.ts";
import { Daemon } from "../src/daemon.ts";
import { openIndex } from "../src/index-db.ts";
import { localCopy, tokenKey } from "../src/offline.ts";
import { TestRecord } from "./record.ts";

const N = "01M6AAAAAAAAAAAAAAAAAAA298";
const CV = "cv-2024.pdf";
// A phrase only the CV's printed pages hold.
const PHRASE = "birdwatching";

async function repro() {
  // The four questions the eval answers only from the uploaded CV.
  const uploadOnly = CASES.filter((c) => c.answers.length > 0 && c.answers.every((a) => a === `file:${CV}`));
  same(
    uploadOnly.map((c) => [c.id, c.kind, c.question, c.search]),
    [
      ["cv-hobbies", "control", "What hobbies did I put on my old CV?", "hobbies CV"],
      ["birdwatcher", "variant", "Am I a birdwatcher?", "birdwatcher"],
      [
        "weekend-tutoring",
        "partial",
        "Did I have a weekend tutoring job at a library?",
        "weekend tutoring job library",
      ],
      ["free-time", "guard", "What do I do in my free time?", "pastimes leisure"],
    ],
  );
  ok(FILES.find((f) => f.name === CV)?.read.pages?.some((page) => page.includes(PHRASE)));

  const record = new TestRecord();
  record.seed(N, "notes/hobbies.md", "Nothing about pastimes here.\n");
  for (const note of listNotes(record.sql)) putChunks(record.sql, note.id, note.rev, chunkNote(note));
  addFiles(record.sql, Date.UTC(2026, 11, 19));
  const files = record.sql.all<{ sha256: string; name: string }>("SELECT sha256, name FROM files");
  const cv = files.find((f) => f.name === CV);
  ok(cv);
  const file = getFile(record.sql, cv.sha256);
  ok(file);
  const pageChunks = record.sql.all<{ page: number }>(
    "SELECT page FROM chunks WHERE fileSha = ? ORDER BY page",
    cv.sha256,
  );
  ok(pageChunks.length > 0, "the cloud indexed the CV's pages");

  // The CV stays unclassified (its checks say "unreadable": a headshot beside its text), so its pages are searched
  // at the sensitive class (search.ts FILE_CLASS): only a connection with the sensitive scope finds them. That is the
  // widest reader, on a device that keeps sensitive notes, so the copy could hold the most it ever would.
  const connection = record.asConnection(true);
  const token = "brn_e0a1_repro298";
  const now = Date.UTC(2026, 11, 19);
  const online = { actor: `connection:${connection.id}`, connection, now };
  const cloud = callTool(record.sql, "search", { text: PHRASE }, online);
  ok(cloud.ok, JSON.stringify(cloud));
  const cloudHits = (cloud.value as { hits: Array<Record<string, unknown>> }).hits;
  ok(
    cloudHits.some((hit) => "file" in hit),
    `the connection finds the CV page online: ${JSON.stringify(cloudHits)}`,
  );

  const root = realpathSync(mkdtempSync(join(tmpdir(), "brainiac-repro-298-")));
  try {
    const daemon = await Daemon.start({
      root,
      deviceId: "laptop",
      connect: record.connect,
      debounceMs: 20,
      tokenKey: tokenKey(token),
      keepSensitive: true,
    });
    const read = (path: string) =>
      existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : undefined;
    for (let events = 0; read("notes/hobbies.md") !== record.note(N)?.raw; events++) {
      if (events > 2_000) throw new Error("never synced");
      await Promise.race([daemon.nextBatch(), record.nextEvent()]);
    }
    daemon.stop(); // the laptop goes offline

    // The local index has notes only: no chunk with a file or a page.
    const { index } = openIndex(join(root, ".brainiac", "index.db"));
    const indexChunks = index.sql.all<{ n: number; pages: number }>(
      "SELECT count(*) AS n, count(fileSha) AS pages FROM chunks",
    )[0];
    index.close();
    ok((indexChunks?.n ?? 0) > 0, "index.db holds the note's chunks");
    equal(indexChunks?.pages, 0, "index.db holds no file page");
    // Nothing under the vault, .brainiac included, holds the CV's page text.
    const holding = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((path) => {
      try {
        return readFileSync(join(root, path)).includes(PHRASE);
      } catch {
        return false;
      }
    });
    same(holding, [], "no local file holds the page text");

    // Offline search over the copy: no page hits for any of the four upload questions.
    const copy = localCopy({ vault: root, deviceId: "laptop", token, keepSensitive: true, now: () => now });
    const offline: Record<string, { mode: unknown; hits: number; pageHits: number }> = {};
    for (const text of [PHRASE, ...uploadOnly.map((c) => c.search)]) {
      const answer = await copy.call("search", { text });
      ok(answer.ok, JSON.stringify(answer));
      const value = answer.value as { mode: unknown; hits: Array<Record<string, unknown>> };
      offline[text] = {
        mode: value.mode,
        hits: value.hits.length,
        pageHits: value.hits.filter((hit) => "file" in hit).length,
      };
      equal(offline[text].pageHits, 0, `no page hit offline for "${text}"`);
    }
    copy.close();
    return {
      uploadOnly: uploadOnly.map((c) => c.id),
      cv: {
        class: file.class,
        checks: file.checks,
        textRead: file.textRead,
        pages: pageChunks.map((c) => c.page),
      },
      cloudPageHits: cloudHits.filter((hit) => "file" in hit).length,
      indexChunks,
      offline,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  console.log(JSON.stringify({ ok: true, seen: await repro() }));
} catch (error) {
  console.log(
    JSON.stringify({
      ok: false,
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    }),
  );
}
process.exit(0);
