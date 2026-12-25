import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { Backup, BackupDraft } from "@kipi/base";

import type { ZipFile } from "./zip.ts";

export const INDEX = "kipi-backup.json";
export const SEAL = "kipi-backup.seal";

export const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Kipi's own mark on an index it wrote. Whoever holds the file can read it, and change it, but can't make this. */
export const sealOf = (secret: string, digest: string) =>
  createHmac("sha256", secret).update(`kipi-backup:${digest}`).digest("hex");

export function isSealed(secret: string, digest: string, seal: string): boolean {
  const text = new TextEncoder();
  const ours = text.encode(sealOf(secret, digest));
  const theirs = text.encode(seal);
  return ours.length === theirs.length && timingSafeEqual(ours, theirs);
}

/** What the person's passkey signs to restore: this index and no other. */
export const restoreHash = (digest: string) =>
  createHash("sha256").update(`kipi-restore:${digest}`).digest("base64url");

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const list = (title: string, lines: ReadonlyArray<string>) =>
  lines.length === 0 ? "" : `\n${title}\n${lines.map((line) => `- ${line}\n`).join("")}`;

function readme({ at, notes, versions, files, left }: BackupDraft): string {
  const live = notes.filter(({ deletedAt }) => deletedAt === null).length;
  return `Kipi backup, ${new Date(at).toISOString().slice(0, 10)}

This file is not encrypted. It holds everything below, passports and grades included. Keep it somewhere private.

notes/             ${plural(live, "note")}, as markdown you can open anywhere
files/             ${plural(files.length, "file")}, as you uploaded them
${INDEX}   everything Kipi needs to restore it, with ${plural(versions.length, "earlier version")}
${SEAL}   Kipi's mark that ${INDEX} is as it wrote it

To restore: open Backup in an empty Kipi and choose this zip. Changing notes/ or files/ doesn't change what comes back.
${list("Not in this backup: saved passwords and numbers. Save these again after a restore.", left.secrets)}${
    left.proposals === 0
      ? ""
      : `\nNot in this backup: ${plural(left.proposals, "suggestion")} still waiting under Proposals.\n`
  }${list("MISSING. Kipi couldn't find these files, so they aren't here:", left.missing)}`;
}

/** Everything in the zip. `open` reads one file's bytes at a time, and the index comes last, once each is known. */
export async function* contents(
  draft: BackupDraft,
  secret: string,
  open: (id: string) => Promise<Uint8Array | undefined>,
): AsyncGenerator<ZipFile> {
  const text = new TextEncoder();
  yield { name: "README.txt", bytes: text.encode(readme(draft)) };
  for (const { path, raw, deletedAt } of draft.notes)
    if (deletedAt === null) yield { name: `notes/${path}`, bytes: text.encode(raw) };
  if (draft.types !== null) yield { name: "notes/okf-base.yaml", bytes: text.encode(draft.types) };
  const files: Array<Backup["files"][number]> = [];
  for (const file of draft.files) {
    const bytes = await open(file.id);
    // Half a zip opens in no app, which is better than one that looks whole and isn't.
    if (bytes === undefined) throw new Error(`the file ${file.id} went while the backup was made`);
    files.push({ ...file, digest: digestOf(bytes) });
    yield { name: file.in, bytes };
  }
  const index = text.encode(JSON.stringify({ ...draft, files } satisfies Backup));
  yield { name: INDEX, bytes: index };
  yield { name: SEAL, bytes: text.encode(sealOf(secret, digestOf(index))) };
}

/** A stream's bytes, or nothing when there are more than `most`. */
export async function readUpTo(
  stream: ReadableStream<Uint8Array>,
  most: number,
): Promise<Uint8Array | undefined> {
  const parts: Array<Uint8Array> = [];
  let size = 0;
  for await (const part of stream) {
    size += part.byteLength;
    if (size > most) return undefined;
    parts.push(part);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  return bytes;
}
