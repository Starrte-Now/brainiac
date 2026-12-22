import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, dirname, extname, join, posix, sep } from "node:path";

import { isUlid, normalizePath, pathKey } from "@kipi/core";

import { codeOf } from "./errors.ts";
import type { Journal } from "./journal.ts";
import { exchange } from "./swap.ts";

const NAME_MAX = 255;

/** Where a write is, for tests that stop it there. */
export type Step = "journaled" | "made" | "temp" | "swapped" | "read" | "kept" | "indexed" | "committed";

export interface Placed {
  readonly disk: string | undefined;
  readonly displaced?: string;
  readonly aside?: string;
  readonly unseen?: string;
  readonly waiting?: true;
  readonly taken?: true;
}

export interface Disk {
  readonly root: string;
  readonly aside?: string;
  readonly discardUnkept?: boolean;
  readonly step?: (step: Step, path: string) => void;
  readonly exchange?: typeof exchange;
  /** Told what is about to happen to the folder, before it does. */
  readonly journal?: Pick<Journal, "add">;
}

const read = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
};

export function inVault(disk: Disk, path: string): boolean {
  try {
    normalizePath(path);
  } catch {
    return false;
  }
  if ([...path].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) return false;
  if (path.split("/").some((part) => Buffer.byteLength(part) > NAME_MAX)) return false;
  const root = realpathSync(disk.root);
  let dir = dirname(join(disk.root, path));
  while (!existsSync(dir)) dir = dirname(dir);
  const real = realpathSync(dir);
  return real === root || real.startsWith(root + sep);
}

export function readNote(disk: Disk, path: string): string | undefined | null {
  const full = join(disk.root, path);
  try {
    if (!lstatSync(full).isFile()) return null;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    throw error;
  }
  return read(full);
}

/** Whether a file goes by exactly this name. Where case doesn't matter, its old name still opens it. */
export function isNamed(root: string, path: string): boolean {
  const parts = path.split("/");
  try {
    return parts.every((part, i) => readdirSync(join(root, ...parts.slice(0, i))).includes(part));
  } catch {
    return false;
  }
}

export function walkVault(root: string, dir = ""): Array<string> {
  let entries;
  try {
    entries = readdirSync(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return entry.name.startsWith(".") ? [] : walkVault(root, path);
    return [path];
  });
}

