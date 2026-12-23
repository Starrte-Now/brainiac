import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, relative, resolve, isAbsolute } from "node:path";

import { MAX_UPLOAD_BYTES } from "@kipi/base";

import type { FileCloud } from "./file-cloud.ts";
import { Refused } from "./file-cloud.ts";

const MB = 1024 * 1024;

const inside = (folder: string, path: string) => {
  const way = relative(folder, path);
  return way !== "" && !way.startsWith("..") && !isAbsolute(way);
};

/** Why a path named on the command line isn't a file to send, from its name and size alone. */
function refusal(path: string, vault: string | undefined): string | undefined {
  const found = lstatSync(path, { throwIfNoEntry: false });
  if (!found) return "there's no such file";
  // A link's name says nothing about what it points at, so what would be sent is never a surprise.
  if (found.isSymbolicLink()) return "it's a link: name the file itself";
  if (found.isDirectory()) return "it's a folder: name the files in it";
  if (!found.isFile()) return "it isn't a file";
  if (found.size === 0) return "it's empty";
  if (found.size > MAX_UPLOAD_BYTES) return `it's larger than ${MAX_UPLOAD_BYTES / MB} MB`;
  if (
    vault !== undefined &&
    statSync(vault, { throwIfNoEntry: false }) &&
    inside(realpathSync(vault), realpathSync(path))
  )
    return "it's in your Kipi folder, which syncs by itself";
  return undefined;
}

export interface Added {
  readonly lines: ReadonlyArray<string>;
  /** Whether every file named went. */
  readonly ok: boolean;
}

/** Sends files from anywhere on this computer. The originals stay where they are. */
export async function addFiles(
  paths: ReadonlyArray<string>,
  cloud: Pick<FileCloud, "save">,
  { vault, server }: { readonly vault: string | undefined; readonly server: string },
): Promise<Added> {
  const lines: Array<string> = [];
  let added = 0;
  let opens = false;
  for (const path of paths.map((name) => resolve(name))) {
    const name = basename(path);
    const why = refusal(path, vault);
    if (why !== undefined) {
      lines.push(`${name}: not added, ${why}.`);
      continue;
    }
    try {
      const saved = await cloud.save(
        { bytes: new Uint8Array(readFileSync(path)), name },
        new AbortController().signal,
      );
      added++;
      opens ||= saved.opens ?? false;
      lines.push(`${name}: added.`);
    } catch (error) {
      lines.push(`${name}: not added. ${error instanceof Error ? error.message : String(error)}`);
      if (!(error instanceof Refused)) {
        lines.push("Stopped there: nothing after it was sent.");
        break;
      }
    }
  }
  if (added > 0)
    lines.push(
      opens
        ? 'Agents can read these in about a minute, once the checks have read them: their notes are the Documents titled "Uploaded document". For each, set a title, kind, issuer and dates, move it where that kind of document lives, and add the facts it proves. Photos, scans, IDs and bank statements wait for the person.'
        : `They wait on Files at ${server} until the person says what each one is, or gives them to their agent there.`,
    );
  return { lines, ok: added === paths.length };
}
