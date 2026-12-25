import { deepEqual, isFields, patch, str, ulid } from "@kipi/core";
import type { Fields, YamlValue } from "@kipi/core";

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
  companies: false,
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

/** One pull request of the person's, merged. */
export interface Pull {
  readonly title: string;
  readonly url: string;
  readonly merged: string;
}

/** What the person got merged into a public repo of someone else's: how many, and the newest of them. */
export interface MergedInto {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly total: number;
  readonly pulls: ReadonlyArray<Pull>;
}

/** The person's own GitHub account, as anyone sees it. */
export interface GithubAccount {
  /** GitHub's node id (`U_kgDO...`): the same when the login changes. */
  readonly id: string;
  readonly url: string;
  readonly followers: number;
  readonly says: Readonly<Partial<Record<"name" | "about" | "location", string>>>;
  readonly merged: ReadonlyArray<MergedInto>;
}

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

function proposeNote(
  sql: Sql,
  type: "Project" | "Profile",
  name: string,
  fields: Readonly<Record<string, YamlValue>>,
  synced: Readonly<Record<string, YamlValue>>,
  now: number,
  { sensitive = false, asked = false }: { readonly sensitive?: boolean; readonly asked?: boolean } = {},
): string | undefined {
  const id = ulid(now);
  const raw = patch(
    "",
    Object.entries({ id, type, ...fields, synced }).map(([key, value]) => ({
      op: "set",
      path: [key],
      value,
    })),
  );
  const result = mutate(
    sql,
    { op: "create", path: freePath(sql, type, name, id), raw, class: sensitive ? "sensitive" : "normal" },
    { actor: GITHUB_ACTOR, now, ...(!asked && { connection: GITHUB }) },
  );
  if (result.status === "applied") return id;
  return result.status === "proposed" ? result.proposalId : undefined;
}

function proposeProject(sql: Sql, repo: Repo, now: number): string | undefined {
  const shortName = repo.name.split("/").pop() ?? repo.name;
  return proposeNote(sql, "Project", shortName, { title: shortName }, block(repo), now, {
    sensitive: repo.private,
    // With the work diary on the person asked for their projects to keep themselves. A fork is mostly others' work.
    asked: diaryOn(sql) && repo.fork !== true,
  });
}

function settle(sql: Sql, note: NoteRow, values: Readonly<Record<string, YamlValue>>, now: number): boolean {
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

/**
 * Keeps one thing GitHub knows in the note that holds it. With no note yet, it's proposed once: a proposal the person
 * rejects, or a note they delete, never comes back.
 */
function keep(
  sql: Sql,
  key: string,
  values: Readonly<Record<string, YamlValue>>,
  note: NoteRow | undefined,
  propose: () => string | undefined,
  now: number,
): keyof Synced | undefined {
  const known = snapshotOf(sql, key) !== undefined;
  if (known) sql.all("UPDATE github_repos SET snapshot = ? WHERE repoId = ?", toJson(values), key);
  if (note) return settle(sql, note, values, now) ? "refreshed" : undefined;
  if (known) return undefined;
  return sql.transaction(() => {
    const proposalId = propose();
    if (proposalId === undefined) return undefined;
    sql.all(
      "INSERT INTO github_repos (repoId, proposalId, snapshot) VALUES (?, ?, ?)",
      key,
      proposalId,
      toJson(values),
    );
    return "proposed";
  });
}

const tally = (kept: ReadonlyArray<keyof Synced | undefined>): Synced => ({
  proposed: kept.filter((how) => how === "proposed").length,
  refreshed: kept.filter((how) => how === "refreshed").length,
});

export function syncRepos(sql: Sql, repos: ReadonlyArray<Repo>, now: number): Synced {
  return tally(
    repos.map((repo) => {
      const note = projectOf(sql, repo.id);
      if (repo.private) closeLog(sql, { id: note?.id, repo: repo.url }, now);
      return keep(sql, repo.id, block(repo), note, () => proposeProject(sql, repo, now), now);
    }),
  );
}

const accountKey = (id: string) => `account:${id}`;
const mergedKey = (id: string) => `merged:${id}`;

/** Which of the connector's snapshots a note's `synced` block came from. */
function keyOf(synced: Fields): string | undefined {
  const account = str(synced["account_id"]);
  const into = str(synced["merged_into"]);
  if (account !== undefined) return accountKey(account);
  return into === undefined ? str(synced["repo_id"]) : mergedKey(into);
}

const live = (sql: Sql, type: string) =>
  sql.all<NoteRow>("SELECT * FROM notes WHERE deletedAt IS NULL AND type = ? ORDER BY path", type);

const syncedOf = (note: NoteRow): Fields => {
  const synced = fieldsOf(note)["synced"];
  return isFields(synced) ? synced : {};
};

const address = (url: string | undefined) =>
  url
    ?.trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:www\.)?/, "")
    .replace(/\/+$/, "");

