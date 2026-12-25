import {
  isFields,
  isSite,
  ownershipCode,
  paperTitle,
  PROFILE_FIELDS,
  rulesIn,
  ruleText,
  str,
  titleHash,
} from "@kipi/core";
import type { Fields, PatchOp, PaperSays, ProfileField, Rule, YamlValue } from "@kipi/core";

import { DAY_MS } from "./hold.ts";
import { enqueue, finishJob } from "./jobs.ts";
import { mutate } from "./mutate.ts";
import { fieldsOf, getNote, houseRules } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { bareDoi, bareOrcid, linkedOrcid } from "./orcid.ts";
import type { Sql } from "./sql.ts";

export const PROFILES_ACTOR = "connector:profiles";

const orcidOf = (url: string) => bareOrcid(url.trim().replace(/\/+$/, ""));

export const CHECK_CACHE_MS = DAY_MS;

export const SCHOLAR_PAPERS = 20;

interface PaperToFind {
  readonly id: string;
  readonly title: string;
  readonly doi?: string;
}

export type ProfileWork =
  | { readonly site: "linkedin" | "x"; readonly url: string; readonly code: string }
  | { readonly site: "scholar"; readonly url: string; readonly papers: ReadonlyArray<PaperToFind> }
  | { readonly site: "orcid"; readonly url: string; readonly papers: ReadonlyArray<PaperToFind> }
  | {
      readonly site: "page";
      readonly url: string;
      readonly texts: Readonly<Partial<Record<ProfileField, string>>>;
      /** What the person's rules never allow, to look for too. */
      readonly never: ReadonlyArray<Rule>;
    };

type Says = Readonly<Partial<Record<ProfileField, string>>>;
type Papers = Readonly<Record<string, { readonly title: string; readonly says: PaperSays }>>;

export type ProfileSeen =
  | { readonly unchecked: string }
  | { readonly says: Says; readonly papers?: Papers }
  | { readonly papers: Papers }
  /** Which of the values a page was read for are on it. */
  | {
      readonly shows: Readonly<Record<string, { readonly text: string; readonly there: boolean }>>;
      readonly breaks: ReadonlyArray<Rule>;
    };

interface ProfileRow {
  readonly id: string;
  readonly rev: number;
  readonly fm: string;
  readonly busy: number;
}

const PROFILES = `SELECT id, rev, fm, EXISTS (SELECT 1 FROM jobs WHERE jobs.kind = 'drift' AND jobs.noteId = notes.id
    AND jobs.status != 'failed') AS busy
  FROM notes WHERE type = 'Profile' AND deletedAt IS NULL AND fm ->> '$.site' IN ('linkedin', 'x', 'scholar', 'orcid', 'page')
    AND json_type(fm, '$.url') = 'text'`;

export function profilesDue(sql: Sql): Array<{ readonly id: string; readonly rev: number }> {
  return sql.all<{ id: string; rev: number }>(
    `SELECT id, rev FROM (${PROFILES}) AS p WHERE (fm ->> '$.synced.url') IS NOT (fm ->> '$.url')
       AND NOT EXISTS (SELECT 1 FROM jobs WHERE jobs.kind = 'drift' AND jobs.noteId = p.id)`,
  );
}

export const nextProfileCheck = (sql: Sql, now: number): number | null =>
  profilesDue(sql).length > 0 ? now : null;

function papersToFind(sql: Sql): Array<PaperToFind> {
  return sql
    .all<{ id: string; fm: string }>(
      "SELECT id, fm FROM notes WHERE type = 'Paper' AND deletedAt IS NULL AND class = 'normal' ORDER BY path",
    )
    .flatMap((paper) => {
      const data = fieldsOf(paper);
      const title = paperTitle(data);
      const doi = bareDoi(str(data["doi"]) ?? "");
      return title === undefined ? [] : [{ id: paper.id, title, ...(doi && { doi }) }];
    });
}

/** Each paper Google Scholar is asked about is a search that costs money. ORCID lists every work in one free answer. */
const papersOn = (sql: Sql, site: "scholar" | "orcid"): Array<PaperToFind> =>
  site === "orcid"
    ? papersToFind(sql)
    : papersToFind(sql)
        .slice(0, SCHOLAR_PAPERS)
        .map(({ id, title }) => ({ id, title }));

const textsOf = (data: Fields): Partial<Record<ProfileField, string>> =>
  Object.fromEntries(
    PROFILE_FIELDS.flatMap((field) => {
      const text = str(data[field])?.trim();
      return text ? [[field, text]] : [];
    }),
  );

const neverSaid = (sql: Sql): Array<Rule> => houseRules(sql).flatMap((note) => rulesIn(fieldsOf(note)));