export function readPlain(file: string): string | undefined {
  try {
    return lstatSync(file).isFile() ? readFileSync(file, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

const TEMP = ".~kipi-";

export function tempTarget(path: string): string | undefined {
  const name = basename(path);
  if (!name.startsWith(TEMP)) return undefined;
  const target = name.slice(TEMP.length + 9);
  return target ? posix.join(posix.dirname(path), target) : undefined;
}

/** A new temp name beside the file at `path`. */
export function tempBeside(path: string): string {
  const name = `${TEMP}${randomBytes(4).toString("hex")}-${posix.basename(path)}`;
  return posix.join(
    posix.dirname(path),
    Buffer.byteLength(name) > NAME_MAX ? name.slice(0, TEMP.length + 8) : name,
  );
}

export const isTempOf = (temp: string, path: string): boolean =>
  posix.basename(temp).startsWith(TEMP) &&
  posix.dirname(temp) === posix.dirname(path) &&
  !temp.includes("\\");

/** Writes a file under one name and gives it `staged` only once it is whole, so no half of one is taken for it. */
function writeWhole(disk: Disk, made: string, staged: string, text: string): void {
  const fd = openSync(join(disk.root, made), "wx");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  disk.step?.("made", made);
  renameSync(join(disk.root, made), join(disk.root, staged));
}

export const ASIDE_NAME = /^\d+-[0-9a-f]{8}-([0-9A-Z]{26})$/;

function realFolder(dir: string): boolean {
  const stat = lstatSync(dir);
  return stat.isDirectory() && !stat.isSymbolicLink();
}

/** The vault's own `.kipi`, or nothing when something else is there, such as a link out of the vault. */
export function metaFolder(root: string): string | undefined {
  try {
    const meta = join(root, ".kipi");
    return realFolder(meta) && realpathSync(meta) === join(realpathSync(root), ".kipi") ? meta : undefined;
  } catch {
    return undefined;
  }
}

export function asideFolder(disk: Disk): string | undefined {
  if (!disk.aside || !metaFolder(disk.root)) return undefined;
  try {
    try {
      mkdirSync(disk.aside);
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
    return realFolder(disk.aside) ? disk.aside : undefined;
  } catch {
    return undefined;
  }
}

export function kind(path: string): "file" | "none" | "other" {
  try {
    return lstatSync(path).isFile() ? "file" : "other";
  } catch (error) {
    if (codeOf(error) === "ENOENT") return "none";
    throw error;
  }
}

const asideName = (disk: Disk, noteId: string | undefined): string | null =>
  noteId !== undefined && isUlid(noteId) && asideFolder(disk)
    ? `${Date.now()}-${randomBytes(4).toString("hex")}-${noteId}`
    : null;

function keep(disk: Disk, file: string, name: string | null): string | undefined {
  const folder = name === null ? undefined : asideFolder(disk);
  if (folder && name !== null) {
    try {
      renameSync(file, join(folder, name));
      return name;
    } catch {}
  }
  if (disk.discardUnkept) rmSync(file, { force: true });
  return undefined;
}

const TAKEN: Placed = { disk: undefined, taken: true };

export function place(
  disk: Disk,
  path: string,
  text: string,
  expected: string | undefined,
  noteId?: string,
  /** Where the note's file is now, when this is the first half of moving it. */
  from?: string,
): Placed {
  const full = join(disk.root, path);
  if (kind(full) === "other") return TAKEN;
  mkdirSync(dirname(full), { recursive: true });
  if (!inVault(disk, path)) return TAKEN;
  const [made, staged, spare] = [tempBeside(path), tempBeside(path), tempBeside(path)];
  const aside = expected === undefined ? null : asideName(disk, noteId);
  disk.journal?.add({
    op: "place",
    path,
    ...(noteId !== undefined && { noteId }),
    was: expected === undefined ? null : sha256Of(expected),
    now: sha256Of(text),
    made,
    staged,
    spare,
    aside,
    ...(from !== undefined && { from }),
  });
  disk.step?.("journaled", path);
  writeWhole(disk, made, staged, text);
  disk.step?.("temp", path);
  const stagedFull = join(disk.root, staged);
  let kept: string | undefined;
  let retained = false;
  try {
    if (expected === undefined) {
      try {
        linkSync(stagedFull, full);
        disk.step?.("swapped", path);
        return { disk: text };
      } catch (error) {
        if (codeOf(error) !== "EEXIST") throw error;
        return kind(full) === "none" ? place(disk, path, text, undefined, noteId, from) : TAKEN;
      }
    }
    const swap = disk.exchange ?? exchange;
    const outcome = swap(stagedFull, full, join(disk.root, spare));
    if (outcome === "unsupported") return { disk: readPlainFile(full), waiting: true };
    if (outcome === "missing") return { disk: undefined };
    if (kind(stagedFull) !== "file") {
      swap(stagedFull, full, join(disk.root, spare));
      return TAKEN;
    }
    retained = true;
    disk.step?.("swapped", path);
    const displaced = readFileSync(stagedFull, "utf8");
    disk.step?.("read", path);
    kept = keep(disk, stagedFull, aside);
    disk.step?.("kept", path);
    const setAside = kept === undefined ? {} : { aside: kept };
    if (displaced === "") return { disk: text, displaced: expected, ...setAside };
    return displaced === expected
      ? { disk: text, displaced, ...setAside }
      : { disk: text, displaced, unseen: displaced, ...setAside };
  } finally {
    if (!retained) rmSync(stagedFull, { force: true });
  }
}

const readPlainFile = (path: string) => (kind(path) === "file" ? read(path) : undefined);

export function remove(disk: Disk, path: string, expected: string, noteId?: string): Placed {
  const full = join(disk.root, path);
  const there = kind(full);
  if (there === "none") return { disk: undefined };
  if (there === "other") return TAKEN;
  const temp = tempBeside(path);
  const aside = asideName(disk, noteId);
  disk.journal?.add({
    op: "remove",
    path,
    ...(noteId !== undefined && { noteId }),
    moved: temp,
    aside,
  });
  disk.step?.("journaled", path);
  const moved = join(disk.root, temp);
  try {
    renameSync(full, moved);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { disk: undefined };
    throw error;
  }
  if (kind(moved) !== "file") {
    renameSync(moved, full);
    return TAKEN;
  }
  disk.step?.("swapped", path);
  const text = readFileSync(moved, "utf8");
  disk.step?.("read", path);
  let back = false;
  if (text !== expected) {
    try {
      linkSync(moved, full);
      back = true;
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
  }
  let kept: string | undefined;
  if (back) rmSync(moved, { force: true });
  else kept = keep(disk, moved, aside);
  disk.step?.("kept", path);
  const found = readPlainFile(full);
  const unseen = found ?? (text === expected ? undefined : text);
  return {
    disk: found,
    displaced: text,
    ...(kept !== undefined && { aside: kept }),
    ...(unseen !== undefined && { unseen }),
  };
}

/** The exact bytes a file is expected to hold. Anything else at its path is the person's own. */
export interface Copy {
  readonly sha256: string;
  readonly bytes: number;
}

export type Outcome = "done" | "missing" | "changed" | "taken";

export const sha256Of = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

const incoming = (disk: Disk) => asideFolder({ ...disk, aside: join(disk.root, ".kipi", "incoming") });

function stage(disk: Disk): string {
  const folder = incoming(disk);
  if (!folder) throw new Error("The vault's .kipi folder isn't a plain folder, so files can't be written.");
  return join(folder, randomBytes(8).toString("hex"));
}

/** A crash can leave a verified file here on its way in or out. The record or the person's folder has the other copy. */
export function clearIncoming(disk: Disk): void {
  const folder = incoming(disk);
  if (folder) for (const name of readdirSync(folder)) rmSync(join(folder, name), { force: true });
}

export function holds(disk: Disk, path: string, copy: Copy): boolean {
  return inVault(disk, path) && isCopy(join(disk.root, path), copy);
}

function isCopy(full: string, copy: Copy): boolean {
  if (kind(full) !== "file" || lstatSync(full).size !== copy.bytes) return false;
  return sha256Of(readFileSync(full)) === copy.sha256;
}

/** Puts a file in the folder whole or not at all, and never over anything. */
export function placeFile(disk: Disk, path: string, bytes: Uint8Array): Outcome {
  const full = join(disk.root, path);
  if (!inVault(disk, path) || kind(full) !== "none") return "taken";
  const staged = stage(disk);
  try {
    const fd = openSync(staged, "wx");
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    disk.step?.("temp", path);
    mkdirSync(dirname(full), { recursive: true });
    return inVault(disk, path) && linked(staged, full) ? "done" : "taken";
  } finally {
    rmSync(staged, { force: true });
  }
}

function linked(from: string, to: string): boolean {
  try {
    linkSync(from, to);
    return true;
  } catch (error) {
    if (codeOf(error) === "EEXIST") return false;
    throw error;
  }
}

/** Takes a file off the disk only while it still holds what Kipi put there. */
export function removeFile(disk: Disk, path: string, copy: Copy): Outcome {
  if (!inVault(disk, path)) return "changed";
  const full = join(disk.root, path);
  if (kind(full) === "none") return "missing";
  if (!isCopy(full, copy)) return "changed";
  const staged = stage(disk);
  renameSync(full, staged);
  disk.step?.("swapped", path);
  if (!isCopy(staged, copy)) {
    const ext = extname(full);
    const beside = `${full.slice(0, full.length - ext.length)} (kept ${basename(staged)})${ext}`;
    if (!linked(staged, full)) linkSync(staged, beside);
    rmSync(staged, { force: true });
    return "changed";
  }
  rmSync(staged, { force: true });
  return "done";
}

export function moveFile(disk: Disk, from: string, to: string, copy: Copy): Outcome {
  if (!inVault(disk, from) || !inVault(disk, to)) return "taken";
  const [source, target] = [join(disk.root, from), join(disk.root, to)];
  if (kind(source) === "none") return "missing";
  if (!isCopy(source, copy)) return "changed";
  if (pathKey(from) === pathKey(to) && kind(target) !== "none") {
    const [a, b] = [lstatSync(source), lstatSync(target)];
    if (a.dev !== b.dev || a.ino !== b.ino) return "taken";
    const staged = stage(disk);
    renameSync(source, staged);
    renameSync(staged, target);
    return "done";
  }
  mkdirSync(dirname(target), { recursive: true });
  if (!inVault(disk, to)) return "taken";
  if (!linked(source, target) && !isCopy(target, copy)) return "taken";
  removeFile(disk, from, copy);
  return "done";
}
