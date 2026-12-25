import { Refusal } from "@kipi/core";

import { ask, errorOf, jsonPost } from "./ask.ts";
import { sign } from "./approve.ts";
import { decode } from "./decode.ts";

const { type } = Refusal.$;

const INDEX = "kipi-backup.json";
const SEAL = "kipi-backup.seal";

/** Where one file sits in a zip. */
interface Entry {
  readonly at: number;
  readonly size: number;
  readonly packed: boolean;
}

export class NotABackup extends Error {
  override readonly name = "NotABackup";
}

const CUT = "This file is cut short. Download the backup again, or choose another.";
const view = async (file: Blob, from: number, to: number) =>
  new DataView(await file.slice(from, to).arrayBuffer());

/** What a zip holds, from the list at its end. Only that list is read, so a large backup opens at once. */
async function entriesIn(file: Blob): Promise<Map<string, Entry>> {
  // The end record is 22 bytes and a comment of up to 64 KB. A backup past 4 GB says where its list is in one before it.
  const from = Math.max(0, file.size - 22 - 0xffff - 76);
  const tail = await view(file, from, file.size);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new NotABackup("This isn't a zip, or it is cut short. Choose the file Kipi gave you.");
  let size = tail.getUint32(end + 12, true);
  let start = tail.getUint32(end + 16, true);
  if (start === 0xffffffff || size === 0xffffffff || tail.getUint16(end + 10, true) === 0xffff) {
    if (end < 76 || tail.getUint32(end - 76, true) !== 0x06064b50) throw new NotABackup(CUT);
    size = Number(tail.getBigUint64(end - 76 + 40, true));
    start = Number(tail.getBigUint64(end - 76 + 48, true));
  }
  if (start + size > from + end) throw new NotABackup(CUT);
  const list = await view(file, start, start + size);
  const entries = new Map<string, Entry>();
  const text = new TextDecoder();
  for (let at = 0; at + 46 <= list.byteLength && list.getUint32(at, true) === 0x02014b50;) {
    const [name, extra, comment] = [28, 30, 32].map((field) => list.getUint16(at + field, true));
    if (name === undefined || extra === undefined || comment === undefined) break;
    let offset = list.getUint32(at + 42, true);
    if (offset === 0xffffffff && extra >= 12) offset = Number(list.getBigUint64(at + 46 + name + 4, true));
    entries.set(text.decode(new Uint8Array(list.buffer, at + 46, name)), {
      at: offset,
      size: list.getUint32(at + 20, true),
      packed: list.getUint16(at + 10, true) === 8,
    });
    at += 46 + name + extra + comment;
  }
  return entries;
}

async function bytesOf(file: Blob, { at, size, packed }: Entry): Promise<Uint8Array<ArrayBuffer>> {
  const head = await view(file, at, at + 30);
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) throw new NotABackup(CUT);
  const start = at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const stored = file.slice(start, start + size);
  if (stored.size < size) throw new NotABackup(CUT);
  // Kipi packs nothing. A Mac may have opened the zip by itself, and then the person zipped the folder again.
  const whole = packed
    ? new Response(stored.stream().pipeThrough(new DecompressionStream("deflate-raw")))
    : stored;
  return new Uint8Array(await whole.arrayBuffer());
}

const Index = type("string.json.parse").to({
  at: "number",
  notes: type({ deletedAt: "number | null" }).array(),
  versions: "unknown[]",
  files: type({ id: /^[0-9a-f]{64}$/, digest: "string", bytes: "number", in: "string" }).array(),
  left: { secrets: "string[]", proposals: "number", missing: "string[]" },
});

export interface OpenBackup {
  readonly at: number;
  readonly notes: number;
  readonly versions: number;
  readonly files: number;
  readonly bytes: number;
  readonly secrets: ReadonlyArray<string>;
  /** Files the backup was made without, or whose place in the zip is empty now. */
  readonly missing: ReadonlyArray<string>;
  readonly index: Uint8Array<ArrayBuffer>;
  readonly digest: string;
  readonly seal: string;
  readonly each: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly read: () => Promise<Uint8Array<ArrayBuffer>>;
  }>;
}

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
const digestOf = async (bytes: Uint8Array<ArrayBuffer>) => hex(await crypto.subtle.digest("SHA-256", bytes));

