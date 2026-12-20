import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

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
      : typeof plugins === "object" &&
        plugins !== null &&
        (plugins as Record<string, unknown>)["sync"] === true;
    if (enabled)
      found.push("Obsidian Sync is on for this vault; turn it off, Kipi already syncs every device.");
  } catch {}
  return found;
}

export const inICloud = (root: string) =>
  resolve(root).startsWith(join(homedir(), "Library", "Mobile Documents") + sep);

export const isMassChange = (changed: number, total: number) =>
  changed > 50 || (changed >= 5 && changed * 10 > total);
