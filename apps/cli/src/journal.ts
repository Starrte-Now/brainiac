import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join, posix } from "node:path";

import { isUlid, parseNote } from "@kipi/core";
import { type } from "arktype";

import {
  ASIDE_NAME,
  asideFolder,
  inVault,
  isNamed,
  isTempOf,
  kind,
  metaFolder,
  readPlain,
  sha256Of,
} from "./disk.ts";
import type { Disk } from "./disk.ts";

const Digest = type("/^[0-9a-f]{64}$/");
/** `made` is a temp file still being written, `staged` the finished one, `spare` where the old file waits. */
const Op = type({
  op: "'place'",
  path: "string",
  "noteId?": "string",
  was: Digest.or("null"),
  now: Digest,
  made: "string",
  staged: "string",
  spare: "string",
  aside: "string | null",
  "from?": "string",
})
  .or({ op: "'remove'", path: "string", "noteId?": "string", moved: "string", aside: "string | null" })
  .or({ op: "'rename'", path: "string", to: "string", spare: "string" });
export type Op = typeof Op.infer;
const Noted = type("string.json.parse").to(Op);
const Started = type("string.json.parse").to({ id: "/^[0-9a-f]{16}$/" });

/**
 * What the daemon is about to do to the folder, written down first and cleared once `state.db` holds the result. A
 * daemon killed in between leaves it, and the next start undoes it (`undo`), so nothing has to be guessed from
 * whatever files are lying about. Digests only: a note's text stays in its file.
 */
export interface Journal {
  /** Names the open entries. `state.db` takes it with their result, which tells a finished write from a cut one. */
  readonly id: string | undefined;
  add(op: Op): void;
  clear(): void;
}

const fileOf = (root: string) => {
  const meta = metaFolder(root);
  return meta && join(meta, "writing");
};

/** Whatever is there goes, so nothing left in its place stops the next write from being noted. */
const discard = (root: string) => {
  const file = fileOf(root);
  if (file) rmSync(file, { recursive: true, force: true });
};

