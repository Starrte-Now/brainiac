// A packet's zip, read back by Python's zipfile (which honours the UTF-8 name flag, as Windows and macOS Finder
// do; macOS's command-line unzip doesn't).
import { execFileSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vite-plus/test";

import { zip, zipping } from "./zip.ts";

const READ = `import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
print(json.dumps({"bad": z.testzip(), "files": {n: list(z.read(n)) for n in z.namelist()}}))`;

it("holds each file under its name, byte for byte, with a CRC zipfile accepts", () => {
  const dir = mkdtempSync(join(tmpdir(), "kipi-zip-"));
  const cv = new TextEncoder().encode("%PDF-1.7 the CV");
  const transcript = new Uint8Array(Array.from({ length: 70_000 }, (_, i) => i % 251));
  const file = join(dir, "packet.zip");
  writeFileSync(
    file,
    zip([
      { name: "Karim_Nadia_CV.pdf", bytes: cv },
      { name: "Karim_Nadia_Zeugnis_Übersetzung.pdf", bytes: transcript },
    ]),
  );
  const read = JSON.parse(execFileSync("python3", ["-c", READ, file], { encoding: "utf8" }));
  expect(read.bad).toBeNull();
  expect(Object.keys(read.files)).toEqual(["Karim_Nadia_CV.pdf", "Karim_Nadia_Zeugnis_Übersetzung.pdf"]);
  expect(read.files["Karim_Nadia_CV.pdf"]).toEqual([...cv]);
  expect(read.files["Karim_Nadia_Zeugnis_Übersetzung.pdf"]).toEqual([...transcript]);
});

it("still opens past 4 GB, where the old fields run out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kipi-zip-"));
  const file = join(dir, "large.zip");
  const text = new TextEncoder();
  const files = [
    { name: "a.txt", bytes: text.encode("first") },
    { name: "b.txt", bytes: text.encode("second") },
  ];
  // A hole of 5 GB that takes no room on the disk, then what a backup writes after that many bytes of files.
  const hole = 5 * 1024 ** 3;
  const out = openSync(file, "w");
  let at = hole;
  for await (const piece of zipping(files, hole)) at += writeSync(out, piece, 0, piece.length, at);
  closeSync(out);
  const read = JSON.parse(execFileSync("python3", ["-c", READ, file], { encoding: "utf8" }));
  expect(read.bad).toBeNull();
  expect(read.files["b.txt"]).toEqual([...text.encode("second")]);
  rmSync(dir, { recursive: true });
});
