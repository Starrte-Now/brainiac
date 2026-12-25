import { folderLabel } from "./names.ts";

/** A folder whose one note says it all ("tum-msc-2027/application.md") is that note. */
const ALONE = /\/[^/]+\/(?:application|index|readme)\.md$/i;

/** The tree splits a path on its slashes, so a name keeps a stroke that only looks like one. */
const safe = (name: string) => name.replaceAll(/\s+/g, " ").replaceAll("/", "∕").trim();

const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");

/** Notes laid out by folder and called by their names: "facts/education/bsc.md" is Facts, Education, BSc Physics. */
export function namedPaths(
  notes: ReadonlyArray<{ readonly id: string; readonly path: string; readonly name: string }>,
): ReadonlyMap<string, string> {
  const siblings = new Map<string, number>();
  for (const { path } of notes) siblings.set(folderOf(path), (siblings.get(folderOf(path)) ?? 0) + 1);
  const folders = new Set<string>();
  const placed = notes.map(({ id, path, name }) => {
    const alone = ALONE.test(path) && siblings.get(folderOf(path)) === 1;
    const parts = path.split("/").slice(0, alone ? -2 : -1);
    const folder = parts.map((part) => safe(folderLabel(part)));
    for (let depth = 1; depth <= folder.length; depth++) folders.add(folder.slice(0, depth).join("/"));
    return { id, at: [...folder, safe(name) || safe(path)].join("/") };
  });
  const paths = new Map<string, string>();
  for (const { id, at } of placed) {
    let path = at;
    for (let n = 2; paths.has(path) || folders.has(path); n++) path = `${at} (${n})`;
    paths.set(path, id);
  }
  return paths;
}

/** Every folder on the way to these paths. */
export const foldersOf = (paths: ReadonlyArray<string>): Array<string> => [
  ...new Set(
    paths.flatMap((path) => {
      const parts = path.split("/").slice(0, -1);
      return parts.map((_, depth) => parts.slice(0, depth + 1).join("/"));
    }),
  ),
];

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export const inOrder = (paths: ReadonlyArray<string>) => paths.toSorted(byName.compare);

/** Paths with every word looked for, in a note's name or in a folder's above it. */
export function matching(paths: ReadonlyArray<string>, query: string): ReadonlyArray<string> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length === 0
    ? paths
    : paths.filter((path) => words.every((word) => path.toLowerCase().includes(word)));
}

const SHORT = 20;

/**
 * The folders that stand open: the ones the person opened, less the ones they closed. Of the rest, a short record is
 * seen whole; in a long one, one full folder would hide all the others, so only the top ones and the way to the note
 * being read are open.
 */
export const openFolders = (
  folders: ReadonlyArray<string>,
  notes: number,
  chosen: ReadonlyMap<string, boolean>,
  current: string | undefined,
): Array<string> =>
  folders.filter(
    (folder) =>
      chosen.get(folder) ??
      (notes <= SHORT || !folder.includes("/") || current?.startsWith(`${folder}/`) === true),
  );
