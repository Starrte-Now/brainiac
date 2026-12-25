const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const crc32 = (bytes: Uint8Array) => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

export interface ZipFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

const UINT32 = 0xffffffff;
const UINT16 = 0xffff;

/** A file's two headers, stored and with no time. `at` is where its first one starts. */
function headers({ name, bytes }: ZipFile, at: number): { local: Uint8Array; central: Uint8Array } {
  const path = new TextEncoder().encode(name);
  const crc = crc32(bytes);
  const far = at >= UINT32;
  // Version 2.0 (4.5 past 4 GB), general purpose bit 11 (the name is UTF-8).
  const fields = (view: DataView, from: number, version: number) => {
    view.setUint16(from, version, true);
    view.setUint16(from + 2, 0x0800, true);
    view.setUint16(from + 4, 0, true);
    view.setUint32(from + 6, 0, true);
    view.setUint32(from + 10, crc, true);
    view.setUint32(from + 14, bytes.length, true);
    view.setUint32(from + 18, bytes.length, true);
    view.setUint16(from + 22, path.length, true);
  };
  const local = new Uint8Array(30 + path.length);
  const localView = new DataView(local.buffer);
  localView.setUint32(0, 0x04034b50, true);
  fields(localView, 4, 20);
  local.set(path, 30);
  const central = new Uint8Array(46 + path.length + (far ? 12 : 0));
  const centralView = new DataView(central.buffer);
  centralView.setUint32(0, 0x02014b50, true);
  centralView.setUint16(4, far ? 45 : 20, true);
  fields(centralView, 6, far ? 45 : 20);
  centralView.setUint32(42, far ? UINT32 : at, true);
  central.set(path, 46);
  if (far) {
    centralView.setUint16(30, 12, true);
    centralView.setUint16(46 + path.length, 1, true);
    centralView.setUint16(48 + path.length, 8, true);
    centralView.setBigUint64(50 + path.length, BigInt(at), true);
  }
  return { local, central };
}

/** What closes a zip whose `count` central headers take `size` bytes from `at`. Past the old limits it says so twice. */
function ending(count: number, size: number, at: number): Uint8Array {
  const far = count >= UINT16 || size >= UINT32 || at >= UINT32;
  const end = new Uint8Array(far ? 98 : 22);
  const view = new DataView(end.buffer);
  if (far) {
    view.setUint32(0, 0x06064b50, true);
    view.setBigUint64(4, 44n, true);
    view.setUint16(12, 45, true);
    view.setUint16(14, 45, true);
    view.setBigUint64(24, BigInt(count), true);
    view.setBigUint64(32, BigInt(count), true);
    view.setBigUint64(40, BigInt(size), true);
    view.setBigUint64(48, BigInt(at), true);
    view.setUint32(56, 0x07064b50, true);
    view.setBigUint64(64, BigInt(at + size), true);
    view.setUint32(72, 1, true);
  }
  const last = far ? 76 : 0;
  view.setUint32(last, 0x06054b50, true);
  view.setUint16(last + 8, Math.min(count, UINT16), true);
  view.setUint16(last + 10, Math.min(count, UINT16), true);
  view.setUint32(last + 12, Math.min(size, UINT32), true);
  view.setUint32(last + 16, Math.min(at, UINT32), true);
  return end;
}

/** A zip piece by piece, holding one file's bytes at a time, so it can be larger than memory. */
export async function* zipping(
  files: AsyncIterable<ZipFile> | Iterable<ZipFile>,
  start = 0,
): AsyncGenerator<Uint8Array> {
  const central: Array<Uint8Array> = [];
  let at = start;
  for await (const file of files) {
    const header = headers(file, at);
    central.push(header.central);
    yield header.local;
    yield file.bytes;
    at += header.local.length + file.bytes.length;
  }
  yield* central;
  yield ending(
    central.length,
    central.reduce((sum, part) => sum + part.length, 0),
    at,
  );
}

export function zip(files: ReadonlyArray<ZipFile>): Uint8Array {
  const parts: Array<Uint8Array> = [];
  const central: Array<Uint8Array> = [];
  let at = 0;
  for (const file of files) {
    const header = headers(file, at);
    parts.push(header.local, file.bytes);
    central.push(header.central);
    at += header.local.length + file.bytes.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const all = [...parts, ...central, ending(files.length, size, at)];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let written = 0;
  for (const part of all) {
    out.set(part, written);
    written += part.length;
  }
  return out;
}
