import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vite-plus/test";

import { NotABackup, openBackup } from "./backup.ts";

const dir = mkdtempSync(join(tmpdir(), "kipi-open-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PDF = "transcript bytes";
const index = JSON.stringify({
  at: Date.UTC(2026, 11, 12),
  notes: [{ deletedAt: null }, { deletedAt: 5 }],
  versions: [{}, {}, {}],
  files: [
    {
      id: "a".repeat(64),
      digest: createHash("sha256").update(PDF).digest("hex"),
      bytes: PDF.length,
      in: "files/documents/zeugnis-ü.pdf",
    },
  ],
  left: { secrets: ["portal.tum"], proposals: 2, missing: [] },
});
const FILES = {
  "README.txt": "hi",
  "files/documents/zeugnis-ü.pdf": PDF,
  "kipi-backup.json": index,
  "kipi-backup.seal": "ab12",
};

let made = 0;
/** A zip as another program writes it. */
function zipped(files: Record<string, string>, { packed = false, folder = "" } = {}): Buffer {
  const path = join(dir, `${++made}.zip`);
  const script = `import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED if sys.argv[2] == "1" else zipfile.ZIP_STORED)
for name, text in json.loads(sys.argv[3]).items(): z.writestr(sys.argv[4] + name, text)
z.close()`;
  execFileSync("python3", ["-I", "-c", script, path, packed ? "1" : "0", JSON.stringify(files), folder]);
  return readFileSync(path);
}
const blob = (bytes: Buffer) => new Blob([new Uint8Array(bytes)]);

describe("opening a backup on the device", () => {
  it.each([
    ["as Kipi wrote it", {}],
    ["zipped again in a folder, after a Mac opened it", { packed: true, folder: "kipi-backup-2026-12-12/" }],
  ])("says what is inside, and reads each file: %s", async (_, how) => {
    const backup = await openBackup(blob(zipped(FILES, how)));
    expect(backup).toMatchObject({
      notes: 1,
      versions: 3,
      files: 1,
      secrets: ["portal.tum"],
      missing: [],
      seal: "ab12",
    });
    expect(backup.digest).toBe(createHash("sha256").update(index).digest("hex"));
    const [file] = backup.each;
    expect(file?.name).toBe("zeugnis-ü.pdf");
    expect(new TextDecoder().decode(await file?.read())).toBe(PDF);
  });

  it("names a file that is gone from the zip, and one whose bytes changed", async () => {
    const { "files/documents/zeugnis-ü.pdf": _gone, ...rest } = FILES;
    expect((await openBackup(blob(zipped(rest)))).missing).toEqual(["files/documents/zeugnis-ü.pdf"]);
    const altered = await openBackup(blob(zipped({ ...FILES, "files/documents/zeugnis-ü.pdf": "other" })));
    await expect(altered.each[0]?.read()).rejects.toThrow("zeugnis-ü.pdf is damaged");
  });

  it("refuses what isn't a whole backup, each with its reason", async () => {
    const whole = zipped(FILES);
    await expect(openBackup(blob(whole.subarray(0, -40)))).rejects.toThrow(NotABackup);
    await expect(openBackup(new Blob(["not a zip"]))).rejects.toThrow(/isn't a zip/);
    await expect(openBackup(blob(zipped({ "a.txt": "x" })))).rejects.toThrow(/isn't a Kipi backup/);
    await expect(openBackup(blob(zipped({ ...FILES, "kipi-backup.json": "{" })))).rejects.toThrow(/damaged/);
  });
});