export function openJournal(root: string): Journal {
  let id: string | undefined;
  return {
    get id() {
      return id;
    },
    add(op) {
      const file = fileOf(root);
      if (!file) return;
      const first = id === undefined;
      id ??= randomBytes(8).toString("hex");
      try {
        const fd = openSync(
          file,
          constants.O_WRONLY |
            constants.O_CREAT |
            constants.O_NOFOLLOW |
            (first ? constants.O_TRUNC : constants.O_APPEND),
          0o600,
        );
        try {
          writeSync(fd, `${first ? `${JSON.stringify({ id })}\n` : ""}${JSON.stringify(op)}\n`);
          // A file only the record wrote can be written again. One the person's text is in can't.
          if (op.op !== "place" || op.was !== null) fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        // The write itself matters more: a note that must leave this laptop does, noted or not.
        console.error("kipi: couldn't note a write before making it:", error);
      }
    },
    clear() {
      if (id === undefined) return;
      id = undefined;
      discard(root);
    },
  };
}

/** What a daemon killed before `state.db` took its result (`done`) had begun, oldest first. */
function unfinished(
  disk: Disk,
  done: string | undefined,
  isNote: (path: string) => boolean,
): ReadonlyArray<Op> {
  const file = fileOf(disk.root);
  const [head = "", ...lines] = ((file && readPlain(file)) ?? "").split("\n").filter(Boolean);
  const started = Started(head);
  if (started instanceof type.errors || started.id === done) return [];
  // The line a kill cut short is let go: what it says hadn't begun.
  return lines.flatMap((line) => {
    const op = Noted(line);
    return op instanceof type.errors || !isSafe(disk, op, isNote) ? [] : [op];
  });
}

/**
 * The journal is in the vault, where something else could write it. So it moves only the daemon's own temp files, and
 * only to and from notes: never into an app's settings or scripts that happen to be in the folder.
 */
function isSafe(disk: Disk, op: Op, isNote: (path: string) => boolean): boolean {
  const temps =
    op.op === "place" ? [op.made, op.staged, op.spare] : op.op === "remove" ? [op.moved] : [op.spare];
  const paths = [op.path, ...(op.op === "rename" ? [op.to] : op.op === "place" && op.from ? [op.from] : [])];
  return (
    paths.every((path) => isNote(path) && inVault(disk, path)) &&
    temps.every((temp) => isTempOf(temp, op.path) && kind(join(disk.root, temp)) !== "other") &&
    (op.op === "rename" || op.aside === null || ASIDE_NAME.test(op.aside)) &&
    (op.op === "rename" || op.noteId === undefined || isUlid(op.noteId))
  );
}

interface Found {
  /** Text the person may still want that has no place in the folder any more, and the kept file it is in. */
  readonly keep: (left: {
    readonly path: string;
    readonly text: string;
    readonly noteId: string | undefined;
    readonly aside: string | undefined;
  }) => void;
  /** Something else is at `path` now. If it is the same note, the person saved over the text with this digest. */
  readonly changed: (path: string, noteId: string | undefined, digest: string) => void;
}

/**
 * Puts the folder back as it was before `ops`, newest first. A file the person has changed or deleted since keeps
 * what they did, and the text it had before is handed to `keep`. Doing it twice changes nothing more, so a kill in
 * here is no different.
 */
function undo(
  disk: Disk,
  ops: ReadonlyArray<Op>,
  isNote: (path: string) => boolean,
  { keep, changed }: Found,
): void {
  const at = (path: string) => join(disk.root, path);
  const digest = (path: string) => {
    const text = readPlain(at(path));
    return text === undefined ? undefined : sha256Of(text);
  };
  const isNoteOf = (path: string, noteId: string | undefined) => {
    const text = readPlain(at(path));
    try {
      return text !== undefined && noteId !== undefined && parseNote(text).data["id"] === noteId;
    } catch {
      return false;
    }
  };
  const there = (path: string) => kind(at(path)) !== "none";
  const drop = (path: string) => rmSync(at(path), { force: true });
  const folder = asideFolder(disk);
  const asideOf = (name: string | null) =>
    name !== null && folder && existsSync(join(folder, name))
      ? posix.join(".kipi", "displaced", name)
      : undefined;
  const settle = (from: string, op: Exclude<Op, { op: "rename" }>) => {
    const text = readPlain(at(from));
    if (text === undefined) return;
    if (folder && op.aside !== null) {
      renameSync(at(from), join(folder, op.aside));
      keep({ path: op.path, text, noteId: op.noteId, aside: op.aside });
    } else {
      keep({ path: op.path, text, noteId: op.noteId, aside: undefined });
      drop(from);
    }
  };

  const undoOne = (op: Op) => {
    if (op.op === "rename") {
      if (there(op.spare)) {
        if (!there(op.path)) renameSync(at(op.spare), at(op.path));
      } else if (isNamed(disk.root, op.to) && !isNamed(disk.root, op.path))
        renameSync(at(op.to), at(op.path));
      return;
    }
    if (op.op === "remove") {
      const old = there(op.moved) ? op.moved : asideOf(op.aside);
      if (old === undefined) return;
      if (!there(op.path)) renameSync(at(old), at(op.path));
      else if (digest(op.path) === digest(old)) drop(old);
      else settle(old, op);
      return;
    }
    drop(op.made);
    const isOurs = digest(op.path) === op.now;
    if (op.was === null) {
      if (isOurs) drop(op.path);
      else if (op.from === undefined && there(op.path)) changed(op.path, op.noteId, op.now);
      // The person has edited the note where it moved to, so the move stands.
      else if (op.from !== undefined && digest(op.from) === op.now && isNoteOf(op.path, op.noteId))
        drop(op.from);
      drop(op.staged);
      return;
    }
    if (digest(op.staged) === op.now && !isOurs) {
      // Nothing took the file's place. Windows may have moved it to its spare name first.
      if (there(op.spare)) {
        // In history alone: beside this file's own aside name it would pass for a swap that did happen.
        if (there(op.path)) settle(op.spare, { ...op, aside: null });
        else renameSync(at(op.spare), at(op.path));
      }
      drop(op.staged);
      return;
    }
    const old = [op.staged, op.spare].find(there) ?? asideOf(op.aside);
    if (old === undefined) return;
    if (isOurs) return renameSync(at(old), at(op.path));
    if (there(op.path)) changed(op.path, op.noteId, op.now);
    settle(old, op);
  };
  for (const op of ops.toReversed()) {
    try {
      // Again, as what is on the disk now decides it: a step before this one, or something else, may have changed it.
      if (!isSafe(disk, op, isNote)) continue;
      undoOne(op);
    } catch (error) {
      // A program may hold the file. What is left beside it is still found by its name, and kept for `kipi restore`.
      console.error(`kipi: couldn't undo a cut-short write to ${op.path}:`, error);
    }
  }
}

/**
 * Undoes what a kill cut short, `done` being the last journal `state.db` took. The journal goes only once `found` has
 * recorded everything, so a kill before then means doing it again.
 */
export function recover(
  disk: Disk,
  done: string | undefined,
  isNote: (path: string) => boolean,
  found: Found,
): void {
  undo(disk, unfinished(disk, done, isNote), isNote, found);
  discard(disk.root);
}
