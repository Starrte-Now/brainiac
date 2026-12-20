import type { PatchOp, YamlValue } from "@kipi/core";

import { DAY_MS } from "./hold.ts";
import { finishJob } from "./jobs.ts";
import { mutate } from "./mutate.ts";
import { getNote } from "./notes.ts";
import { bareOrcid, linkedOrcid, orcidChangedAt } from "./orcid.ts";
import type { Sql } from "./sql.ts";

export const LOOKUP_MS = 7 * DAY_MS;

export const DOI_ACTOR = "connector:doi";

export type Found =
  | {
      readonly title?: string;
      readonly venue?: string;
      readonly published?: string;
      readonly authors?: ReadonlyArray<string>;
      readonly orcids?: ReadonlyArray<string | null>;
      readonly citations?: number;
    }
  | "missing";

interface Lookup {
  readonly id: string;
  readonly rev: number;
  readonly dueAt: number;
}

const lookups = (sql: Sql) =>
  sql.all<Lookup>(
    `SELECT id, rev, max(
       CASE WHEN fm ->> '$.synced.doi' IS fm ->> '$.doi'
           AND coalesce(strftime('%s', fm ->> '$.synced.checked') * 1000, 0) >= ?
         THEN coalesce(strftime('%s', fm ->> '$.synced.checked') * 1000, 0) + ? ELSE 0 END,
       coalesce((SELECT max(dispatchedAt) FROM jobs
         WHERE jobs.kind = 'doi' AND jobs.noteId = notes.id AND jobs.status = 'failed'), -?) + ?
     ) AS dueAt
     FROM notes
     WHERE type = 'Paper' AND deletedAt IS NULL AND json_type(fm, '$.doi') = 'text'
       AND NOT EXISTS (SELECT 1 FROM jobs
         WHERE jobs.kind = 'doi' AND jobs.noteId = notes.id AND jobs.status != 'failed')`,
    orcidChangedAt(sql),
    LOOKUP_MS,
    LOOKUP_MS,
    LOOKUP_MS,
  );

export function papersDue(sql: Sql, now: number): Array<{ readonly id: string; readonly rev: number }> {
  const due = lookups(sql).filter((paper) => paper.dueAt <= now);
  for (const paper of due) sql.all("DELETE FROM jobs WHERE kind = 'doi' AND noteId = ?", paper.id);
  return due;
}

export function nextLookup(sql: Sql, now: number): number | null {
  const times = lookups(sql).map((paper) => paper.dueAt);
  return times.length > 0 ? Math.max(now, Math.min(...times)) : null;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function positionOf(orcids: ReadonlyArray<string | null> | undefined, orcid: string | undefined) {
  const matches = (orcids ?? []).flatMap((id, i) => (orcid && id && bareOrcid(id) === orcid ? [i + 1] : []));
  return matches.length === 1 ? matches[0] : undefined;
}

function syncedOps(
  data: Readonly<Record<string, unknown>>,
  found: Found,
  orcid: string | undefined,
  now: number,
): Array<PatchOp> {
  const { orcids, ...facts } = found === "missing" ? {} : found;
  const block: Record<string, YamlValue | undefined> = {
    doi: String(data["doi"]),
    ...(found === "missing"
      ? { missing: true }
      : { ...facts, authors: facts.authors && [...facts.authors], position: positionOf(orcids, orcid) }),
    checked: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  const old = isRecord(data["synced"]) ? Object.keys(data["synced"]) : [];
  return [
    ...Object.entries(block)
      .filter((entry): entry is [string, YamlValue] => entry[1] !== undefined)
      .map(([key, value]): PatchOp => ({ op: "set", path: ["synced", key], value })),
    ...old
      .filter((key) => block[key] === undefined)
      .map((key): PatchOp => ({ op: "unset", path: ["synced", key] })),
  ];
}

export function installLookup(sql: Sql, jobId: string, found: Found, now: number): "installed" | "dropped" {
  return finishJob(sql, jobId, (job) => {
    const note = getNote(sql, job.noteId);
    if (!note) return "failed";
    const ops = syncedOps(JSON.parse(note.fm), found, linkedOrcid(sql), now);
    const result = mutate(
      sql,
      { op: "patch", noteId: note.id, baseRev: job.rev, ops },
      { actor: DOI_ACTOR, now },
    );
    return result.status === "applied" ? undefined : "failed";
  });
}
