import { isUlid, pathKey, PathError, resolveFile, str, ulidTime } from "@kipi/core";
import type { SyncClient } from "@kipi/sync";

import { guessKinds, kindLabel, typedKind, UNNAMED } from "./names.ts";
import type { Kind } from "./names.ts";
import { fieldsIn } from "./record.ts";
import type { FileItem } from "./record.ts";

export interface Shelved {
  readonly file: FileItem;
  /** What the page calls it: its note's title, or else the name it came with, which tells three photos apart. */
  readonly name: string;
  readonly noteId: string | undefined;
  readonly notePath: string | undefined;
  /** What it is: the person's word, or its note's where they only let an agent read it. */
  readonly kind: string | null;
  readonly likely: Kind | undefined;
  /** When it came in, which is when its note was made. */
  readonly added: number | undefined;
  /** Whether its note has left the folder uploads land in. */
  readonly filed: boolean;
}

/** Where uploads land (UNORGANIZED in packages/base/src/vault.ts). */
const LANDING = "unorganized/";
/** What a file is called when it's handed over unnamed (handed.ts). */
const UNSAID = "document";

export interface Shelf {
  /** What someone just added first, then the rest, each by name as people count: page 2 before page 10. */
  readonly unsorted: ReadonlyArray<Shelved>;
  readonly groups: ReadonlyArray<{
    readonly kind: string;
    readonly label: string;
    readonly files: ReadonlyArray<Shelved>;
  }>;
  /** Every file in the order the page shows them. */
  readonly all: ReadonlyArray<Shelved>;
  /** Every file in the order `unsorted` has, sorted or not. */
  readonly byName: ReadonlyArray<Shelved>;
}

/** The title and id of the note about each file, read in one pass however many files there are. */
function notesByFile(client: SyncClient | undefined) {
  const found = new Map<
    string,
    {
      readonly id: string;
      readonly path: string;
      readonly title: string | undefined;
      readonly kind: string | undefined;
    }
  >();
  if (!client) return found;
  for (const [id, note] of client.state.remote) {
    const { file, title, kind } = fieldsIn(client, id, client.working(id) ?? note.raw) ?? {};
    if (typeof file !== "string") continue;
    try {
      const key = pathKey(resolveFile(note.path, file));
      if (!found.has(key)) found.set(key, { id, path: note.path, title: str(title), kind: str(kind) });
    } catch (error) {
      if (!(error instanceof PathError) && !(error instanceof Error)) throw error;
    }
  }
  return found;
}

const NAMES = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function shelfOf(
  client: SyncClient | undefined,
  files: ReadonlyArray<FileItem>,
  isNew: (sha256: string) => boolean = () => false,
): Shelf {
  const notes = notesByFile(client);
  const shelved = files
    .map((file): Shelved => {
      const note = file.path === null ? undefined : notes.get(pathKey(file.path));
      const own = file.name ?? (file.kind ? kindLabel(file.kind) : "A file with no name");
      return {
        file,
        name: note?.title === undefined || note.title === UNNAMED ? own : note.title,
        noteId: note?.id,
        notePath: note?.path,
        kind: file.kind === UNSAID && note?.kind !== undefined ? typedKind(note.kind) : file.kind,
        added: note && isUlid(note.id) ? ulidTime(note.id) : undefined,
        filed: note !== undefined && !pathKey(note.path).startsWith(LANDING),
        likely: file.confirmed ? undefined : guessKinds(file).likely,
      };
    })
    .toSorted(
      (a, b) =>
        Number(isNew(b.file.sha256)) - Number(isNew(a.file.sha256)) ||
        NAMES.compare(a.file.name ?? a.name, b.file.name ?? b.name),
    );
  const unsorted = shelved.filter(({ file }) => !file.confirmed);
  const groups = [
    ...Map.groupBy(
      shelved.filter(({ file }) => file.confirmed),
      ({ kind }) => kind ?? "other",
    ),
  ]
    .map(([kind, group]) => ({
      kind,
      label: kind === "other" ? "Everything else" : kindLabel(kind),
      files: group,
    }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
  return { unsorted, groups, all: [...unsorted, ...groups.flatMap((group) => group.files)], byName: shelved };
}

let walk: ReadonlyArray<string> = [];
/**
 * The files someone is going through, in the order they began with. Saying what one is moves it on the page, and the
 * next file mustn't change under their hand because of it.
 */
export function walkFrom(sha256: string, all: ReadonlyArray<Shelved>): ReadonlyArray<string> {
  const here = new Set(all.map(({ file }) => file.sha256));
  if (!walk.includes(sha256)) walk = [...here];
  else {
    const before = new Set(walk);
    walk = [...walk.filter((id) => here.has(id)), ...[...here].filter((id) => !before.has(id))];
  }
  return walk;
}
export const beginWalk = () => {
  walk = [];
};
