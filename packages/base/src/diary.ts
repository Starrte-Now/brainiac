import {
  isFields,
  isYamlList,
  parseNote,
  patch,
  redact,
  sectionsOf,
  splitNote,
  str,
  ulid,
  trimFolder,
} from "@kipi/core";
import type { Fields, PatchOp, YamlValue } from "@kipi/core";

import { mutate } from "./mutate.ts";
import type { Context } from "./mutate.ts";
import { fieldsOf, freePath, getNote, listNotes } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import type { Sql } from "./sql.ts";

/** The work diary writes only its own WorkLog notes, whoever's agent or laptop sent the work. */
const DIARY_ACTOR = "connector:diary";

const LINES_A_MONTH = 12;
const LINES_BY_AGENTS = 40;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const TOLD = ", told by agents";

export interface WorkMonth {
  readonly month: string;
  readonly commits: number;
  readonly days: number;
  /** What was done, the largest first. */
  readonly did: ReadonlyArray<string>;
}

export interface DiaryWork {
  readonly project: string;
  readonly repo?: string;
  readonly about?: string;
  readonly stack?: ReadonlyArray<string>;
  readonly links?: ReadonlyArray<string>;
  readonly months?: ReadonlyArray<WorkMonth>;
  readonly did?: string;
}

export type Logged =
  | { readonly status: "off" | "skipped"; readonly message: string }
  /** Not where, or how much is there: the agent that adds a line may not be one that can read the log. */
  | { readonly status: "logged" }
  | { readonly status: "waiting" | "invalid"; readonly message: string };

/**
 * One spelling for a repo however it was cloned: `git@github.com:nadia/BusKoi.git` is `github.com/nadia/buskoi`. Only the
 * host and the path: a clone address can hold a token, before the host or after a `?`.
 */