/** Reads a backup on this device, before anything is sent. */
export async function openBackup(file: Blob): Promise<OpenBackup> {
  const entries = await entriesIn(file);
  // Zipped again by hand, everything sits in a folder of its own.
  const place = [...entries.keys()].find((name) => name === INDEX || name.endsWith(`/${INDEX}`));
  const entry = place === undefined ? undefined : entries.get(place);
  if (place === undefined || !entry) throw new NotABackup("This zip isn't a Kipi backup.");
  const folder = place.slice(0, -INDEX.length);
  const index = await bytesOf(file, entry);
  const read = Index(new TextDecoder().decode(index));
  if (read instanceof type.errors) throw new NotABackup("This backup is damaged: its index can't be read.");
  const seal = entries.get(`${folder}${SEAL}`);
  const lost = read.files.filter((one) => !entries.has(folder + one.in));
  return {
    at: read.at,
    notes: read.notes.filter(({ deletedAt }) => deletedAt === null).length,
    versions: read.versions.length,
    files: read.files.length,
    bytes: read.files.reduce((sum, { bytes }) => sum + bytes, 0),
    secrets: read.left.secrets,
    missing: [...read.left.missing, ...lost.map((one) => one.in)],
    index,
    digest: await digestOf(index),
    seal: seal
      ? new TextDecoder()
          .decode(await bytesOf(file, seal))
          .trim()
          .slice(0, 200)
      : "",
    each: read.files.flatMap((one) => {
      const where = entries.get(folder + one.in);
      if (!where) return [];
      const name = one.in.split("/").at(-1) ?? one.in;
      return [
        {
          id: one.id,
          name,
          read: async () => {
            const bytes = await bytesOf(file, where);
            if ((await digestOf(bytes)) !== one.digest)
              throw new NotABackup(`${name} is damaged in this backup.`);
            return bytes;
          },
        },
      ];
    }),
  };
}

/** Asks for something the passkey opens: the record names what to sign, and is asked again with it signed. */
async function signedAsk<T>(
  path: string,
  body: object,
  parse: (answer: unknown) => T | undefined,
): Promise<T | { readonly error: string }> {
  const failed = "That didn't work. Try again.";
  let answer = await ask(path, jsonPost(body), parse);
  if (answer.kind === "refused" && "challenge" in answer) {
    const signed = await sign(answer.challenge);
    if ("error" in signed) return signed;
    answer = await ask(path, jsonPost({ ...body, challenge: signed.challenge }), parse);
  }
  if (answer.kind === "ok") return answer.value;
  return {
    error: answer.kind === "offline" ? "You're offline, so nothing was started." : errorOf(answer, failed),
  };
}

const View = type({
  notes: "number",
  versions: "number",
  files: "number",
  bytes: "number",
  secrets: "string[]",
  proposals: "number",
  empty: "boolean",
  missing: "number",
});
export type BackupView = Readonly<typeof View.infer>;
export const loadBackup = (signal: AbortSignal) => ask("/api/backup", { signal }, decode(View));

/** The address of one download, for the browser to save as it arrives. */
export async function startBackup(): Promise<{ readonly url: string } | { readonly error: string }> {
  const started = await signedAsk("/api/backup", {}, decode(type({ token: "string" })));
  return "token" in started ? { url: `/api/backup/${started.token}` } : started;
}

const Restored = type({
  notes: "number",
  versions: "number",
  files: "number",
  unchecked: "number",
  secrets: "string[]",
});
export type Restored = Readonly<typeof Restored.infer>;

const RETRIES = 3;

/**
 * Sends a backup's files and then its index, which is when it all appears. Choosing the same backup again after a stop
 * sends only what hadn't arrived.
 */
export async function restore(
  backup: OpenBackup,
  { signal, sent }: { readonly signal: AbortSignal; readonly sent: (files: number) => void },
): Promise<Restored | { readonly error: string } | "stopped"> {
  const { digest, seal, index, each } = backup;
  const stopped = () => signal.aborted;
  const started = await signedAsk("/api/restore", { digest, seal }, decode(type({ sent: "string[]" })));
  if ("error" in started) return started;
  const there = new Set(started.sent);
  let done = each.filter(({ id }) => there.has(id)).length;
  sent(done);
  for (const file of each) {
    if (stopped()) return "stopped";
    if (there.has(file.id)) continue;
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await file.read();
    } catch (error) {
      if (error instanceof NotABackup) return { error: error.message };
      throw error;
    }
    let left = RETRIES;
    for (;;) {
      const answer = await ask(`/api/restore/files/${file.id}`, { method: "POST", body: bytes, signal });
      if (answer.kind === "ok") break;
      if (stopped()) return "stopped";
      if (answer.kind === "refused" && answer.status < 500)
        return { error: errorOf(answer, `${file.name} wasn't accepted.`) };
      if (--left === 0)
        return { error: "The connection was lost. Choose the same backup again to go on from here." };
    }
    sent(++done);
  }
  const answer = await ask("/api/restore/finish", { method: "POST", body: index, signal }, decode(Restored));
  if (stopped()) return "stopped";
  if (answer.kind === "ok") return answer.value;
  return {
    error:
      answer.kind === "offline"
        ? "The connection was lost at the last step. Choose the same backup again."
        : errorOf(answer, "The restore didn't finish. Nothing was changed."),
  };
}

export const stopRestore = () => ask("/api/restore/cancel", jsonPost({}));
