// The container inside a record export (export.ts): a stored ZIP, written one entry at a time so the server never
// holds the whole archive, and read back one entry at a time so `kipi export verify` never does either. Stored, not
// deflated: most of a record's bytes are PDFs and photos, already compressed, and any unzip opens a stored entry.
// Offsets past 4 GiB use ZIP64, which every current unzip reads; no single entry may reach 4 GiB.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** The ZIP's CRC-32 of `bytes`, continuing from `previous`: the CRC of the bytes before them. */
export const crc32 = (bytes: Uint8Array, previous = 0): number => {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const MAX32 = 0xffffffff;
/** How much of an entry one piece holds. */
export const SLICE = 1024 * 1024;
const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
/** General purpose bit 11: the name is UTF-8. */
const UTF8 = 0x0800;

/** An entry's name as the archive spells it: a relative path of plain segments, never `..`, `.` or a root. */
export const safeEntryName = (name: string): boolean =>
  name.length > 0 &&
  name.length < 0xffff &&
  !name.startsWith("/") &&
  !name.includes("\\") &&
  !name.includes("\0") &&
  name.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/**
 * Writes a stored ZIP as a sequence of byte pieces: `entry` gives each entry's local header and bytes, and `finish`
 * the central directory. Only the central directory's few dozen bytes per entry stay in memory.
 */
export class ZipWriter {
  readonly #central: Array<{ name: Uint8Array; crc: number; size: number; offset: number }> = [];
  readonly #names = new Set<string>();
  #offset = 0;

  /**
   * The local header and bytes of one entry, the bytes as slices of the same buffer. `crc` may be given when the
   * caller computed it already. Throws on a name it would not read back, or a repeated one.
   */
  entry(name: string, bytes: Uint8Array, crc = crc32(bytes)): Array<Uint8Array> {
    // Large bytes in 1 MiB views (no copies), so whatever reads the pieces holds a slice at a time, not a file.
    const slices: Array<Uint8Array> = [this.head(name, bytes.length, crc)];
    for (let at = 0; at < bytes.length; at += SLICE) slices.push(bytes.subarray(at, at + SLICE));
    return slices;
  }

  /**
   * The local header of an entry of `size` bytes whose CRC is `crc`, for a caller that writes the bytes itself
   * right after, a piece at a time: exactly `size` of them, or the archive is broken.
   */
  head(name: string, size: number, crc: number): Uint8Array {
    if (!safeEntryName(name)) throw new Error(`Not a safe entry name: ${JSON.stringify(name)}`);
    if (this.#names.has(name)) throw new Error(`Two entries named ${name}`);
    if (size >= MAX32) throw new Error(`${name} is too large for one entry`);
    this.#names.add(name);
    const path = new TextEncoder().encode(name);
    const head = new Uint8Array(30 + path.length);
    const view = new DataView(head.buffer);
    view.setUint32(0, LOCAL, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, UTF8, true);
    view.setUint16(8, 0, true);
    view.setUint32(10, 0, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, size, true);
    view.setUint32(22, size, true);
    view.setUint16(26, path.length, true);
    view.setUint16(28, 0, true);
    head.set(path, 30);
    this.#central.push({ name: path, crc, size, offset: this.#offset });
    this.#offset += head.length + size;
    return head;
  }

  /** The central directory and its end records: the archive's last bytes. */
  finish(): Uint8Array {
    const pieces: Array<Uint8Array> = [];
    const start = this.#offset;
    let size = 0;
    for (const { name, crc, size: bytes, offset } of this.#central) {
      const far = offset >= MAX32;
      const entry = new Uint8Array(46 + name.length + (far ? 12 : 0));
      const view = new DataView(entry.buffer);
      view.setUint32(0, CENTRAL, true);
      view.setUint16(4, far ? 45 : 20, true);
      view.setUint16(6, far ? 45 : 20, true);
      view.setUint16(8, UTF8, true);
      view.setUint32(16, crc, true);
      view.setUint32(20, bytes, true);
      view.setUint32(24, bytes, true);
      view.setUint16(28, name.length, true);
      view.setUint16(30, far ? 12 : 0, true);
      view.setUint32(42, far ? MAX32 : offset, true);
      entry.set(name, 46);
      if (far) {
        // The ZIP64 extra field carries only what its header field couldn't: here, the offset.
        view.setUint16(46 + name.length, 0x0001, true);
        view.setUint16(48 + name.length, 8, true);
        view.setBigUint64(50 + name.length, BigInt(offset), true);
      }
      pieces.push(entry);
      size += entry.length;
    }
    const count = this.#central.length;
    const zip64 = count >= 0xffff || start >= MAX32 || size >= MAX32;
    if (zip64) {
      const record = new Uint8Array(56);
      const view = new DataView(record.buffer);
      view.setUint32(0, END64, true);
      view.setBigUint64(4, 44n, true);
      view.setUint16(12, 45, true);
      view.setUint16(14, 45, true);
      view.setBigUint64(24, BigInt(count), true);
      view.setBigUint64(32, BigInt(count), true);
      view.setBigUint64(40, BigInt(size), true);
      view.setBigUint64(48, BigInt(start), true);
      const locator = new Uint8Array(20);
      const at = new DataView(locator.buffer);
      at.setUint32(0, LOCATOR64, true);
      at.setBigUint64(8, BigInt(start + size), true);
      at.setUint32(16, 1, true);
      pieces.push(record, locator);
    }
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, END, true);
    view.setUint16(8, Math.min(count, 0xffff), true);
    view.setUint16(10, Math.min(count, 0xffff), true);
    view.setUint32(12, Math.min(size, MAX32), true);
    view.setUint32(16, Math.min(start, MAX32), true);
    pieces.push(end);
    return concat(pieces);
  }
}

/** The pieces joined into one buffer. */
export const concat = (pieces: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
};

/** Reads exactly the bytes asked for from a stream of chunks, holding only what it hasn't handed out. */
class Bytes {
  readonly #source: AsyncIterator<Uint8Array>;
  #buffer: Uint8Array = new Uint8Array(0);
  #ended = false;

  constructor(source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>) {
    this.#source = (async function* () {
      yield* source;
    })();
  }

  /** `n` bytes, or fewer only where the stream ended. */
  async take(n: number): Promise<Uint8Array> {
    if (this.#buffer.length < n) {
      // Gathered first and joined once, so a large entry costs one copy, not one per chunk.
      const parts = [this.#buffer];
      let held = this.#buffer.length;
      while (held < n && !this.#ended) {
        const next = await this.#source.next();
        if (next.done) this.#ended = true;
        else {
          parts.push(next.value);
          held += next.value.length;
        }
      }
      this.#buffer = parts.length === 1 ? this.#buffer : concat(parts);
    }
    const out = this.#buffer.subarray(0, n);
    this.#buffer = this.#buffer.subarray(out.length);
    return out;
  }

  /** Whether anything is left after what was taken. */
  async more(): Promise<boolean> {
    return (await this.take(1)).length === 1;
  }
}

