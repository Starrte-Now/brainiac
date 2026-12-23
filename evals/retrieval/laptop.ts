import { fileOwner, laptopFiles, putChunks } from "../../packages/base/src/index.ts";
import { embedRecord } from "../shared/embed.ts";
import type { Embed } from "../shared/embed.ts";
import { atLeast } from "../shared/gates.ts";
import { connection, fixtureRecord } from "../shared/world.ts";
import {
  addFiles,
  callFor,
  CASES,
  CLEARED,
  CLEARED_CASE,
  FILES,
  K,
  RECORD,
  retrieve,
  uploadCases,
} from "./cases.ts";

const ROUTES = ["search", "ask"] as const;

/**
 * Uploads offline, apart from the note scores: the record as a laptop that keeps sensitive notes has it, with the text
 * of the files it may keep and no other.
 */
export async function uploadsOffline(embed: Embed, model: string) {
  const now = Date.now();
  const { sql } = fixtureRecord(RECORD);
  addFiles(sql, now, [...FILES, CLEARED]);
  const reader = connection(sql, "read", true).connection;
  const kept = new Set(laptopFiles(sql, reader, true).map((file) => file.id));
  const all = sql.all<{ sha256: string }>("SELECT sha256 FROM files").map((file) => file.sha256);
  const names = sql
    .all<{ sha256: string; name: string }>("SELECT sha256, name FROM files")
    .flatMap((file) => (kept.has(file.sha256) ? [file.name] : []));
  for (const id of all) {
    if (kept.has(id)) continue;
    putChunks(sql, fileOwner(id), 0, []);
    sql.all("DELETE FROM files WHERE sha256 = ?", id);
  }
  await embedRecord(sql, embed, model);
  const offline = { whole: true, passages: true, offline: { syncedAt: now, sensitive: "all" as const } };
  const rows = [];
  for (const c of [CLEARED_CASE, ...uploadCases(CASES)])
    for (const route of ROUTES) {
      const [vector] = await embed("query", [callFor(c, route)?.words ?? c.question]);
      const got = retrieve(sql, reader, c, route, { ...(vector && { vector }), model, ...offline });
      const found = got?.paths.slice(0, K).some((path) => c.answers.includes(path)) ?? false;
      rows.push({ case: c.id, route, file: c.answers.join(", "), here: c === CLEARED_CASE, found });
    }
  const [here, away] = [rows.filter((row) => row.here), rows.filter((row) => !row.here)];
  return {
    kept: kept.size,
    of: all.length,
    rows,
    gates: [
      atLeast(
        "Uploads offline: only the confirmed letter may be kept",
        1,
        names.join() === CLEARED.name ? 1 : 0,
        1,
      ),
      atLeast("Uploads offline: a file the laptop may keep is found", 1, count(here), here.length),
      atLeast("Uploads offline: a file it may not keep is absent", 1, away.length - count(away), away.length),
    ],
  };
}

const count = (rows: ReadonlyArray<{ readonly found: boolean }>) => rows.filter((row) => row.found).length;
