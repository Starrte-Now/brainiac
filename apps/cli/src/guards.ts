import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

import { holdsGrades, isUlid, pathKey, resolveRelation, str } from "@kipi/core";
import type { Fields } from "@kipi/core";

const CONFLICT_COPY = [
  / \(conflicted copy[^)]*\)\.md$/i, // Dropbox, Obsidian Sync
  /\.sync-conflict-[^/]*\.md$/i, // Syncthing
];

export function isNote(path: string, inICloud = false): boolean {
  if (!path.endsWith(".md")) return false;
  if (path.split(/[\\/]/).some((part) => part.startsWith("."))) return false;
  if (CONFLICT_COPY.some((pattern) => pattern.test(path))) return false;
  // iCloud's conflict copy adds " 2" to the name; only inside iCloud, where a real note rarely ends so.
  return !(inICloud && / \d+\.md$/.test(path));
}

export function otherSyncTools(root: string): Array<string> {
  const vault = resolve(root);
  const found: Array<string> = [];
  if (/\/(GoogleDrive-[^/]+|Google Drive|My Drive)\//.test(`${vault}/`)) {
    found.push(
      'Google Drive syncs this folder; its conflict copies ("name (1).md") sync as notes of their own.',
    );
  }
  if (inICloud(vault))
    found.push('iCloud Drive syncs this folder; its conflict copies ("name 2.md") are ignored.');
  for (let dir = vault; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".dropbox")) || existsSync(join(dir, ".dropbox.cache"))) {
      found.push("Dropbox syncs this folder; its conflicted copies are ignored.");
      break;
    }
    if (dirname(dir) === dir) break;
  }
  try {
    const plugins: unknown = JSON.parse(readFileSync(join(vault, ".obsidian", "core-plugins.json"), "utf8"));
    const enabled = Array.isArray(plugins)
      ? plugins.includes("sync")
      : typeof plugins === "object" && plugins !== null && "sync" in plugins && plugins.sync === true;
    if (enabled)
      found.push("Obsidian Sync is on for this vault; turn it off, Kipi already syncs every device.");
  } catch {}
  return found;
}

export const inICloud = (root: string) =>
  resolve(root).startsWith(join(homedir(), "Library", "Mobile Documents") + sep);

export const isMassChange = (changed: number, total: number) =>
  changed > 50 || (changed >= 5 && changed * 10 > total);

/**
 * The notes still classed normal that the record will make sensitive once it catches up: those holding grades, and the
 * questions about them.
 */
export function gradedAhead(
  notes: ReadonlyArray<{
    readonly id: string;
    readonly path: string;
    readonly class: string;
    readonly data: Fields;
  }>,
): Set<string> {
  const normal = notes.filter((note) => note.class === "normal");
  const graded = normal.filter((note) => holdsGrades(note.data));
  const ids = new Set(graded.map((note) => note.id));
  const paths = new Set(graded.map((note) => pathKey(note.path)));
  for (const { id, path, data } of normal) {
    const target = data["type"] === "Question" ? str(data["about"]) : undefined;
    if (target === undefined) continue;
    if (isUlid(target)) {
      if (ids.has(target)) ids.add(id);
      continue;
    }
    try {
      if (paths.has(pathKey(resolveRelation(path, target)))) ids.add(id);
    } catch {
      continue;
    }
  }
  return ids;
}

const TEMPORARY =
  /(^|\/)(\.|~\$|Thumbs\.db$|desktop\.ini$)|~$|\.(tmp|temp|part|partial|crdownload|swp|swo)$|\.download(\/|$)/i;

export const isTemporary = (path: string) => TEMPORARY.test(path);

/** Any markdown file is a note's or nobody's: its text goes through the notes' own sync, never up as a file. */
export const isMarkdown = (path: string) => /\.md$/i.test(path);

const ON_WINDOWS = /[<>:"|?*]|[. ](\/|$)/;

/** Why a file from the record can't sit at its path in the folder. */
export function unplaceable(path: string, platform = process.platform): string | undefined {
  if (isMarkdown(path)) return "a markdown file here would sync as a note, so it stays in your record";
  if (path.split("/").some((part) => part.startsWith("."))) return "its name is a hidden file's";
  if (platform === "win32" && ON_WINDOWS.test(path)) return "Windows can't hold a file with this name";
  return undefined;
}

/** What `kipi sensitive on` says before it asks. */
export const KEEPS_SENSITIVE = (
  vault: string,
) => `This puts your sensitive notes, and the files beside them, on this laptop as plain files in
${vault}: grades, test scores, health, money and the people in your record.

- Any app, sync tool or person that can open that folder can read them. So can an agent working outside Kipi's tools.
- Passports, IDs, visas, bank statements and files you haven't confirmed still never come here. Nor do secrets.
- Only do this on a laptop that is yours, with its disk encrypted.
`;