/** One entry as the archive holds it, its CRC already checked. */
export interface ZipEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/**
 * Each entry of a stored ZIP this module wrote, in order, read from a stream. Throws on anything it didn't write:
 * a compressed or deferred-size entry, a bad CRC, an unsafe name, a central directory that disagrees with the
 * entries, or an archive cut short, so a partial download never reads as whole.
 */
export async function* readZip(
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
): AsyncGenerator<ZipEntry> {
  const bytes = new Bytes(source);
  const local: Array<{ name: string; offset: number }> = [];
  const names = new Set<string>();
  let offset = 0;
  for (;;) {
    const head = await bytes.take(4);
    if (head.length < 4) throw new Error("The archive ends before its central directory: it is incomplete.");
    const signature = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, true);
    if (signature === CENTRAL) {
      await readCentral(bytes, head, local, offset);
      return;
    }
    if (signature !== LOCAL) throw new Error(`Unexpected bytes at offset ${offset}: not an entry.`);
    const fixed = await bytes.take(26);
    if (fixed.length < 26) throw new Error("The archive ends inside an entry: it is incomplete.");
    const view = new DataView(fixed.buffer, fixed.byteOffset, 26);
    const flags = view.getUint16(2, true);
    const method = view.getUint16(4, true);
    const crc = view.getUint32(10, true);
    const size = view.getUint32(14, true);
    const nameLength = view.getUint16(22, true);
    const extraLength = view.getUint16(24, true);
    if (method !== 0 || flags & 0x0008 || view.getUint32(18, true) !== size)
      throw new Error(`Entry at offset ${offset} isn't stored whole, as an export writes it.`);
    const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      await bytes.take(nameLength),
    );
    if (!safeEntryName(name)) throw new Error(`Unsafe entry name: ${JSON.stringify(name)}`);
    if (names.has(name)) throw new Error(`Two entries are named ${name}.`);
    names.add(name);
    await bytes.take(extraLength);
    const data = await bytes.take(size);
    if (data.length < size) throw new Error(`The archive ends inside ${name}: it is incomplete.`);
    if (crc32(data) !== crc) throw new Error(`${name} is damaged (its CRC doesn't match).`);
    local.push({ name, offset });
    offset += 30 + nameLength + extraLength + size;
    yield { name, bytes: data };
  }
}

