// `node --expose-gc --max-old-space-size=48 apps/worker/bench/export-memory.ts [--files 20] [--mb 5] [--revisions 4000] [--kb 9]`: the
// memory one export needs, measured in Node on the record's own code path (the snapshot copied in SQLite at
// approval, archivePieces reading it back a page at a time, age, the part uploader), since workerd reports no heap
// of its own and its resident memory also counts Miniflare's local R2. The record has 100 notes, `revisions` kept
// revisions and as many audit rows of about `kb` KB each, and `files` stored files of `mb` MB plus one of 25 MB (the
// largest upload), sealed as the record seals them and read back as fresh copies, as R2 hands them. With
// --expose-gc, garbage is collected before each file, and the 48 MB heap cap makes V8 collect the rest as it goes,
// so the peak is what the build holds, not garbage it hadn't got to; the run finishing under the cap is itself the
// proof. Prints the peak rise in heap plus array buffers at approval and over the build. docs/operations/03_exports.md
// records a run.
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

import {
  archivePieces,
  encryptExport,
  migrate,
  mutate,
  newExportKey,
  requestExport,
  seal,
  storedSnapshot,
  streamOf,
  unseal,
} from "@kipi/base";
import { nodeSql } from "@kipi/base/node";

import { uploadParts } from "../src/export-upload.ts";

const { values } = parseArgs({
  options: {
    files: { type: "string", default: "20" },
    mb: { type: "string", default: "5" },
    revisions: { type: "string", default: "4000" },
    kb: { type: "string", default: "9" },
  },
});
const MB = 1024 * 1024;
const T0 = Date.UTC(2026, 10, 15);
const human = { actor: "human", now: T0 } as const;
const used = () => {
  const m = process.memoryUsage();
  return m.heapUsed + m.arrayBuffers;
};

const sql = nodeSql(new DatabaseSync(":memory:"));
migrate(sql);
const text = (n: number, seed: number) =>
  Array.from({ length: n }, (_, i) => String.fromCharCode(97 + ((i * 7 + seed) % 26))).join("");
const ids: Array<string> = [];
for (let i = 0; i < 100; i++) {
  const id = `01M7${String(i).padStart(22, "0")}`;
  const made = mutate(
    sql,
    {
      op: "create",
      path: `notes/n${i}.md`,
      raw: `---\nid: ${id}\ntype: Note\ntitle: Note ${i}\n---\n\n${text(2000, i)}\n`,
      class: "normal",
    },
    human,
  );
  if (made.status !== "applied") throw new Error(JSON.stringify(made));
  ids.push(id);
}
const kb = Number(values.kb) * 1024;
for (let i = 0; i < Number(values.revisions); i++) {
  sql.all(
    "INSERT INTO revisions (noteId, rev, raw, patch, actor, at) VALUES (?, ?, ?, '[]', 'human', ?)",
    ids[i % ids.length] ?? "",
    1000 + i,
    text(kb, i),
    T0,
  );
  sql.all(
    "INSERT INTO audit (at, actor, tool, noteIds) VALUES (?, 'agent', 'search', ?)",
    T0 + i,
    JSON.stringify([text(kb, i + 1)]),
  );
}
const key = crypto.getRandomValues(new Uint8Array(32));
const storage = new Map<string, Uint8Array>();
const sizes = [...Array.from({ length: Number(values.files) }, () => Number(values.mb) * MB), 25 * MB];
for (const [i, bytes] of sizes.entries()) {
  const sha256 = i.toString(16).padStart(64, "0");
  storage.set(
    sha256,
    seal(
      key,
      new Uint8Array(bytes).map((_, j) => (j * (i + 3)) % 251),
      `file:${sha256}`,
    ),
  );
  sql.all(
    "INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path) VALUES (?, ?, 'image/jpeg', ?, 'vault', 1, ?)",
    sha256,
    sha256,
    bytes,
    `documents/files/${i}.jpg`,
  );
}
const tablesMB =
  (sql.all<{ n: number }>("SELECT sum(length(raw)) + 0 AS n FROM revisions")[0]?.n ?? 0) / MB +
  (sql.all<{ n: number }>("SELECT sum(length(noteIds)) + 0 AS n FROM audit")[0]?.n ?? 0) / MB;

const { recipient } = await newExportKey();
globalThis.gc?.();
let before = used();
const asked = requestExport(sql, "b", recipient, human);
if (!("challenge" in asked)) throw new Error(JSON.stringify(asked));
const a0 = performance.now();
const started = requestExport(sql, "b", recipient, human, {
  challenge: asked.challenge,
  signature: { credentialId: "bench", counter: 1, assertion: "{}" },
});
const approveMs = performance.now() - a0;
const approveRiseMB = Math.round((used() - before) / MB);
if (!("export" in started)) throw new Error(JSON.stringify(started));
const snapshot = storedSnapshot(sql, started.export.id);
if (!snapshot) throw new Error("no snapshot");

globalThis.gc?.();
before = used();
let peak = before;
const sampler = setInterval(() => (peak = Math.max(peak, used())), 2);
const t0 = performance.now();
let parts = 0;
const archive = await uploadParts(
  {
    uploadPart: async (n: number) => {
      parts++;
      peak = Math.max(peak, used());
      return { partNumber: n, etag: String(n) };
    },
    complete: async () => ({}) as R2Object,
  },
  await encryptExport(
    recipient,
    streamOf(
      archivePieces(
        snapshot,
        async (file) => {
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
          // Collected before each file, so the peak is what the build holds, not garbage V8 hadn't got to.
          globalThis.gc?.();
          const sealed = storage.get(file.sha256)?.slice();
          return sealed && unseal(key, sealed, `file:${file.sha256}`);
        },
        () => (peak = Math.max(peak, used())),
      ),
    ),
  ),
);
clearInterval(sampler);
console.log(
  JSON.stringify({
    tablesMB: Math.round(tablesMB),
    files: sizes.length,
    filesMB: Math.round(sizes.reduce((a, b) => a + b, 0) / MB),
    approveMs: Math.round(approveMs),
    approveRiseMB,
    archiveMB: Math.round(archive.bytes / MB),
    parts,
    buildSeconds: ((performance.now() - t0) / 1000).toFixed(1),
    buildPeakRiseMB: Math.round((peak - before) / MB),
  }),
);
