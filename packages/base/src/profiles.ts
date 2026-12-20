import { isSite, ownershipCode, paperTitle, titleHash } from "@kipi/core";
import type { PatchOp, ProfileField, ScholarSays, Site, YamlValue } from "@kipi/core";

import { DAY_MS } from "./hold.ts";
import { enqueue, finishJob } from "./jobs.ts";
import { mutate } from "./mutate.ts";
import { getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import type { Sql } from "./sql.ts";

export const PROFILES_ACTOR = "connector:profiles";

export const CHECK_CACHE_MS = DAY_MS;

export const SCHOLAR_PAPERS = 20;

export type ProfileWork =
  | { readonly site: Exclude<Site, "scholar">; readonly url: string; readonly code: string }
  | {
      readonly site: "scholar";
      readonly url: string;
      readonly papers: ReadonlyArray<{ readonly id: string; readonly title: string }>;
    };

export type ProfileSeen =
  | { readonly unchecked: string }
  | { readonly says: Readonly<Partial<Record<ProfileField, string>>> }
  | {
      readonly papers: Readonly<Record<string, { readonly title: string; readonly says: ScholarSays }>>;
    };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface ProfileRow {
  readonly id: string;
  readonly rev: number;
  readonly fm: string;
  readonly busy: number;
}

const PROFILES = `SELECT id, rev, fm, EXISTS (SELECT 1 FROM jobs WHERE jobs.kind = 'drift' AND jobs.noteId = notes.id
    AND jobs.status != 'failed') AS busy
  FROM notes WHERE type = 'Profile' AND deletedAt IS NULL AND fm ->> '$.site' IN ('linkedin', 'x', 'scholar')
    AND json_type(fm, '$.url') = 'text'`;

export function profilesDue(sql: Sql): Array<{ readonly id: string; readonly rev: number }> {
  return sql.all<{ id: string; rev: number }>(
    `SELECT id, rev FROM (${PROFILES}) AS p WHERE (fm ->> '$.synced.url') IS NOT (fm ->> '$.url')
       AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.kind = 'drift' AND jobs.noteId = p.id)`,
  );
}

export const nextProfileCheck = (sql: Sql, now: number): number | null =>
  profilesDue(sql).length > 0 ? now : null;

function scholarPapers(sql: Sql): Array<{ id: string; title: string }> {
  return sql
    .all<{ id: string; fm: string }>(
      "SELECT id, fm FROM notes WHERE type = 'Paper' AND deletedAt IS NULL AND class = 'normal' ORDER BY path",
    )
    .flatMap((paper) => {
      const title = paperTitle(JSON.parse(paper.fm));
      return title === undefined ? [] : [{ id: paper.id, title }];
    })
    .slice(0, SCHOLAR_PAPERS);
}

function cached(sql: Sql, data: Readonly<Record<string, unknown>>, now: number): boolean {
  const synced = data["synced"];
  if (!isRecord(synced) || synced["url"] !== data["url"] || synced["unchecked"] !== undefined) return false;
  const checked = Date.parse(String(synced["checked"]));
  if (!(now - checked < CHECK_CACHE_MS)) return false;
  if (data["site"] !== "scholar") return synced["owned"] === true;
  const searched = isRecord(synced["papers"]) ? synced["papers"] : {};
  return scholarPapers(sql).every(({ id, title }) => {
    const found = searched[id];
    return isRecord(found) && found["for"] === titleHash(title);
  });
}

export function requestChecks(sql: Sql, now: number): { readonly checking: number; readonly cached: number } {
  return sql.transaction(() => {
    let checking = 0;
    let fresh = 0;
    for (const profile of sql.all<ProfileRow>(PROFILES)) {
      if (profile.busy) checking++;
      else if (cached(sql, JSON.parse(profile.fm), now)) fresh++;
      else {
        sql.all("DELETE FROM jobs WHERE kind = 'drift' AND noteId = ?", profile.id);
        enqueue(sql, "drift", profile.id, profile.rev);
        checking++;
      }
    }
    return { checking, cached: fresh };
  });
}

export function profileWork(sql: Sql, note: NoteRow): ProfileWork | undefined {
  const data: Readonly<Record<string, unknown>> = JSON.parse(note.fm);
  const { site, url } = data;
  if (!isSite(site) || typeof url !== "string") return undefined;
  return site === "scholar"
    ? { site, url, papers: scholarPapers(sql) }
    : { site, url, code: ownershipCode(note.id) };
}

function blockOf(
  sql: Sql,
  data: Readonly<Record<string, unknown>>,
  noteId: string,
  seen: ProfileSeen,
  now: number,
): Record<string, YamlValue> {
  const url = String(data["url"]);
  const checked = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
  if (data["site"] === "scholar") {
    if (!("papers" in seen))
      return { url, unchecked: "unchecked" in seen ? seen.unchecked : "no answer", checked };
    const searchable = new Set(scholarPapers(sql).map((paper) => paper.id));
    const papers = Object.entries(seen.papers)
      .filter(([id]) => searchable.has(id))
      .map(([id, p]) => [id, { for: titleHash(p.title), says: p.says }]);
    return { url, papers: Object.fromEntries(papers), checked };
  }
  const code = ownershipCode(noteId);
  const old = data["synced"];
  const wasOwned = isRecord(old) && old["url"] === url && old["owned"] === true;
  if (!("says" in seen))
    return {
      url,
      code,
      owned: wasOwned,
      unchecked: "unchecked" in seen ? seen.unchecked : "no answer",
      checked,
    };
  const says = Object.fromEntries(
    Object.entries(seen.says).filter((e): e is [string, string] => e[1] !== undefined),
  );
  const owned = wasOwned || Object.values(says).some((text) => text.includes(code));
  return owned ? { url, code, owned, says, checked } : { url, code, owned, checked };
}

export function installProfile(
  sql: Sql,
  jobId: string,
  seen: ProfileSeen,
  now: number,
): "installed" | "dropped" {
  return finishJob(sql, jobId, (job) => {
    const note = getNote(sql, job.noteId);
    if (!note) return "failed";
    const data: Readonly<Record<string, unknown>> = JSON.parse(note.fm);
    const block = blockOf(sql, data, note.id, seen, now);
    const old = isRecord(data["synced"]) ? Object.keys(data["synced"]) : [];
    const ops: Array<PatchOp> = [
      ...Object.entries(block).map(([key, value]): PatchOp => ({ op: "set", path: ["synced", key], value })),
      ...old.filter((key) => !(key in block)).map((key): PatchOp => ({ op: "unset", path: ["synced", key] })),
    ];
    const result = mutate(
      sql,
      { op: "patch", noteId: note.id, baseRev: job.rev, ops },
      { actor: PROFILES_ACTOR, now },
    );
    return result.status === "applied" ? undefined : "failed";
  });
}
