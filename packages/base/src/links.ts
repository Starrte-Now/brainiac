import { isFields, relationTo, str } from "@kipi/core";
import type { Fields, PatchOp, YamlValue } from "@kipi/core";

import { DAY_MS } from "./hold.ts";
import { finishJob } from "./jobs.ts";
import { mutate } from "./mutate.ts";
import { fieldsOf, getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import type { Sql } from "./sql.ts";
import { recordUpload } from "./vault.ts";

export const HEALTH_MS = 7 * DAY_MS;

export const LINKS_ACTOR = "connector:links";

export const EXCERPT = 500;

export interface LinkWork {
  readonly url: string;
  readonly capture: boolean;
  readonly extract: boolean;
}

export type LinkSeen =
  | { readonly status: "live"; readonly title?: string; readonly text?: string }
  | { readonly status: "dead"; readonly code: number }
  | { readonly status: "unchecked"; readonly why: string };

interface Due {
  readonly id: string;
  readonly rev: number;
  readonly dueAt: number;
}

const checks = (sql: Sql) =>
  sql.all<Due>(
    `SELECT id, rev, max(
       CASE WHEN fm ->> '$.synced.url' IS fm ->> '$.url'
         THEN coalesce(strftime('%s', fm ->> '$.synced.checked') * 1000, 0) + ? ELSE 0 END,
       coalesce((SELECT max(dispatchedAt) FROM jobs
         WHERE jobs.kind = 'link' AND jobs.noteId = notes.id AND jobs.rev = notes.rev AND jobs.status = 'failed'), -?) + ?
     ) AS dueAt
     FROM notes
     WHERE type = 'Link' AND deletedAt IS NULL AND json_type(fm, '$.url') = 'text'
       AND NOT EXISTS (SELECT 1 FROM jobs
         WHERE jobs.kind = 'link' AND jobs.noteId = notes.id AND jobs.status != 'failed')`,
    HEALTH_MS,
    HEALTH_MS,
    HEALTH_MS,
  );

export function linksDue(sql: Sql, now: number): Array<{ readonly id: string; readonly rev: number }> {
  const due = checks(sql).filter((link) => link.dueAt <= now);
  for (const link of due) sql.all("DELETE FROM jobs WHERE kind = 'link' AND noteId = ?", link.id);
  return due;
}

export function nextLinkCheck(sql: Sql, now: number): number | null {
  const times = checks(sql).map((link) => link.dueAt);
  return times.length > 0 ? Math.max(now, Math.min(...times)) : null;
}

export function linkWork(note: NoteRow): LinkWork | undefined {
  const data = fieldsOf(note);
  const url = data["url"];
  if (typeof url !== "string" || !/^https?:\/\//i.test(url.trim())) return undefined;
  const synced = isFields(data["synced"]) && data["synced"]["url"] === url ? data["synced"] : {};
  return {
    url: url.trim(),
    capture: synced["snapshot"] === undefined,
    extract: synced["excerpt"] === undefined && note.class === "normal",
  };
}

const clip = (text: string) => (text.length > EXCERPT ? `${text.slice(0, EXCERPT - 1).trimEnd()}…` : text);

function syncedOps(data: Fields, seen: LinkSeen, snapshot: string | undefined, now: number): Array<PatchOp> {
  const url = str(data["url"]) ?? "";
  const old = isFields(data["synced"]) && data["synced"]["url"] === url ? data["synced"] : {};
  const text = seen.status === "live" ? seen.text?.replaceAll(/\s+/g, " ").trim() : undefined;
  const kept = (key: string) => (typeof old[key] === "string" ? old[key] : undefined);
  const block: Record<string, YamlValue | undefined> = {
    url,
    status: seen.status,
    ...(seen.status === "dead" && { code: seen.code }),
    ...(seen.status === "unchecked" && { why: seen.why }),
    title: (seen.status === "live" && seen.title?.trim()) || kept("title"),
    excerpt: text ? clip(text) : kept("excerpt"),
    snapshot: snapshot ?? kept("snapshot"),
    checked: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  const before = isFields(data["synced"]) ? Object.keys(data["synced"]) : [];
  return [
    ...Object.entries(block)
      .filter((entry): entry is [string, YamlValue] => entry[1] !== undefined && entry[1] !== "")
      .map(([key, value]): PatchOp => ({ op: "set", path: ["synced", key], value })),
    ...before
      .filter((key) => block[key] === undefined || block[key] === "")
      .map((key): PatchOp => ({ op: "unset", path: ["synced", key] })),
  ];
}

export interface Snapshot {
  readonly sha256: string;
  readonly r2Key: string;
  readonly bytes: number;
  readonly key: Uint8Array;
}

class LinkUpdateRefused extends Error {}

function commitLinkUpdate(
  sql: Sql,
  note: NoteRow,
  baseRev: number,
  seen: LinkSeen,
  snapshot: Snapshot | undefined,
  ctx: { readonly actor: string; readonly now: number },
): boolean {
  try {
    sql.transaction(() => {
      const uploaded =
        snapshot &&
        recordUpload(
          sql,
          snapshot.key,
          {
            sha256: snapshot.sha256,
            r2Key: snapshot.r2Key,
            bytes: snapshot.bytes,
            mime: "application/pdf",
            text: undefined,
          },
          ctx,
        );
      const sidecar = uploaded && "sidecar" in uploaded ? getNote(sql, uploaded.sidecar) : undefined;
      const ops = syncedOps(fieldsOf(note), seen, sidecar && relationTo(note.path, sidecar.path), ctx.now);
      const result = mutate(sql, { op: "patch", noteId: note.id, baseRev, ops }, ctx);
      if (result.status !== "applied") throw new LinkUpdateRefused();
    });
    return true;
  } catch (error) {
    if (error instanceof LinkUpdateRefused) return false;
    throw error;
  }
}

export function installLink(
  sql: Sql,
  jobId: string,
  seen: LinkSeen,
  snapshot: Snapshot | undefined,
  now: number,
): "installed" | "dropped" {
  const ctx = { actor: LINKS_ACTOR, now };
  return finishJob(sql, jobId, (job) => {
    const note = getNote(sql, job.noteId);
    if (!note) return "failed";
    return commitLinkUpdate(sql, note, job.rev, seen, snapshot, ctx) ? undefined : "failed";
  });
}
