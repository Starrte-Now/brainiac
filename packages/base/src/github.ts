import { deepEqual, isFields, patch, str, ulid } from "@kipi/core";
import type { YamlValue } from "@kipi/core";

import type { Connection } from "./connections.ts";
import { closeLog, diaryOn } from "./diary.ts";
import { mutate } from "./mutate.ts";
import type { Context } from "./mutate.ts";
import { fieldsOf, freePath, getNote } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export const GITHUB_ACTOR = "connector:github";

const GITHUB: Connection = {
  id: "github",
  kind: "connector",
  oauthClientId: null,
  level: "propose",
  sensitive: true,
  directReads: false,
  holdDays: 0,
  rev: 0,
  createdAt: 0,
};

export interface Repo {
  /** GitHub's node id (`R_kgDO...`): the same across renames and transfers. */
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly private: boolean;
  readonly archived: boolean;
  readonly stars: number;
  readonly language: string | null;
  readonly pushed: string | null;
  readonly created?: string;
  readonly description?: string;
  readonly homepage?: string;
  readonly topics?: ReadonlyArray<string>;
  readonly fork?: boolean;
}

const block = (repo: Repo): Record<string, YamlValue> => ({
  repo_id: repo.id,
  repo: repo.name,
  url: repo.url,
  stars: repo.stars,
  language: repo.language,
  archived: repo.archived,
  private: repo.private,
  pushed: repo.pushed,
  ...(repo.created && { created: repo.created }),
  ...(repo.description && { description: repo.description }),
  ...(repo.homepage && { homepage: repo.homepage }),
  ...(repo.topics?.length && { topics: repo.topics }),
});

export interface Synced {
  readonly proposed: number;
  readonly refreshed: number;
}

const projectOf = (sql: Sql, repoId: string) =>
  sql.all<NoteRow>(
    "SELECT * FROM notes WHERE deletedAt IS NULL AND json_extract(fm, '$.synced.repo_id') = ? ORDER BY path LIMIT 1",
    repoId,
  )[0];

function refresh(sql: Sql, note: NoteRow, values: Readonly<Record<string, YamlValue>>, now: number): boolean {
  const rawSynced = fieldsOf(note)["synced"];
  const synced = isFields(rawSynced) ? rawSynced : {};
  const ops = Object.entries(values)
    .filter(([key, value]) => !Object.hasOwn(synced, key) || !deepEqual(synced[key], value))
    .map(([key, value]) => ({ op: "set" as const, path: ["synced", key], value }));
  if (ops.length === 0) return false;
  const ctx: Context = { actor: GITHUB_ACTOR, now };
  return mutate(sql, { op: "patch", noteId: note.id, baseRev: note.rev, ops }, ctx).status === "applied";
}

function proposeProject(sql: Sql, repo: Repo, now: number): string | undefined {
  const id = ulid(now);
  const shortName = repo.name.split("/").pop() ?? repo.name;
  const path = freePath(sql, "Project", shortName, id);
  const raw = patch("", [
    { op: "set", path: ["id"], value: id },
    { op: "set", path: ["type"], value: "Project" },
    { op: "set", path: ["title"], value: shortName },
    { op: "set", path: ["synced"], value: block(repo) },
  ]);
  const result = mutate(
    sql,
    { op: "create", path, raw, class: repo.private ? "sensitive" : "normal" },
    // With the work diary on the person asked for their projects to keep themselves. A fork is mostly others' work.
    { actor: GITHUB_ACTOR, now, ...(!(diaryOn(sql) && repo.fork !== true) && { connection: GITHUB }) },
  );
  if (result.status === "applied") return id;
  return result.status === "proposed" ? result.proposalId : undefined;
}

function settle(sql: Sql, note: NoteRow, values: Readonly<Record<string, YamlValue>>, now: number): boolean {
  if (values["private"] === true) closeLog(sql, { id: note.id, repo: str(values["url"]) ?? "" }, now);
  if (values["private"] !== true || note.class !== "normal") return refresh(sql, note, values, now);
  const [waiting] = sql.all(
    "SELECT id FROM proposals WHERE status = 'open' AND actor = ? AND noteId = ?",
    GITHUB_ACTOR,
    note.id,
  );
  if (!waiting)
    mutate(
      sql,
      { op: "classify", noteId: note.id, baseRev: note.rev, class: "sensitive" },
      { actor: GITHUB_ACTOR, now, connection: GITHUB },
    );
  return false;
}

const snapshotOf = (sql: Sql, repoId: string): Record<string, YamlValue> | undefined => {
  const [row] = sql.all<{ snapshot: Json<Record<string, YamlValue>> }>(
    "SELECT snapshot FROM github_repos WHERE repoId = ?",
    repoId,
  );
  return row && fromJson(row.snapshot);
};

export function syncRepos(sql: Sql, repos: ReadonlyArray<Repo>, now: number): Synced {
  let proposed = 0;
  let refreshed = 0;
  for (const repo of repos) {
    const values = block(repo);
    const known = snapshotOf(sql, repo.id) !== undefined;
    if (known) sql.all("UPDATE github_repos SET snapshot = ? WHERE repoId = ?", toJson(values), repo.id);
    const note = projectOf(sql, repo.id);
    if (note) {
      if (settle(sql, note, values, now)) refreshed++;
      continue;
    }
    if (known) continue;
    sql.transaction(() => {
      const proposalId = proposeProject(sql, repo, now);
      if (proposalId === undefined) return;
      sql.all(
        "INSERT INTO github_repos (repoId, proposalId, snapshot) VALUES (?, ?, ?)",
        repo.id,
        proposalId,
        toJson(values),
      );
      proposed++;
    });
  }
  return { proposed, refreshed };
}

export function repoDeleted(sql: Sql, repoId: string, now: number): boolean {
  const values = { ...snapshotOf(sql, repoId), archived: true };
  sql.all("UPDATE github_repos SET snapshot = ? WHERE repoId = ?", toJson(values), repoId);
  const note = projectOf(sql, repoId);
  return note !== undefined && settle(sql, note, values, now);
}

export function caughtUp(sql: Sql, noteId: string, now: number): void {
  const note = getNote(sql, noteId);
  const synced = note && note.deletedAt === null ? fieldsOf(note)["synced"] : undefined;
  const repoId = isFields(synced) ? str(synced["repo_id"]) : undefined;
  const snapshot = repoId !== undefined ? snapshotOf(sql, repoId) : undefined;
  if (note && snapshot) settle(sql, note, snapshot, now);
}
