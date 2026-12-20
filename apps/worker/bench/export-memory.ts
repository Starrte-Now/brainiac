// `node --expose-gc apps/worker/bench/export-memory.ts [--files 20] [--mb 5]`: the memory one export's build needs,
// measured in Node on the record's own code path (archivePieces, age, the part uploader), since workerd reports no
// heap of its own and its resident memory also counts Miniflare's local R2. With --expose-gc, garbage is collected
// before each file, so the peak is what the build holds. Files are sealed as the record seals
// them and read back as fresh copies, as R2 hands them; the largest upload (25 MB) is always among them. Prints the
// peak rise in heap plus array buffers over the run. docs/operations/03_exports.md records a run.
import { parseArgs } from "node:util";

import { archivePieces, encryptExport, newExportKey, seal, streamOf, unseal } from "@kipi/base";
import type { RecordSnapshot, SnapshotFile } from "@kipi/base";

import { uploadParts } from "../src/export-upload.ts";

const { values } = parseArgs({
  options: { files: { type: "string", default: "20" }, mb: { type: "string", default: "5" } },
});
const MB = 1024 * 1024;
const key = crypto.getRandomValues(new Uint8Array(32));
const storage = new Map<string, Uint8Array>();
const files: Array<SnapshotFile> = [];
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
  files.push({
    sha256,
    r2Key: sha256,
    bytes,
    mime: "image/jpeg",
    class: "vault",
    path: `files/${i}.jpg`,
    name: null,
  });
}
const snapshot: RecordSnapshot = {
  seq: 1,
  at: Date.UTC(2026, 10, 15),
  schemaVersion: 1,
  tables: [{ table: "notes", file: "record/notes.jsonl", rows: 0, text: "" }],
  notes: [],
  files,
};

const used = () => {
  const m = process.memoryUsage();
  return m.heapUsed + m.arrayBuffers;
};
globalThis.gc?.();
const before = used();
let peak = before;
const sampler = setInterval(() => (peak = Math.max(peak, used())), 2);
const t0 = performance.now();
const { recipient } = await newExportKey();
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
    files: sizes.length,
    inputMB: Math.round(sizes.reduce((a, b) => a + b, 0) / MB),
    archiveMB: Math.round(archive.bytes / MB),
    parts,
    seconds: ((performance.now() - t0) / 1000).toFixed(1),
    peakRiseMB: Math.round((peak - before) / MB),
  }),
);
