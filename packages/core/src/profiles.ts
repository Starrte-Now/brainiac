import { isFields } from "./note.ts";
import type { Fields } from "./note.ts";
import type { Check, ReviewNote } from "./review.ts";

export const SITES = { linkedin: "LinkedIn", x: "X", scholar: "Google Scholar", github: "GitHub" } as const;
export type Site = keyof typeof SITES;

export const PROFILE_FIELDS = ["name", "headline", "about", "location"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

const SITE_FIELDS: Readonly<Record<Exclude<Site, "scholar">, ReadonlyArray<ProfileField>>> = {
  linkedin: PROFILE_FIELDS,
  x: ["name", "about"],
  github: ["name", "about", "location"],
};

export const ownershipCode = (noteId: string) => `kipi-${noteId.slice(-8).toLowerCase()}`;

export type ScholarSays = number | "listed" | "missing" | "unchecked";

const nonEmpty = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : undefined);
export const isSite = (value: unknown): value is Site =>
  typeof value === "string" && Object.hasOwn(SITES, value);

const plain = (text: string, code: string) => text.replaceAll(code, "").replaceAll(/\s+/g, " ").trim();
const clip = (text: string) => (text.length > 80 ? `${text.slice(0, 79)}…` : text);
export const titleKey = (title: string) => title.toLowerCase().replaceAll(/[^\p{L}\p{N}]+/gu, "");

export function titleHash(title: string): string {
  let hash = 0x811c9dc5;
  for (const char of titleKey(title)) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function paperTitle(data: Partial<Fields>): string | undefined {
  const synced = data["synced"];
  return nonEmpty(data["title"]) ?? (isFields(synced) ? nonEmpty(synced["title"]) : undefined);
}

function yearOf(data: Partial<Fields>): { field: string; year: number } | undefined {
  const synced = data["synced"];
  const candidates: Array<[string, unknown]> = [
    ["synced.published", isFields(synced) ? synced["published"] : undefined],
    ["published", data["published"]],
    ["year", data["year"]],
    ["date", data["date"]],
  ];
  for (const [field, value] of candidates) {
    const year = /^(\d{4})(?:-|$)/.exec(
      typeof value === "number" ? String(value) : (nonEmpty(value) ?? ""),
    )?.[1];
    if (year) return { field, year: Number(year) };
  }
  return undefined;
}

function citation(data: Partial<Fields>, title: string): string {
  const synced = isFields(data["synced"]) ? data["synced"] : {};
  const authors = Array.isArray(synced["authors"])
    ? synced["authors"].filter((a) => typeof a === "string")
    : [];
  const venue = nonEmpty(synced["venue"]);
  const year = yearOf(data)?.year;
  return [authors.join(", "), title, [venue, year].filter((part) => part !== undefined).join(", ")]
    .filter((part) => part !== "")
    .map((part) => (/[.?!]$/.test(part) ? part : `${part}.`))
    .join(" ");
}

export function driftChecks(notes: ReadonlyArray<ReviewNote>): Array<Check> {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const checks: Array<Check> = [];
  for (const note of notes) {
    const { data } = note;
    const site = data["site"];
    const synced = data["synced"];
    if (data["type"] !== "Profile" || !isSite(site)) continue;
    const label = SITES[site];
    if (!isFields(synced) || synced["url"] !== data["url"]) {
      // The connected account reads this one, never a check the person asks for.
      if (site === "github")
        checks.push({
          noteId: note.id,
          detector: "unchecked",
          evidence: "Not read yet: connect this GitHub account on your account page",
          related: [],
        });
      continue;
    }
    const unchecked = nonEmpty(synced["unchecked"]);
    if (unchecked !== undefined) {
      checks.push({
        noteId: note.id,
        detector: "unchecked",
        evidence: `${label} couldn't be checked: ${unchecked}`,
        related: [],
      });
      continue;
    }
    if (site === "scholar") {
      checks.push(...scholar(note, synced, byId));
      continue;
    }
    const code = ownershipCode(note.id);
    if (synced["owned"] !== true) {
      checks.push({
        noteId: note.id,
        detector: "unchecked",
        evidence: `Not shown to be yours yet: add ${code} to your ${label} ${site === "x" ? "bio" : "about"}, then check again`,
        related: [],
        paste: code,
      });
      continue;
    }
    const says = isFields(synced["says"]) ? synced["says"] : {};
    for (const field of SITE_FIELDS[site]) {
      const ours = nonEmpty(data[field]);
      if (ours === undefined) continue;
      const theirs = nonEmpty(says[field]);
      const shown = theirs === undefined ? "" : plain(theirs, code);
      if (shown === plain(ours, code)) continue;
      checks.push({
        noteId: note.id,
        detector: "drift",
        field,
        evidence: shown === "" ? `${label} shows no ${field}` : `${label} says "${clip(shown)}"`,
        related: [],
        paste: ours.trim(),
      });
    }
  }
  return checks;
}

function scholar(profile: ReviewNote, synced: Fields, byId: ReadonlyMap<string, ReviewNote>): Array<Check> {
  const papers = isFields(synced["papers"]) ? synced["papers"] : {};
  return Object.entries(papers).flatMap(([id, found]): Array<Check> => {
    const paper = byId.get(id);
    const title = paper && paperTitle(paper.data);
    if (paper?.data["type"] !== "Paper" || title === undefined || !isFields(found)) return [];
    if (found["for"] !== titleHash(title)) return [];
    const says = found["says"];
    const related = [profile.id];
    if (says === "unchecked")
      return [
        { noteId: id, detector: "unchecked", evidence: "Google Scholar couldn't be checked for it", related },
      ];
    if (says === "missing")
      return [
        {
          noteId: id,
          detector: "drift",
          evidence: "Google Scholar has no paper with this title",
          related,
          paste: citation(paper.data, title),
        },
      ];
    const ours = yearOf(paper.data);
    if (typeof says !== "number" || ours === undefined || ours.year === says) return [];
    return [
      {
        noteId: id,
        detector: "drift",
        field: ours.field,
        evidence: `Google Scholar says ${says}; the record says ${ours.year}`,
        related,
        paste: String(ours.year),
      },
    ];
  });
}
