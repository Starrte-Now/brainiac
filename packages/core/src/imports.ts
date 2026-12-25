import { scan } from "./checks.ts";
import { areaClass, holdsGrades } from "./growth.ts";
import { NoteParseError, parseNote } from "./note.ts";
import type { Fields } from "./note.ts";
import { PathError } from "./paths.ts";
import { patch } from "./patch.ts";
import type { PatchOp, YamlValue } from "./patch.ts";

export interface Draft {
  readonly raw: string;
  readonly path: string;
  readonly sensitive?: boolean;
}

export interface InboxText {
  readonly label: string;
  readonly text: string;
  readonly sensitive?: boolean;
}

export interface Plan {
  readonly notes: ReadonlyArray<Draft>;
  readonly inbox: ReadonlyArray<InboxText>;
  readonly left: ReadonlyArray<{ readonly what: string; readonly why: string }>;
}

const SECRET = "it prints an ID or account number, so it goes through the site, where it's kept in the vault";

export const IMPORT_CHARS = 200_000;
const TOO_LONG = `it's longer than one note can be (${IMPORT_CHARS.toLocaleString("en")} characters): split it, or upload the file on the site`;

const long = (item: { readonly raw: string } | { readonly text: string }) =>
  ("raw" in item ? item.raw : item.text).length > IMPORT_CHARS;

function fitting(plan: Plan): Plan {
  return {
    notes: plan.notes.filter((note) => !long(note)).map(graded),
    inbox: plan.inbox.filter((item) => !long(item)),
    left: [
      ...plan.left,
      ...plan.notes.filter(long).map((note) => ({ what: note.path, why: TOO_LONG })),
      ...plan.inbox.filter(long).map((item) => ({ what: item.label, why: TOO_LONG })),
    ],
  };
}

function graded(note: Draft): Draft {
  if (note.sensitive) return note;
  try {
    return holdsGrades(parseNote(note.raw).data) ? { ...note, sensitive: true } : note;
  } catch (error) {
    if (error instanceof NoteParseError) return note;
    throw error;
  }
}

export function csvRows(text: string): Array<Record<string, string>> {
  const rows: Array<Array<string>> = [[]];
  let cell = "";
  let quoted = false;
  const end = () => {
    rows.at(-1)?.push(cell);
    cell = "";
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ",") end();
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      end();
      rows.push([]);
    } else cell += char;
  }
  end();
  const [header = [], ...body] = rows.filter((row) => row.some((c) => c.trim() !== ""));
  return body.map((row) => Object.fromEntries(header.map((name, i) => [name.trim(), (row[i] ?? "").trim()])));
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The date as LinkedIn gives it, to the day, the month or only the year: never more than it says. */
export function linkedInDate(text: string): string | undefined {
  if (/^\d{4}(?:-\d{2}-\d{2})?$/.test(text)) return text;
  const match = /^([a-z]{3})[a-z]*\.? (\d{4})$/i.exec(text);
  const month = MONTHS.indexOf(match?.[1]?.toLowerCase() ?? "");
  if (!match || month < 0) return undefined;
  return `${match[2]}-${String(month + 1).padStart(2, "0")}`;
}

const slug = (text: string) =>
  text
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .slice(0, 60)
    .replace(/-$/, "");

function draft(type: string, fields: Readonly<Record<string, YamlValue | undefined>>, body: string) {
  const ops: Array<PatchOp> = [{ op: "set", path: ["type"], value: type }];
  for (const [key, value] of Object.entries(fields))
    if (value !== undefined && value !== "") ops.push({ op: "set", path: [key], value });
  return patch("", ops) + body;
}

const FILED_BY_CLAUDE: Readonly<Record<string, { readonly sensitive?: boolean }>> = {
  "skills.csv": {},
  "certifications.csv": {},
  "projects.csv": {},
  "publications.csv": {},
  "honors.csv": {},
  "languages.csv": {},
  "courses.csv": {},
  "volunteering.csv": {},
  "test scores.csv": { sensitive: true },
};

const listed = (rows: ReadonlyArray<Record<string, string>>) =>
  rows
    .map(
      (row) =>
        `- ${Object.entries(row)
          .filter(([, value]) => value !== "")
          .map(([key, value]) => `${key}: ${value}`)
          .join("; ")}`,
    )
    .join("\n");