/** Which rules a page was read for. A rule added since is looked for at once, not a day later. */
const rulesHash = (sql: Sql) => titleHash(neverSaid(sql).map(ruleText).join(" "));

/** Whether a `synced` map answers for this text, as the note has it now. */
const answers = (block: YamlValue | undefined, key: string, text: string) => {
  const found = isFields(block) ? block[key] : undefined;
  return isFields(found) && found["for"] === titleHash(text);
};

function cached(sql: Sql, data: Fields, now: number): boolean {
  const synced = data["synced"];
  if (!isFields(synced) || synced["url"] !== data["url"] || synced["unchecked"] !== undefined) return false;
  const checked = Date.parse(str(synced["checked"]) ?? "");
  if (!(now - checked < CHECK_CACHE_MS)) return false;
  const { site } = data;
  if (site === "page")
    return (
      synced["rules"] === rulesHash(sql) &&
      Object.entries(textsOf(data)).every(([field, text]) => answers(synced["shows"], field, text))
    );
  if (site !== "scholar" && synced["owned"] !== true) return false;
  return (
    (site !== "scholar" && site !== "orcid") ||
    papersOn(sql, site).every(({ id, title }) => answers(synced["papers"], id, title))
  );
}

export function requestChecks(sql: Sql, now: number): { readonly checking: number; readonly cached: number } {
  return sql.transaction(() => {
    let checking = 0;
    let fresh = 0;
    for (const profile of sql.all<ProfileRow>(PROFILES)) {
      if (profile.busy) checking++;
      else if (cached(sql, fieldsOf(profile), now)) fresh++;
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
  const data = fieldsOf(note);
  const { site, url } = data;
  if (!isSite(site) || typeof url !== "string") return undefined;
  switch (site) {
    case "scholar":
      return { site, url, papers: papersOn(sql, site) };
    case "orcid":
      return { site, url, papers: papersOn(sql, site) };
    case "page":
      return { site, url, texts: textsOf(data), never: neverSaid(sql) };
    case "linkedin":
    case "x":
      return { site, url, code: ownershipCode(note.id) };
    // The GitHub connector reads that one, from the account the person connected, and the person reads the others.
    case "github":
    case "other":
      return undefined;
  }
}

const papersBlock = (sql: Sql, site: "scholar" | "orcid", papers: Papers): Record<string, YamlValue> => {
  const searchable = new Set(papersOn(sql, site).map((paper) => paper.id));
  return Object.fromEntries(
    Object.entries(papers)
      .filter(([id]) => searchable.has(id))
      .map(([id, p]): [string, YamlValue] => [id, { for: titleHash(p.title), says: p.says }]),
  );
};

function blockOf(
  sql: Sql,
  data: Fields,
  noteId: string,
  seen: ProfileSeen,
  now: number,
): Record<string, YamlValue> {
  const url = str(data["url"]) ?? "";
  const checked = new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z");
  const unchecked = "unchecked" in seen ? seen.unchecked : "no answer";
  const { site } = data;
  if (site === "scholar")
    return "papers" in seen
      ? { url, papers: papersBlock(sql, site, seen.papers), checked }
      : { url, unchecked, checked };
  if (site === "page")
    return "shows" in seen
      ? {
          url,
          shows: Object.fromEntries(
            Object.entries(seen.shows).map(([field, { text, there }]) => [
              field,
              { for: titleHash(text), there },
            ]),
          ),
          rules: rulesHash(sql),
          ...(seen.breaks.length > 0 && { never: seen.breaks.map((rule) => titleHash(ruleText(rule))) }),
          checked,
        }
      : { url, unchecked, checked };
  const code = ownershipCode(noteId);
  const old = data["synced"];
  const wasOwned =
    (isFields(old) && old["url"] === url && old["owned"] === true) ||
    (site === "orcid" && linkedOrcid(sql) !== undefined && linkedOrcid(sql) === orcidOf(url));
  if (!("says" in seen)) return { url, code, owned: wasOwned, unchecked, checked };
  const says: Record<string, YamlValue> = Object.fromEntries(Object.entries(seen.says));
  const owned = wasOwned || Object.values(seen.says).some((text) => text.includes(code));
  if (!owned) return { url, code, owned, checked };
  const papers = site === "orcid" && seen.papers && papersBlock(sql, site, seen.papers);
  return { url, code, owned, says, ...(papers && { papers }), checked };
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
    const data = fieldsOf(note);
    const block = blockOf(sql, data, note.id, seen, now);
    const old = isFields(data["synced"]) ? Object.keys(data["synced"]) : [];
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