function keepAccount(sql: Sql, account: GithubAccount, now: number): keyof Synced | undefined {
  const profiles = live(sql, "Profile").filter((note) => fieldsOf(note)["site"] === "github");
  const note =
    profiles.find((profile) => syncedOf(profile)["account_id"] === account.id) ??
    profiles.find((profile) => address(str(fieldsOf(profile)["url"])) === address(account.url));
  const values = {
    account_id: account.id,
    // A profile's block speaks for the link the note names, written the way the person wrote it.
    url: (note && str(fieldsOf(note)["url"])) ?? account.url,
    owned: true,
    followers: account.followers,
    says: account.says,
  };
  const propose = () =>
    proposeNote(sql, "Profile", "github", { title: "GitHub", site: "github", url: account.url }, values, now);
  return keep(sql, accountKey(account.id), values, note, propose, now);
}

/** The person's own note about their work in this repo, from before GitHub was connected. Two could each be it: neither. */
function writtenAbout(projects: ReadonlyArray<NoteRow>, into: MergedInto): NoteRow | undefined {
  const pull = `github.com/${into.name}/pull/`.toLowerCase();
  const found = projects.filter(
    (note) => fieldsOf(note)["synced"] === undefined && note.raw.toLowerCase().includes(pull),
  );
  return found.length === 1 ? found[0] : undefined;
}

function keepMerged(sql: Sql, into: MergedInto, now: number): keyof Synced | undefined {
  // A repo that is a project of theirs already says what they did there.
  if (snapshotOf(sql, into.id) !== undefined) return undefined;
  const projects = live(sql, "Project");
  const values = {
    merged_into: into.id,
    repo: into.name,
    url: into.url,
    total: into.total,
    merged: into.pulls.map(({ title, url, merged }) => ({ title, url, merged })),
  };
  const propose = () => {
    const theirs = writtenAbout(projects, into);
    if (!theirs) {
      const name = `${into.name.split("/").pop() ?? into.name}-contributions`;
      return proposeNote(sql, "Project", name, { title: `Contributions to ${into.name}` }, values, now);
    }
    const result = mutate(
      sql,
      {
        op: "patch",
        noteId: theirs.id,
        baseRev: theirs.rev,
        ops: [{ op: "set", path: ["synced"], value: values }],
      },
      { actor: GITHUB_ACTOR, now, connection: GITHUB },
    );
    return result.status === "proposed" ? result.proposalId : undefined;
  };
  const note = projects.find((project) => syncedOf(project)["merged_into"] === into.id);
  return keep(sql, mergedKey(into.id), values, note, propose, now);
}

export function syncAccount(sql: Sql, account: GithubAccount, now: number): Synced {
  return tally([keepAccount(sql, account, now), ...account.merged.map((into) => keepMerged(sql, into, now))]);
}

export function repoDeleted(sql: Sql, repoId: string, now: number): boolean {
  const values = { ...snapshotOf(sql, repoId), archived: true };
  sql.all("UPDATE github_repos SET snapshot = ? WHERE repoId = ?", toJson(values), repoId);
  const note = projectOf(sql, repoId);
  return note !== undefined && settle(sql, note, values, now);
}

export function caughtUp(sql: Sql, noteId: string, now: number): void {
  const note = getNote(sql, noteId);
  const key = note && note.deletedAt === null ? keyOf(syncedOf(note)) : undefined;
  const snapshot = key !== undefined ? snapshotOf(sql, key) : undefined;
  if (note && snapshot) settle(sql, note, snapshot, now);
}
