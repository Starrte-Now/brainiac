// A record export end to end, outside any server: the fixture record snapshotted, its archive built and encrypted
// with age, then decrypted and checked the way a person checks one offline, and its contents counted again by a
// reader that isn't ours (the system's `unzip`, when there is one). Damage of every kind (a missing file, a cut-short
// download, a changed byte, a different key) must fail, never pass.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vite-plus/test";

import {
  archivePieces,
  decryptExport,
  encryptExport,
  fileEntry,
  mutate,
  newExportKey,
  noteEntry,
  readZip,
  requestExport,
  storedSnapshot,
  streamOf,
  verifyExport,
  ZipWriter,
} from "../src/index.ts";
import type { RecordSnapshot, SnapshotFile } from "../src/index.ts";
import { nodeSql } from "../src/node.ts";
import { fixtures } from "./fixtures.ts";
import { record, signature } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human = { actor: "human", now: T0 };

/**
 * The fixture record with an edit, a trashed note and two stored files, one vault-class; and their bytes. `audit`
 * adds that many rows of agent activity, about 3 KB each.
 */
async function source(audit = 0) {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  const ids = record(sql, fixtures);
  const rev = (id: string) => sql.all<{ rev: number }>("SELECT rev FROM notes WHERE id = ?", id)[0]?.rev ?? 0;
  expect(
    mutate(
      sql,
      {
        op: "patch",
        noteId: ids.role,
        baseRev: rev(ids.role),
        ops: [{ op: "set", path: ["title_short"], value: "Intern" }],
      },
      human,
    ).status,
  ).toBe("applied");
  expect(mutate(sql, { op: "delete", noteId: ids.okafor, baseRev: rev(ids.okafor) }, human).status).toBe(
    "applied",
  );
  const originals = new Map<string, Uint8Array>([
    ["t1", new TextEncoder().encode("%PDF-1.7 a fictional transcript")],
    ["v1", new Uint8Array(300_000).map((_, i) => (i * 31) % 251)],
  ]);
  sql.all(
    `INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path, name)
     VALUES ('t1', 'blobs/b/t1', 'application/pdf', ?, 'normal', 1, 'documents/files/transcript-bsc.pdf', 'transcript.pdf'),
            ('v1', 'blobs/b/v1', 'application/pdf', ?, 'vault', 1, 'documents/files/ielts-trf-2026.pdf', 'trf.pdf')`,
    originals.get("t1")?.length ?? 0,
    originals.get("v1")?.length ?? 0,
  );
  sql.all("INSERT INTO secrets (name, ciphertext, policy) VALUES ('portal.fixture', X'0102', 'ask')");
  for (let i = 0; i < audit; i++)
    sql.all(
      "INSERT INTO audit (at, actor, tool, noteIds) VALUES (?, 'agent', 'search', ?)",
      T0 + i,
      // Every 300th row is 3 MB, so pages end on their size as well as their count.
      JSON.stringify([`${i}`.padStart(i % 300 === 0 ? 3_000_000 : 3000, "x")]),
    );
  const key = await newExportKey();
  const asked = requestExport(sql, "b", key.recipient, human);
  if (!("challenge" in asked)) throw new Error(JSON.stringify(asked));
  const started = requestExport(sql, "b", key.recipient, human, {
    challenge: asked.challenge,
    signature: signature(),
  });
  if (!("export" in started)) throw new Error(JSON.stringify(started));
  const snapshot = storedSnapshot(sql, started.export.id);
  if (!snapshot) throw new Error("no snapshot");
  return { sql, snapshot, originals, key };
}

const fromMap = (originals: Map<string, Uint8Array>) => async (file: SnapshotFile) =>
  originals.get(file.sha256);

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function encrypted(snapshot: RecordSnapshot, originals: Map<string, Uint8Array>, recipient: string) {
  const progress: Array<[number, number]> = [];
  const cipher = await encryptExport(
    recipient,
    streamOf(archivePieces(snapshot, fromMap(originals), (files, bytes) => progress.push([files, bytes]))),
  );
  return { archive: await bytesOf(cipher), progress };
}

const streamFrom = (bytes: Uint8Array) => new Blob([bytes]).stream();

