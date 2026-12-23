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
