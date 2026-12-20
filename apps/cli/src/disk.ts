import { randomBytes } from "node:crypto";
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
  writeSync,
} from "node:fs";
import { basename, dirname, join, posix, sep } from "node:path";

import { isUlid, normalizePath } from "@kipi/core";

import { exchange } from "./swap.ts";

export type Step = "temp" | "swapped" | "read";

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
}

const read = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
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
  if (path.split("/").some((part) => Buffer.byteLength(part) > 255)) return false;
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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return read(full);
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

function tempName(full: string): string {
  const name = `${TEMP}${randomBytes(4).toString("hex")}-${basename(full)}`;
  return join(dirname(full), Buffer.byteLength(name) > 255 ? name.slice(0, TEMP.length + 8) : name);
}

function temp(full: string, text: string): string {
  mkdirSync(dirname(full), { recursive: true });
  const path = tempName(full);
  const fd = openSync(path, "wx");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return path;
}

export const ASIDE_NAME = /^\d+-[0-9a-f]{8}-([0-9A-Z]{26})$/;

function realFolder(dir: string): boolean {
  const stat = lstatSync(dir);
  return stat.isDirectory() && !stat.isSymbolicLink();
}

export function asideFolder(disk: Disk): string | undefined {
  if (!disk.aside) return undefined;
  try {
    const meta = dirname(disk.aside);
    if (!realFolder(meta) || realpathSync(meta) !== join(realpathSync(disk.root), basename(meta)))
      return undefined;
    try {
      mkdirSync(disk.aside);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    return realFolder(disk.aside) ? disk.aside : undefined;
  } catch {
    return undefined;
  }
}

function kind(path: string): "file" | "none" | "other" {
  try {
    return lstatSync(path).isFile() ? "file" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw error;
  }
}

function keep(disk: Disk, file: string, noteId: string | undefined): string | undefined {
  const folder = noteId !== undefined && isUlid(noteId) ? asideFolder(disk) : undefined;
  if (folder) {
    const name = `${Date.now()}-${randomBytes(4).toString("hex")}-${noteId}`;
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
): Placed {
  const full = join(disk.root, path);
  if (kind(full) === "other") return TAKEN;
  mkdirSync(dirname(full), { recursive: true });
  if (!inVault(disk, path)) return TAKEN;
  const staged = temp(full, text);
  disk.step?.("temp", path);
  let kept: string | undefined;
  let retained = false;
  try {
    if (expected === undefined) {
      try {
        linkSync(staged, full);
        return { disk: text };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        return kind(full) === "none" ? place(disk, path, text, undefined, noteId) : TAKEN;
      }
    }
    const swap = disk.exchange ?? exchange;
    const outcome = swap(staged, full, tempName(full));
    if (outcome === "unsupported") return { disk: readPlainFile(full), waiting: true };
    if (outcome === "missing") return { disk: undefined };
    if (kind(staged) !== "file") {
      swap(staged, full, tempName(full));
      return TAKEN;
    }
    retained = true;
    disk.step?.("swapped", path);
    const displaced = readFileSync(staged, "utf8");
    disk.step?.("read", path);
    kept = keep(disk, staged, noteId);
    const aside = kept === undefined ? {} : { aside: kept };
    if (displaced === "") return { disk: text, displaced: expected, ...aside };
    return displaced === expected
      ? { disk: text, displaced, ...aside }
      : { disk: text, displaced, unseen: displaced, ...aside };
  } finally {
    if (!retained) rmSync(staged, { force: true });
  }
}

const readPlainFile = (path: string) => (kind(path) === "file" ? read(path) : undefined);

export function remove(disk: Disk, path: string, expected: string, noteId?: string): Placed {
  const full = join(disk.root, path);
  const there = kind(full);
  if (there === "none") return { disk: undefined };
  if (there === "other") return TAKEN;
  const moved = tempName(full);
  try {
    renameSync(full, moved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { disk: undefined };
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
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  let kept: string | undefined;
  if (back) rmSync(moved, { force: true });
  else kept = keep(disk, moved, noteId);
  const found = readPlainFile(full);
  const unseen = found ?? (text === expected ? undefined : text);
  return {
    disk: found,
    displaced: text,
    ...(kept !== undefined && { aside: kept }),
    ...(unseen !== undefined && { unseen }),
  };
}
