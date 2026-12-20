// `kipi export verify` and `kipi export open`: check a record export, or unpack it, with no network and no sign-in
// (docs/user/backup.md). The archive is decrypted with the person's age key file, read one entry at a time, and
// every entry checked against the manifest's digests; a damaged, cut-short or foreign file fails. Nothing here
// talks to the server, so it works after the account, the laptop that made the export, or Kipi itself is gone.
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";

import { decryptExport, verifyExport } from "@kipi/base";

/** `1 file`, `2 files`. */
const many = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The age secret key in a key file (`AGE-SECRET-KEY-1…`), skipping the comments age-keygen writes. */
export function identityIn(text: string): string {
  const keys = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("AGE-SECRET-KEY-1"));
  if (keys.length !== 1) throw new Error("The key file must hold one age secret key (AGE-SECRET-KEY-1…).");
  return keys[0] ?? "";
}

/**
 * Checks the export at `file` with the key in `keyFile`, and with `out` writes every entry under that folder
 * (which must be new or empty). The entries go to a folder beside it first and move into `out` only once the whole
 * export checked out, so a damaged one leaves nothing behind. The lines to print, and whether the export is whole.
 */
export async function checkExport(
  file: string,
  keyFile: string,
  out?: string,
): Promise<{ readonly ok: boolean; readonly lines: ReadonlyArray<string> }> {
  const identity = identityIn(readFileSync(keyFile, "utf8"));
  if (out !== undefined && existsSync(out) && readdirSync(out).length > 0)
    throw new Error(`${out} isn't empty: give a new folder to open the export into.`);
  const root = out === undefined ? undefined : resolve(out);
  const staging = root === undefined ? undefined : `${root}.opening-${process.pid}`;
  if (staging !== undefined) rmSync(staging, { recursive: true, force: true });
  const hash = createHash("sha256");
  const source = (Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>).pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        hash.update(chunk);
        controller.enqueue(chunk);
      },
    }),
  );
  let plaintext: ReadableStream<Uint8Array>;
  try {
    plaintext = await decryptExport(identity, source);
  } catch (error) {
    return {
      ok: false,
      lines: [`FAILED: this key doesn't open ${file}, or it isn't an age file (${String(error)}).`],
    };
  }
  let verified: Awaited<ReturnType<typeof verifyExport>>;
  let clash: string | undefined;
  try {
    verified = await verifyExport(plaintext, (entry) => {
      if (staging === undefined) return;
      const target = resolve(staging, entry.name);
      // The archive's names were checked already; this keeps a writer outside the folder impossible regardless.
      if (!target.startsWith(staging + sep))
        throw new Error(`Refusing to write outside ${root}: ${entry.name}`);
      // Names are unique in the archive, so one already here differs only in capitals, on a disk that ignores them.
      if (existsSync(target)) {
        clash = entry.name;
        throw new Error(`${entry.name} clashes with another entry on this disk.`);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.bytes);
    });
  } catch (error) {
    if (staging !== undefined) rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  // Not a damaged export: this disk can't hold two of its names apart, so nothing was opened.
  if (clash !== undefined) {
    if (staging !== undefined) rmSync(staging, { recursive: true, force: true });
    return {
      ok: false,
      lines: [
        `FAILED to open: ${clash} differs from another file only in capitals, and this disk doesn't tell them apart, so one would overwrite the other. Nothing was opened. Open it on a disk that does, or check it with kipi export verify.`,
      ],
    };
  }
  if (root !== undefined && staging !== undefined) {
    if (verified.ok) {
      if (existsSync(root)) rmdirSync(root);
      renameSync(staging, root);
    } else rmSync(staging, { recursive: true, force: true });
  }
  const manifest = verified.manifest;
  const lines = verified.ok
    ? [
        `OK: the export is whole. Every one of its ${verified.entries} files matches the manifest.`,
        ...(manifest
          ? [
              `Snapshot of ${manifest.snapshot.at} (change ${manifest.snapshot.seq}).`,
              `${many(manifest.counts.notes, "note")}, ${many(manifest.counts.files, "file")}, ${many(manifest.counts.tables["revisions"] ?? 0, "revision")}.`,
            ]
          : []),
      ]
    : [
        "FAILED: don't rely on this copy. Download the export again, or make a new one.",
        ...verified.problems.map((problem) => `  ${problem}`),
      ];
  return {
    ok: verified.ok,
    // Only a whole export was read to its end, so only then is the digest the file's.
    lines: verified.ok
      ? [
          ...lines,
          `SHA-256 of ${file}: ${hash.digest("hex")} (the site shows the same for the download).`,
          ...(root === undefined ? [] : [`Opened into ${join(root)}: start with README.txt.`]),
        ]
      : lines,
  };
}