export function repoKey(repo: string): string {
  const [address = ""] = repo
    .trim()
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, "")
    // Up to the last @ before the path, since a password can hold one.
    .replace(/^[^/]*@/, "")
    .split(/[?#]/);
  return trimFolder(address.replace(/:(?!\d+\/)/, "/")).replace(/\.git$/, "");
}

const settingOf = (sql: Sql): Fields | undefined =>
  listNotes(sql, { type: "Settings" })
    .map(fieldsOf)
    .find((data) => data["kind"] === "diary");

export const diaryOn = (sql: Sql): boolean => settingOf(sql)?.["status"] === "on";

const OFF =
  'The work diary is off, so nothing was logged. When the person asks for it: create {type: "Settings", path: "settings/diary.md", fields: {title: "Work diary", kind: "diary", status: "on"}}, or kipi diary on in a terminal.';

const textsOf = (value: YamlValue | undefined): Array<string> =>
  isYamlList(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** A repo the person left out, or whose log they deleted: either way the answer was no. */
function leftOut(sql: Sql, key: string): boolean {
  if (textsOf(settingOf(sql)?.["skip"]).some((repo) => repoKey(repo) === key)) return true;
  return (
    sql.all(
      `SELECT 1 FROM notes WHERE deletedAt IS NOT NULL AND type = 'WorkLog'
         AND lower(coalesce(json_extract(fm, '$.repo'), title)) = ?`,
      key,
    ).length > 0
  );
}

const repoOf = (note: NoteRow): string | undefined => {
  const data = fieldsOf(note);
  const synced = data["synced"];
  const url = str(data["repo"]) ?? (isFields(synced) ? str(synced["url"]) : undefined) ?? str(data["url"]);
  return url === undefined ? undefined : repoKey(url);
};

const tighten = (sql: Sql, log: NoteRow, now: number) =>
  log.class === "normal"
    ? void mutate(
        sql,
        { op: "classify", noteId: log.id, baseRev: log.rev, class: "sensitive" },
        { actor: DIARY_ACTOR, now },
      )
    : undefined;

/** Closes the log of a repo that turned private, without waiting for its project's own change to be accepted. */
export function closeLog(
  sql: Sql,
  { id, repo }: { readonly id: string; readonly repo: string },
  now: number,
): void {
  const key = repoKey(repo);
  for (const log of listNotes(sql, { type: "WorkLog" }))
    // By its project too: a repo renamed as it closes has a new address.
    if (log.deletedAt === null && (fieldsOf(log)["repo"] === key || fieldsOf(log)["project"] === id))
      tighten(sql, log, now);
}

/**
 * Whether GitHub last called this repo private, which its project shows only once the person accepts that. By id, since
 * a name changes, and by address, since a project written by hand has no id and a repo can be made again under one name.
 */
function isPrivate(sql: Sql, project: NoteRow, key: string | undefined): boolean {
  const { synced } = fieldsOf(project);
  const id = isFields(synced) ? str(synced["repo_id"]) : undefined;
  const addresses = new Set([key, repoOf(project)]);
  return sql
    .all<{ repoId: string; url: string }>(
      "SELECT repoId, snapshot ->> '$.url' AS url FROM github_repos WHERE snapshot ->> '$.private' = 1",
    )
    .some(({ repoId, url }) => repoId === id || addresses.has(repoKey(url)));
}

const said = (line: string) => redact(line).slice(0, 200);
const bullets = (lines: ReadonlyArray<string>) => lines.map((line) => `- ${line}`).join("\n");
const linesIn = (text: string) =>
  text.split("\n").flatMap((line) => (line.startsWith("- ") ? [line.slice(2)] : []));

const set = (field: string, value: YamlValue | undefined): Array<PatchOp> =>
  value === undefined || (Array.isArray(value) && value.length === 0)
    ? []
    : [{ op: "set", path: [field], value }];

/**
 * Adds work to its project's log: one note a project, one section a month, newest first. A month git already gave is
 * replaced while it is the latest one logged and left alone after, so an old month stays as the person edited it.
 */
export function logWork(sql: Sql, work: DiaryWork, now: number): Logged {
  if (!diaryOn(sql)) return { status: "off", message: OFF };
  const key = work.repo === undefined ? undefined : repoKey(work.repo);
  const title = said(work.project);
  if (title === "") return { status: "invalid", message: "Name the project." };
  if (leftOut(sql, key ?? repoKey(title)))
    return { status: "skipped", message: `${title} is left out of the diary.` };
  const wrong = work.months?.find(({ month }) => !MONTH.test(month));
  if (wrong) return { status: "invalid", message: `${wrong.month} isn't a month like 2026-12.` };

  const live = listNotes(sql).filter((note) => note.deletedAt === null);
  const log = live.find(
    (note) =>
      note.type === "WorkLog" &&
      (key !== undefined && fieldsOf(note)["repo"] !== undefined
        ? fieldsOf(note)["repo"] === key
        : note.title?.toLowerCase() === title.toLowerCase()),
  );
  const project = live.find(
    (note) =>
      note.type === "Project" &&
      (key === undefined ? note.title?.toLowerCase() === title.toLowerCase() : repoOf(note) === key),
  );
  const open = project?.class === "normal" && !isPrivate(sql, project, key);
  const { lead, sections } = sectionsOf(log ? splitNote(log.raw).body : "");
  const held = new Map(sections.map(({ heading, text }) => [heading, text]));
  const latest =
    [...held.keys()]
      .filter((heading) => MONTH.test(heading))
      .toSorted()
      .at(-1) ?? "";
  for (const { month, commits, days, did } of work.months ?? [])
    if (!held.has(month) || month >= latest)
      held.set(
        month,
        `${commits} ${commits === 1 ? "commit" : "commits"} on ${days} ${days === 1 ? "day" : "days"}.\n\n${bullets(
          did.slice(0, LINES_A_MONTH).map(said),
        )}`,
      );
  if (work.did !== undefined) {
    const heading = `${new Date(now).toISOString().slice(0, 7)}${TOLD}`;
    const told = linesIn(held.get(heading) ?? "");
    const line = said(work.did);
    if (!told.includes(line)) held.set(heading, bullets([...told, line].slice(-LINES_BY_AGENTS)));
  }
  const about = work.about === undefined ? lead : lead || said(work.about);
  const ordered = [...held].toSorted(([a], [b]) => (a < b ? 1 : -1));
  const body = [about, ...ordered.map(([heading, text]) => `## ${heading}\n\n${text}`)]
    .filter(Boolean)
    .join("\n\n");
  const months = ordered.map(([heading]) => heading.slice(0, 7)).filter((month) => MONTH.test(month));
  const ops: ReadonlyArray<PatchOp> = [
    ...(log ? [] : set("type", "WorkLog")),
    ...(log ? [] : set("title", title)),
    ...set("repo", key),
    ...(project && log === undefined ? set("project", project.id) : []),
    ...set("first", months.at(-1)),
    ...set("last", months[0]),
    ...set("stack", work.stack?.slice(0, 16).map(said)),
    ...set("links", work.links?.filter((link) => /^https:\/\/\S{1,300}$/.test(link)).slice(0, 8)),
    { op: "body", content: body },
  ];
  // What a private repo is about is the person's to share: the project's own class decides, or sensitive.
  const ctx: Context = { actor: DIARY_ACTOR, now };
  if (log) {
    if (!open) tighten(sql, log, now);
    const raw = patch(log.raw, ops);
    if (raw === log.raw) return { status: "logged" };
    const put = mutate(
      sql,
      { op: "put", noteId: log.id, baseRev: getNote(sql, log.id)?.rev ?? log.rev, raw },
      ctx,
    );
    return put.status === "applied"
      ? { status: "logged" }
      : {
          status: "waiting",
          message: "The person checked this log, so it changes only with them.",
        };
  }
  const id = ulid(now);
  const path = freePath(sql, "WorkLog", title, id);
  const raw = patch("", [{ op: "set", path: ["id"], value: id }, ...ops]);
  const made = mutate(sql, { op: "create", path, raw, class: open ? "normal" : "sensitive" }, ctx);
  return made.status === "applied"
    ? { status: "logged" }
    : { status: "invalid", message: `The log couldn't be saved: ${JSON.stringify(made)}` };
}

/** What a CV or a form takes from a log: what it is, and each month's largest work, newest first, within `max`. */
export function logText(raw: string, max: number): string {
  const { lead, sections } = sectionsOf(parseNote(raw).body);
  const lines = sections.map(({ heading, text }) => {
    const [first, second] = linesIn(text);
    return `${heading}: ${[first, second].filter(Boolean).join("; ")}`;
  });
  let text = lead;
  for (const line of lines) {
    if (text.length + line.length + 1 > max) return `${text}\n(older months: get this note)`;
    text += `\n${line}`;
  }
  return text.trim();
}