describe("a record export", () => {
  it("decrypts with the person's key and accounts for every note, file, revision and protected item", async () => {
    const { sql, snapshot, originals, key } = await source();
    const { archive, progress } = await encrypted(snapshot, originals, key.recipient);
    expect(progress).toEqual([
      [1, originals.get("t1")?.length],
      [2, (originals.get("t1")?.length ?? 0) + (originals.get("v1")?.length ?? 0)],
    ]);
    // Encrypted: none of the record's text is readable in it.
    expect(new TextDecoder().decode(archive)).toMatch(/^age-encryption\.org\/v1\n/);
    expect(new TextDecoder("latin1").decode(archive)).not.toContain("Northvale");

    const entries = new Map<string, Uint8Array>();
    const verified = await verifyExport(await decryptExport(key.identity, streamFrom(archive)), (entry) => {
      entries.set(entry.name, entry.bytes);
    });
    expect(verified.problems).toEqual([]);
    expect(verified.ok).toBe(true);

    // Counted again from the record, independently of the manifest.
    const n = (query: string) => sql.all<{ n: number }>(query)[0]?.n ?? 0;
    const lines = (name: string) => new TextDecoder().decode(entries.get(name)).split("\n").filter(Boolean);
    expect(lines("record/notes.jsonl")).toHaveLength(n("SELECT count(*) AS n FROM notes"));
    expect(lines("record/revisions.jsonl")).toHaveLength(n("SELECT count(*) AS n FROM revisions"));
    expect(lines("record/files.jsonl")).toHaveLength(2);
    expect(lines("record/secrets.jsonl").map((l) => JSON.parse(l))).toEqual([
      expect.objectContaining({ name: "portal.fixture", policy: "ask" }),
    ]);
    expect(lines("record/secrets.jsonl")[0]).not.toContain("ciphertext");
    // Every live note as its own Markdown, byte for byte, sensitive ones included.
    const live = sql.all<{ id: string; path: string; raw: string; class: string }>(
      "SELECT id, path, raw, class FROM notes WHERE deletedAt IS NULL",
    );
    expect(live.some((note) => note.class === "sensitive")).toBe(true);
    for (const note of live) expect(new TextDecoder().decode(entries.get(noteEntry(note)))).toBe(note.raw);
    // Every original, the vault one too, with its digest as stored.
    for (const file of sql.all<SnapshotFile>("SELECT sha256, path, name FROM files")) {
      const bytes = entries.get(fileEntry(file));
      expect(bytes && createHash("sha256").update(bytes).digest("hex")).toBe(
        createHash("sha256")
          .update(originals.get(file.sha256) ?? new Uint8Array())
          .digest("hex"),
      );
    }
    expect([...entries.keys()].filter((name) => name.startsWith("files/"))).toHaveLength(2);
    expect(verified.manifest?.snapshot.seq).toBe(snapshot.seq);
    expect(entries.has("README.txt")).toBe(true);
  });

  it("writes a table larger than a page, rows of MBs among them, from the record's copy, row for row", async () => {
    const { sql, snapshot, originals, key } = await source(700);
    const { archive } = await encrypted(snapshot, originals, key.recipient);
    const entries = new Map<string, Uint8Array>();
    const verified = await verifyExport(await decryptExport(key.identity, streamFrom(archive)), (entry) => {
      entries.set(entry.name, entry.bytes);
    });
    expect(verified.problems).toEqual([]);
    const audit = new TextDecoder().decode(entries.get("record/audit.jsonl")).split("\n").filter(Boolean);
    expect(entries.get("record/audit.jsonl")?.length).toBeGreaterThan(10 * 1024 * 1024);
    expect(audit.map((line) => (JSON.parse(line) as { id: number }).id)).toEqual(
      sql.all<{ id: number }>("SELECT id FROM audit ORDER BY id").map((row) => row.id),
    );
  });

  it("opens with a stock unzip once decrypted", async () => {
    const unzip = spawnSync("unzip", ["-v"]);
    if (unzip.status !== 0) return;
    const { snapshot, originals, key } = await source();
    const { archive } = await encrypted(snapshot, originals, key.recipient);
    const dir = mkdtempSync(join(tmpdir(), "kipi-export-"));
    writeFileSync(
      join(dir, "export.zip"),
      await bytesOf(await decryptExport(key.identity, streamFrom(archive))),
    );
    const tested = spawnSync("unzip", ["-t", join(dir, "export.zip")], { encoding: "utf8" });
    expect(tested.stdout).toContain("No errors detected");
    expect(spawnSync("unzip", ["-q", join(dir, "export.zip"), "-d", join(dir, "out")]).status).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dir, "out", "manifest.json"), "utf8"));
    for (const entry of manifest.entries)
      expect(
        createHash("sha256")
          .update(readFileSync(join(dir, "out", entry.path)))
          .digest("hex"),
      ).toBe(entry.sha256);
  });

  it("never builds whole when a file is missing from storage", async () => {
    const { snapshot, originals, key } = await source();
    originals.delete("v1");
    await expect(encrypted(snapshot, originals, key.recipient)).rejects.toThrow(/missing from storage/);
  });

  it("fails a cut-short download, a changed byte, and the wrong key", async () => {
    const { snapshot, originals, key } = await source();
    const { archive } = await encrypted(snapshot, originals, key.recipient);
    const check = async (bytes: Uint8Array, identity = key.identity) => {
      try {
        return await verifyExport(await decryptExport(identity, streamFrom(bytes)));
      } catch (error) {
        return { ok: false, problems: [String(error)] };
      }
    };
    expect((await check(archive.subarray(0, archive.length - 100))).ok).toBe(false);
    const changed = archive.slice();
    const middle = Math.floor(changed.length / 2);
    changed[middle] = (changed[middle] ?? 0) ^ 1;
    expect((await check(changed)).ok).toBe(false);
    expect((await check(archive, (await newExportKey()).identity)).ok).toBe(false);
  });

  it("a plaintext archive that disagrees with its manifest fails the check", async () => {
    const { snapshot, originals } = await source();
    const plain = await bytesOf(streamOf(archivePieces(snapshot, fromMap(originals), () => {})));
    const entries: Array<{ name: string; bytes: Uint8Array }> = [];
    for await (const entry of readZip([plain])) entries.push(entry);
    // The same entries with one note's text changed and the manifest left as it was.
    const zip = new ZipWriter();
    const pieces: Array<Uint8Array> = [];
    const note = entries.find((e) => e.name.startsWith("notes/"))?.name;
    for (const { name, bytes } of entries)
      pieces.push(...zip.entry(name, name === note ? new TextEncoder().encode("changed") : bytes));
    pieces.push(zip.finish());
    const verified = await verifyExport(new Blob(pieces).stream());
    expect(verified.ok).toBe(false);
    expect(verified.problems.join("\n")).toMatch(/doesn't match its digest/);
    // Cut before its directory: incomplete, however whole its entries look.
    const cut = await verifyExport(new Blob([plain.subarray(0, plain.length - 30)]).stream());
    expect(cut.ok).toBe(false);
    // A manifest whose counts aren't an object is a problem to report, not a crash.
    const broken = new ZipWriter();
    const bad: Array<Uint8Array> = [];
    for (const { name, bytes } of entries) {
      if (name !== "manifest.json") {
        bad.push(...broken.entry(name, bytes));
        continue;
      }
      const manifest = JSON.parse(new TextDecoder().decode(bytes)) as { counts: { tables: unknown } };
      manifest.counts.tables = null;
      bad.push(...broken.entry(name, new TextEncoder().encode(JSON.stringify(manifest))));
    }
    bad.push(broken.finish());
    const malformed = await verifyExport(new Blob(bad).stream());
    expect(malformed.problems).toContain("manifest.json is missing its snapshot, entries or counts.");
  });

  it("writes ZIP64 end records past 65,535 entries, which our reader and a stock unzip both read", async () => {
    const zip = new ZipWriter();
    const pieces: Array<Uint8Array> = [];
    const count = 0x10000 + 2;
    for (let i = 0; i < count; i++)
      pieces.push(...zip.entry(`n/${i}.md`, new TextEncoder().encode(String(i))));
    pieces.push(zip.finish());
    let read = 0;
    for await (const entry of readZip(pieces))
      if (new TextDecoder().decode(entry.bytes) === String(read)) read++;
    expect(read).toBe(count);
    if (spawnSync("unzip", ["-v"]).status !== 0) return;
    const dir = mkdtempSync(join(tmpdir(), "kipi-zip64-"));
    writeFileSync(join(dir, "big.zip"), Buffer.concat(pieces));
    const listed = spawnSync("unzip", ["-l", join(dir, "big.zip")], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(listed.stdout).toMatch(new RegExp(`\\s${count} files`));
  });

  it("refuses names a reader could write outside its folder", () => {
    const zip = new ZipWriter();
    for (const name of ["../escape", "/abs", "a/../b", "a//b", String.raw`a\b`, ""])
      expect(() => zip.entry(name, new Uint8Array())).toThrow(/Not a safe entry name/);
    expect(noteEntry({ id: "01X", path: "../up.md" })).toBe("notes/_unsafe-path/01X.md");
    expect(fileEntry({ sha256: "ab".repeat(32), path: "a/../../x.pdf", name: null })).toBe(
      `files/${"ab".repeat(8)}-x.pdf`,
    );
  });
});
