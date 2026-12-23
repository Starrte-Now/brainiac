import { patch, ulid } from "@kipi/core";

import type { Connection } from "./connections.ts";
import { mutate } from "./mutate.ts";
import { freePath } from "./notes.ts";
import type { Sql } from "./sql.ts";

export const ORCID_ACTOR = "connector:orcid";

const ORCID: Connection = {
  id: "orcid",
  kind: "connector",
  oauthClientId: null,
  level: "propose",
  sensitive: false,
  directReads: false,
  companies: false,
  holdDays: 0,
  rev: 0,
  createdAt: 0,
};

export interface Work {
  readonly putCode: string;
  readonly title: string;
  readonly doi?: string;
}

export function bareDoi(text: string): string | undefined {
  const doi = text.trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/i, "");
  return /^10\.\d{4,9}\/\S+$/.test(doi) ? doi : undefined;
}

export function bareOrcid(text: string): string | undefined {
  return /(?:^|\/)(\d{4}-\d{4}-\d{4}-\d{3}[\dX])$/i.exec(text.trim())?.[1]?.toUpperCase();
}

const meta = (sql: Sql, key: string) =>
  sql.all<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value;

const setMeta = (sql: Sql, key: string, value: string) =>
  sql.all(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );

export const linkedOrcid = (sql: Sql): string | undefined => meta(sql, "orcid");

export const orcidChangedAt = (sql: Sql): number => Number(meta(sql, "orcidChangedAt") ?? 0);

function setOrcid(sql: Sql, orcid: string | undefined, now: number): void {
  if (orcid === linkedOrcid(sql)) return;
  if (orcid === undefined) sql.all("DELETE FROM meta WHERE key = 'orcid'");
  else setMeta(sql, "orcid", orcid);
  setMeta(sql, "orcidChangedAt", String(Math.floor(now / 1000) * 1000));
}

const plain = (text: string) => text.toLowerCase().replaceAll(/\s+/g, " ").trim();

const keysOf = (work: Work, doi: string | undefined) => [
  `put:${work.putCode}`,
  ...(doi === undefined ? [] : [`doi:${doi.toLowerCase()}`]),
];

function proposePaper(sql: Sql, work: Work, doi: string | undefined, now: number): string | undefined {
  const id = ulid(now);
  const raw = patch("", [
    { op: "set", path: ["id"], value: id },
    { op: "set", path: ["type"], value: "Paper" },
    { op: "set", path: ["title"], value: work.title },
    ...(doi === undefined ? [] : [{ op: "set" as const, path: ["doi"], value: doi }]),
  ]);
  const result = mutate(
    sql,
    { op: "create", path: freePath(sql, "Paper", work.title, id), raw, class: "normal" },
    { actor: ORCID_ACTOR, now, connection: ORCID },
  );
  return result.status === "proposed" ? result.proposalId : undefined;
}

export function linkOrcid(
  sql: Sql,
  orcid: string,
  works: ReadonlyArray<Work>,
  now: number,
): { readonly proposed: number } {
  setOrcid(sql, orcid, now);
  const papers = sql.all<{ doi: string | null; title: string | null }>(
    "SELECT fm ->> '$.doi' AS doi, title FROM notes WHERE type = 'Paper' AND deletedAt IS NULL",
  );
  const dois = new Set(papers.flatMap((paper) => [bareDoi(paper.doi ?? "")?.toLowerCase() ?? []].flat()));
  const titles = new Set(papers.map((paper) => plain(paper.title ?? "")));
  let proposed = 0;
  for (const work of works) {
    const doi = bareDoi(work.doi ?? "");
    const keys = keysOf(work, doi);
    if (doi === undefined ? titles.has(plain(work.title)) : dois.has(doi.toLowerCase())) continue;
    const remember = (proposalId: string) => {
      for (const key of keys)
        sql.all("INSERT OR IGNORE INTO orcid_works (key, proposalId) VALUES (?, ?)", key, proposalId);
    };
    const [seen] = keys.flatMap((key) =>
      sql.all<{ proposalId: string }>("SELECT proposalId FROM orcid_works WHERE key = ?", key),
    );
    if (seen) {
      remember(seen.proposalId);
      continue;
    }
    sql.transaction(() => {
      const proposalId = proposePaper(sql, work, doi, now);
      if (proposalId === undefined) return;
      remember(proposalId);
      proposed++;
    });
  }
  return { proposed };
}

export function unlinkOrcid(sql: Sql, now: number): void {
  setOrcid(sql, undefined, now);
}
