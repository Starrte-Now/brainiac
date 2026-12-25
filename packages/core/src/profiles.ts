import { isFields, isYamlList } from "./note.ts";
import type { Fields } from "./note.ts";
import type { Check, ReviewNote } from "./review.ts";
import { broken, ruleText } from "./rules.ts";
import type { Rule } from "./rules.ts";

export const SITES = {
  linkedin: "LinkedIn",
  x: "X",
  scholar: "Google Scholar",
  github: "GitHub",
  orcid: "ORCID",
  /** Any public web page: their own site, a team page, a CV someone else hosts. */
  page: "The page",
  /** A site that refuses to be read by a program, so the person compares it. */
  other: "The site",
} as const;
export type Site = keyof typeof SITES;

export const PROFILE_FIELDS = ["name", "headline", "about", "location"] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

const SITE_FIELDS: Readonly<Record<"linkedin" | "x" | "github" | "orcid", ReadonlyArray<ProfileField>>> = {
  linkedin: PROFILE_FIELDS,
  x: ["name", "about"],
  github: ["name", "about", "location"],
  orcid: ["name", "about"],
};

export const ownershipCode = (noteId: string) => `kipi-${noteId.slice(-8).toLowerCase()}`;

export type PaperSays = number | "listed" | "missing" | "unchecked";

/** How long the person's own look at a site Kipi can't read stays good. */
const LOOK_AGAIN_MS = 90 * 24 * 60 * 60_000;

const nonEmpty = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : undefined);
export const isSite = (value: unknown): value is Site =>
  typeof value === "string" && Object.hasOwn(SITES, value);

export const labelOfSite = (site: unknown) => (isSite(site) ? SITES[site] : "This profile");

/** Whether a site was seen to say what a rule forbids: in the words it shows, or by name for a page whose text isn't kept. */
export function siteSays(synced: Fields, rule: Rule): boolean {
  const { says, never } = synced;
  const shown = isFields(says) ? Object.values(says).flatMap((text) => nonEmpty(text) ?? []) : [];
  return (
    shown.some((text) => broken([rule], text).length > 0) ||
    (isYamlList(never) && never.includes(titleHash(ruleText(rule))))
  );
}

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

/** A site only the person can read is asked about until they mark the note correct, and again once that is old. */
function byHand(note: ReviewNote, now: number): Array<Check> {
  const { verified } = note.data;
  const at = isFields(verified) ? nonEmpty(verified["at"]) : undefined;
  if (at !== undefined && now - Date.parse(at) < LOOK_AGAIN_MS) return [];
  const site = nonEmpty(note.data["title"]) ?? "This site";
  return [
    {
      noteId: note.id,
      detector: "unchecked",
      evidence: `${site} can't be read by Kipi${at === undefined ? "" : `, and you last compared it on ${at.slice(0, 10)}`}. Open it, compare it with this note, then mark this correct`,
      related: [],
    },
  ];
}

/** What a page has to show for a value to be on it: its letters and digits, however it is spaced or quoted. */
export const showsText = (page: string, value: string) => titleKey(page).includes(titleKey(value));

function page(note: ReviewNote, synced: Fields): Array<Check> {
  const shows = isFields(synced["shows"]) ? synced["shows"] : {};
  return PROFILE_FIELDS.flatMap((field): Array<Check> => {
    const ours = nonEmpty(note.data[field]);
    const seen = shows[field];
    // Read before the person changed it: the next check looks for the new words.
    if (ours === undefined || !isFields(seen) || seen["for"] !== titleHash(ours) || seen["there"] !== false)
      return [];
    return [
      {
        noteId: note.id,
        detector: "drift",
        field,
        evidence: `The page doesn't show this ${field}`,
        related: [],
        paste: ours.trim(),
      },
    ];
  });
}

export function driftChecks(notes: ReadonlyArray<ReviewNote>, now: number): Array<Check> {
  const byId = new Map(notes.map((note) => [note.id, note]));
  const checks: Array<Check> = [];
  for (const note of notes) {
    const { data } = note;
    const site = data["site"];
    const synced = data["synced"];
    if (data["type"] !== "Profile" || !isSite(site)) continue;
    const label = SITES[site];
    if (site === "other") {
      checks.push(...byHand(note, now));
      continue;
    }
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
      checks.push(...papers(note, synced, byId, label));
      continue;
    }
    if (site === "page") {
      checks.push(...page(note, synced));
      continue;
    }
    const code = ownershipCode(note.id);
    if (synced["owned"] !== true) {
      checks.push({
        noteId: note.id,
        detector: "unchecked",
        evidence: `Not shown to be yours yet: ${site === "orcid" ? "link ORCID on your account page, or " : ""}add ${code} to your ${label} ${ABOUT[site] ?? "about"}, then check again`,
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
    if (site === "orcid") checks.push(...papers(note, synced, byId, label));
  }
  return checks;
}

/** What a site calls the words about someone. */
const ABOUT: Partial<Record<Site, string>> = { x: "bio", orcid: "biography" };

function papers(
  profile: ReviewNote,
  synced: Fields,
  byId: ReadonlyMap<string, ReviewNote>,
  label: string,
): Array<Check> {
  const listed = isFields(synced["papers"]) ? synced["papers"] : {};
  return Object.entries(listed).flatMap(([id, found]): Array<Check> => {
    const paper = byId.get(id);
    const title = paper && paperTitle(paper.data);
    if (paper?.data["type"] !== "Paper" || title === undefined || !isFields(found)) return [];
    if (found["for"] !== titleHash(title)) return [];
    const says = found["says"];
    const related = [profile.id];
    if (says === "unchecked")
      return [
        { noteId: id, detector: "unchecked", evidence: `${label} couldn't be checked for it`, related },
      ];
    if (says === "missing")
      return [
        {
          noteId: id,
          detector: "drift",
          evidence: `${label} has no paper with this title`,
          related,
          // ORCID brings a paper in by its DOI.
          paste: (label === SITES.orcid && nonEmpty(paper.data["doi"])) || citation(paper.data, title),
        },
      ];
    const ours = yearOf(paper.data);
    if (typeof says !== "number" || ours === undefined || ours.year === says) return [];
    return [
      {
        noteId: id,
        detector: "drift",
        field: ours.field,
        evidence: `${label} says ${says}; the record says ${ours.year}`,
        related,
        paste: String(ours.year),
      },
    ];
  });
}