export const isLinkedIn = (files: ReadonlyMap<string, string>): boolean =>
  [...files.keys()].some((name) => /^(positions|education)\.csv$/i.test(baseName(name)));

const baseName = (path: string) => path.split("/").at(-1) ?? path;

export function fromLinkedIn(files: ReadonlyMap<string, string>): Plan {
  const notes: Array<Draft> = [];
  const inbox: Array<InboxText> = [];
  const left: Array<{ what: string; why: string }> = [];
  const undated: Array<Record<string, string>> = [];
  let other = 0;
  for (const [path, text] of files) {
    const name = baseName(path).toLowerCase();
    const rows = csvRows(text);
    if (name === "positions.csv") {
      for (const row of rows) {
        const org = row["Company Name"] ?? "";
        const role = row["Title"] ?? "";
        const [started, finished] = [row["Started On"] ?? "", row["Finished On"] ?? ""];
        if (!org || !role) {
          left.push({
            what: `Positions.csv: ${org || role || "a row"}`,
            why: "it has no company or no title",
          });
          continue;
        }
        const start = linkedInDate(started);
        const end = linkedInDate(finished);
        if (start === undefined) {
          undated.push(row);
          continue;
        }
        const title = `${role}, ${org}`;
        const body = row["Description"] ?? "";
        notes.push({
          path: `facts/roles/${slug(`${title} ${start.slice(0, 4)}`)}.md`,
          // An empty "Finished On" is how LinkedIn says the person works there now.
          raw: draft("Role", { title, org, start, end, current: finished === "" || undefined }, body),
        });
      }
    } else if (name === "education.csv") {
      for (const row of rows) {
        const institution = row["School Name"] ?? "";
        const degree = row["Degree Name"] ?? "";
        if (!institution) {
          left.push({ what: "Education.csv: a row", why: "it has no school" });
          continue;
        }
        const [started, finished] = [row["Start Date"] ?? "", row["End Date"] ?? ""];
        const start = linkedInDate(started);
        const end = linkedInDate(finished);
        const title = degree ? `${degree}, ${institution}` : institution;
        const notesText = [row["Notes"], row["Activities"]].filter(Boolean).join("\n\n");
        notes.push({
          path: `facts/education/${slug(title)}.md`,
          raw: draft("Education", { title, institution, degree, start, end }, notesText),
        });
      }
    } else if (Object.hasOwn(FILED_BY_CLAUDE, name) && rows.length > 0) {
      const said = `From the person's LinkedIn export (${baseName(path)}), sent by kipi import.\n\n${listed(rows)}\n`;
      const what = `${baseName(path)}, ${rows.length} ${rows.length === 1 ? "row" : "rows"}`;
      if (scan(said).length > 0) left.push({ what, why: SECRET });
      else inbox.push({ label: what, text: said, ...FILED_BY_CLAUDE[name] });
    } else other++;
  }
  if (undated.length > 0) {
    const what = `Positions.csv, ${undated.length} ${undated.length === 1 ? "role" : "roles"} without a start date`;
    const said = `From the person's LinkedIn export (Positions.csv), sent by kipi import. LinkedIn has no start date for ${undated.length === 1 ? "this role" : "these roles"}, so ${undated.length === 1 ? "it isn't a note" : "they aren't notes"} yet: ask the person when each started.\n\n${listed(undated)}\n`;
    if (scan(said).length > 0) left.push({ what, why: SECRET });
    else inbox.push({ label: what, text: said });
  }
  if (other > 0)
    left.push({
      what: `${other} other ${other === 1 ? "file" : "files"}`,
      why: "about other people or LinkedIn itself, not your record",
    });
  const clean: Array<Draft> = [];
  for (const note of notes) {
    if (scan(note.raw).length === 0) clean.push(note);
    else left.push({ what: note.path, why: SECRET });
  }
  return fitting({ notes: clean, inbox, left });
}

const VAULT_AREAS = ["identity/", "finance/"];
const VAULT_AREA =
  "it's in identity/ or finance/, where ID and account numbers live: add it on the site, where those go into the vault";

function sensitiveArea(path: string): boolean {
  try {
    return areaClass(path) === "sensitive";
  } catch (error) {
    if (error instanceof PathError) return false;
    throw error;
  }
}

const inArea = (path: string, areas: ReadonlyArray<string>) =>
  areas.some((area) => path.toLowerCase().startsWith(area));

const PERIOD: ReadonlySet<string> = new Set(["start", "end", "date", "issued"]);