/** Checks the central directory names every entry read, at its offset, and that the archive ends where it says. */
async function readCentral(
  bytes: Bytes,
  first: Uint8Array,
  local: ReadonlyArray<{ name: string; offset: number }>,
  start: number,
): Promise<void> {
  let head = first;
  let index = 0;
  let size = 0;
  for (;;) {
    const signature = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, true);
    if (signature !== CENTRAL) break;
    const fixed = await bytes.take(42);
    if (fixed.length < 42)
      throw new Error("The archive ends inside its central directory: it is incomplete.");
    const view = new DataView(fixed.buffer, fixed.byteOffset, 42);
    const nameLength = view.getUint16(24, true);
    const extraLength = view.getUint16(26, true);
    const commentLength = view.getUint16(28, true);
    const name = new TextDecoder().decode(await bytes.take(nameLength));
    const extra = await bytes.take(extraLength);
    await bytes.take(commentLength);
    let offset = view.getUint32(38, true);
    if (offset === MAX32 && extra.length >= 12)
      offset = Number(new DataView(extra.buffer, extra.byteOffset, extra.length).getBigUint64(4, true));
    const read = local[index];
    if (!read || read.name !== name || read.offset !== offset)
      throw new Error(`The central directory disagrees with the entries at ${name}.`);
    index++;
    size += 46 + nameLength + extraLength + commentLength;
    head = await bytes.take(4);
    if (head.length < 4) throw new Error("The archive ends inside its central directory: it is incomplete.");
  }
  if (index !== local.length) throw new Error("The central directory leaves out entries.");
  let signature = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, true);
  if (signature === END64) {
    const record = await bytes.take(52);
    const locator = await bytes.take(20);
    if (record.length < 52 || locator.length < 20) throw new Error("The archive's end is cut short.");
    const view = new DataView(record.buffer, record.byteOffset, 52);
    if (Number(view.getBigUint64(20, true)) !== local.length || Number(view.getBigUint64(44, true)) !== start)
      throw new Error("The archive's ZIP64 end record disagrees with its entries.");
    head = await bytes.take(4);
    signature = head.length === 4 ? new DataView(head.buffer, head.byteOffset, 4).getUint32(0, true) : 0;
  }
  if (signature !== END) throw new Error("The archive has no end record: it is incomplete.");
  const end = await bytes.take(18);
  if (end.length < 18) throw new Error("The archive's end record is cut short.");
  const view = new DataView(end.buffer, end.byteOffset, 18);
  const count = view.getUint16(6, true);
  if (count !== 0xffff && count !== local.length)
    throw new Error("The archive's end record miscounts its entries.");
  if (view.getUint32(8, true) !== Math.min(size, MAX32))
    throw new Error("The archive's end record disagrees with its central directory.");
  if (await bytes.more()) throw new Error("The archive has bytes after its end record.");
}
