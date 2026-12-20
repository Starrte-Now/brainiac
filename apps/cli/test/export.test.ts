// `kipi export verify` and `kipi export open` on a real export of a fictional record: offline, with only the key
// file. Its contents are also read with JSZip, a ZIP reader that isn't Kipi's, so the check doesn't only agree with
// itself.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  archivePieces,
  decryptExport,
  encryptExport,
  migrate,
  mutate,
  newExportKey,
  requestExport,
  storedSnapshot,
  streamOf,
} from "@kipi/base";
import { nodeSql } from "@kipi/base/node";
import JSZip from "jszip";
import { describe, expect, it } from "vite-plus/test";

import { checkExport, identityIn } from "../src/export.ts";

const T0 = Date.UTC(2026, 10, 15);
const NOTE = (id: string, title: string) => `---\nid: ${id}\ntype: Note\ntitle: ${title}\n---\n\n${title}.\n`;
const SCAN = new Uint8Array(100_000).map((_, i) => (i * 13) % 256);

/** An export of a small fictional record, written to disk with its key file. */
async function exported() {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  migrate(sql);
  for (const [id, title] of [
    ["01M7AAAAAAAAAAAAAAAAAAAAAA", "First"],
    ["01M7BBBBBBBBBBBBBBBBBBBBBB", "Second"],
  ] as const) {
    const made = mutate(
      sql,
      { op: "create", path: `notes/${title.toLowerCase()}.md`, raw: NOTE(id, title), class: "normal" },
      { actor: "human", now: T0 },
    );
    expect(made.status).toBe("applied");
  }
  sql.all(
    "INSERT INTO files (sha256, r2Key, mime, bytes, class, encrypted, path, name) VALUES ('s1', 'k', 'image/jpeg', ?, 'vault', 1, 'documents/files/passport.jpg', 'passport.jpg')",
    SCAN.length,
  );
  const key = await newExportKey();
  const asked = requestExport(sql, "b", key.recipient, { actor: "human", now: T0 });
  if (!("challenge" in asked)) throw new Error("no challenge");
  const started = requestExport(
    sql,
    "b",
    key.recipient,
    { actor: "human", now: T0 },
    {
      challenge: asked.challenge,
      signature: { credentialId: "p", counter: 1, assertion: "{}" },
    },
  );
  if (!("export" in started)) throw new Error(JSON.stringify(started));
  const snapshot = storedSnapshot(sql, started.export.id);
  if (!snapshot) throw new Error("no snapshot");
  const cipher = await encryptExport(
    key.recipient,
    streamOf(
      archivePieces(
        snapshot,
        async () => SCAN,
        () => {},
      ),
    ),
  );
  const archive = new Uint8Array(await new Response(cipher).arrayBuffer());
  const dir = mkdtempSync(join(tmpdir(), "kipi-export-cli-"));
  const file = join(dir, "kipi-export-2026-11-15.zip.age");
  const keyFile = join(dir, "kipi-export-key.txt");
  writeFileSync(file, archive);
  writeFileSync(keyFile, `# created: 2026-11-15\n# public key: ${key.recipient}\n${key.identity}\n`);
  return { dir, file, keyFile, archive, key };
}

describe("kipi export", () => {
  it("verifies a whole export offline and opens it into a folder anyone can read", async () => {
    const { dir, file, keyFile, archive } = await exported();
    const verified = await checkExport(file, keyFile);
    expect(verified.ok).toBe(true);
    expect(verified.lines[0]).toMatch(/^OK: the export is whole/);
    expect(verified.lines.join("\n")).toContain("2 notes, 1 file, 2 revisions");
    expect(verified.lines.join("\n")).toContain(createHash("sha256").update(archive).digest("hex"));

    const out = join(dir, "opened");
    expect((await checkExport(file, keyFile, out)).ok).toBe(true);
    expect(readFileSync(join(out, "notes/notes/first.md"), "utf8")).toBe(
      NOTE("01M7AAAAAAAAAAAAAAAAAAAAAA", "First"),
    );
    expect(readFileSync(join(out, "README.txt"), "utf8")).toContain("Secret values are never exported");
    // Opening into a folder that holds anything is refused, so nothing is overwritten.
    await expect(checkExport(file, keyFile, out)).rejects.toThrow(/isn't empty/);
  });

  it("agrees with a ZIP reader that isn't Kipi's on every entry and its digest", async () => {
    const { archive, key } = await exported();
    const plain = new Uint8Array(
      await new Response(await decryptExport(key.identity, new Blob([archive]).stream())).arrayBuffer(),
    );
    const zip = await JSZip.loadAsync(plain);
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
    const names = Object.keys(zip.files).filter((name) => !zip.files[name]?.dir);
    expect(names.toSorted()).toEqual(
      [...manifest.entries.map((e: { path: string }) => e.path), "manifest.json"].toSorted(),
    );
    for (const entry of manifest.entries) {
      const bytes = await zip.file(entry.path)!.async("uint8array");
      expect(createHash("sha256").update(bytes).digest("hex"), entry.path).toBe(entry.sha256);
    }
    const scan = names.find((name) => name.startsWith("files/"));
    expect(scan).toMatch(/passport\.jpg$/);
    expect(await zip.file(scan!)!.async("uint8array")).toEqual(SCAN);
  });

  it("says not to rely on a cut-short file, and opening it leaves nothing behind", async () => {
    const { dir, file, keyFile, archive } = await exported();
    const cut = join(dir, "cut.zip.age");
    writeFileSync(cut, archive.subarray(0, archive.length - 1000));
    const out = join(dir, "opened");
    const short = await checkExport(cut, keyFile, out);
    expect(short.ok).toBe(false);
    expect(short.lines[0]).toMatch(/^FAILED/);
    // No digest of a file it didn't read to the end, and no half-written folder.
    expect(short.lines.join("\n")).not.toContain("SHA-256");
    expect(existsSync(out)).toBe(false);
    expect((await checkExport(file, keyFile, out)).ok).toBe(true);
    const other = join(dir, "other-key.txt");
    writeFileSync(other, `${(await newExportKey()).identity}\n`);
    const wrong = await checkExport(file, other);
    expect(wrong.ok).toBe(false);
    expect(wrong.lines[0]).toMatch(/doesn't open/);
  });

  it("reads the key from an age-keygen file and refuses anything else", () => {
    expect(identityIn("# created\n# public key: age1x\nAGE-SECRET-KEY-1ABC\n")).toBe("AGE-SECRET-KEY-1ABC");
    expect(() => identityIn("age1notasecret\n")).toThrow(/one age secret key/);
  });
});