/** What other vaults call a field Kipi's own type needs. */
const ALSO_CALLED: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>> = {
  Role: { org: ["company", "employer", "organization", "organisation"] },
  Education: { institution: ["school", "university"] },
};
const STILL = /^(?:present|current|now|ongoing|today)$/i;
const GRADE = /^(\d{1,3}(?:\.\d+)?)(?:\s*(?:\/|out of)\s*(\d{1,3}(?:\.\d+)?))?$/i;

const set = (field: string, value: YamlValue): PatchOp => ({ op: "set", path: [field], value });

/**
 * The same facts in the form Kipi's types take. A field under another name is copied and kept, so what else reads the
 * vault still finds it. Nothing is worked out: a value with no one reading stays as written, and the record says why it
 * can't take it.
 */
function inKipisTerms(type: string, data: Fields): Array<PatchOp> {
  const filled = (field: string) => data[field] !== undefined && data[field] !== null && data[field] !== "";
  // About the person, where Kipi's Profile is one site's page about them.
  if (type === "Profile" && !filled("site") && !filled("url")) return [set("type", "Me")];
  const ops: Array<PatchOp> = [];
  for (const [field, names] of Object.entries(ALSO_CALLED[type] ?? {})) {
    const name = filled(field)
      ? undefined
      : names.find((other) => typeof data[other] === "string" && filled(other));
    if (name !== undefined) ops.push(set(field, data[name] ?? ""));
  }
  if (type !== "Role" && type !== "Education") return ops;
  if (typeof data["end"] === "string" && STILL.test(data["end"].trim()))
    ops.push({ op: "unset", path: ["end"] }, ...(filled("current") ? [] : [set("current", true)]));
  const [, grade, scale] = typeof data["cgpa"] === "string" ? (GRADE.exec(data["cgpa"].trim()) ?? []) : [];
  if (grade !== undefined) ops.push(set("cgpa", Number(grade)));
  if (scale !== undefined && !filled("scale")) ops.push(set("scale", Number(scale)));
  return ops;
}

export function fromVault(files: ReadonlyMap<string, string | undefined>): Plan {
  const notes: Array<Draft> = [];
  const left: Array<{ what: string; why: string }> = [];
  let attachments = 0;
  for (const [path, raw] of files) {
    if (path === "okf-base.yaml") continue;
    if (raw === undefined || !path.toLowerCase().endsWith(".md")) {
      attachments++;
      continue;
    }
    let data: Fields;
    try {
      data = parseNote(raw).data;
    } catch (error) {
      if (!(error instanceof NoteParseError)) throw error;
      left.push({ what: path, why: "its front-matter isn't valid YAML" });
      continue;
    }
    const type = data["type"];
    if (typeof type !== "string" || type === "") {
      left.push({ what: path, why: "it has no type" });
      continue;
    }
    if (inArea(path, VAULT_AREAS) || scan(raw).length > 0) {
      left.push({ what: path, why: scan(raw).length > 0 ? SECRET : VAULT_AREA });
      continue;
    }
    // YAML reads `start: 2019` as a number, and a year is a date here.
    const years = Object.entries(data).flatMap(([key, value]) =>
      PERIOD.has(key) && typeof value === "number" && /^[12]\d{3}$/.test(String(value))
        ? [{ op: "set" as const, path: [key], value: String(value) }]
        : [],
    );
    const kept = patch(raw, [
      ...("verified" in data ? [{ op: "unset" as const, path: ["verified"] }] : []),
      ...years,
      ...inKipisTerms(type, data),
    ]);
    notes.push({ raw: kept, path, ...(sensitiveArea(path) && { sensitive: true }) });
  }
  if (attachments > 0)
    left.push({
      what: `${attachments} other ${attachments === 1 ? "file" : "files"}`,
      why: "not notes, so left on disk: upload files on the site",
    });
  return fitting({ notes, inbox: [], left });
}

export function fromCv(label: string, text: string): Plan {
  const trimmed = text.trim();
  if (trimmed === "") return { notes: [], inbox: [], left: [{ what: label, why: "it has no text to read" }] };
  if (scan(trimmed).length > 0) return { notes: [], inbox: [], left: [{ what: label, why: SECRET }] };
  return fitting({
    notes: [],
    inbox: [{ label, text: `A CV the person sent with kipi import.\n\n${trimmed}\n` }],
    left: [],
  });
}
