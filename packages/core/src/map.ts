import { isUlid } from "./ids.ts";
import { isYamlList, str } from "./note.ts";
import type { Fields } from "./note.ts";
import type { YamlValue } from "./patch.ts";
import { isRelationPath } from "./paths.ts";
import { headline, headlineFields, resolver } from "./review.ts";
import type { ReviewNote } from "./review.ts";
import { BUILT_IN_TYPES } from "./schema.ts";
import type { Manifest } from "./schema.ts";

const HEADLINE_CHARS = 200;
const TYPE_CHARS = 60;
const TYPES_COUNTED = 40;
const LEGEND = "Each line: what it says | path | id. Unchecked: nobody verified it.";

// Nobody checks these: they are settings, the person's own words, or work still waiting.
const NOT_CLAIMS: ReadonlySet<string> = new Set([
  "Me",
  "Settings",
  "InboxItem",
  "Question",
  "WorkLog",
  "Diary",
]);

/** A note's text on one line of bounded length, so no title can start a line of its own or crowd out the rest. */
function oneLine(text: string, max: number): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const typeOf = (note: ReviewNote) => oneLine(str(note.data["type"]) ?? "", TYPE_CHARS) || "(no type)";

function mapLine(note: ReviewNote, manifest: Manifest | null, superseded = false): string {
  const shown = headline(note, manifest);
  const fields = headlineFields(note, manifest);
  const open = fields.filter((field) => !field.checked).map(({ field }) => field);
  const whole = fields.length > 0 ? open.length === fields.length : note.data["verified"] === undefined;
  const unchecked = NOT_CLAIMS.has(typeOf(note))
    ? []
    : whole
      ? ["unchecked"]
      : open.length > 0
        ? [`unchecked: ${open.join(", ")}`]
        : [];
  const marks = [...(superseded ? ["superseded"] : []), ...unchecked].join("; ");
  return `- ${shown === note.path ? "(untitled)" : oneLine(shown, HEADLINE_CHARS)}${marks && ` (${marks})`} | ${note.path} | ${note.id}`;
}

const whenOf = (data: Fields) => {
  if (data["current"] === true && typeof data["end"] !== "string") return "9999-99-99";
  return (
    ["end", "date", "start", "deadline"].map((key) => data[key]).find((v) => typeof v === "string") ?? ""
  );
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const relationsIn = (value: YamlValue): Array<string> =>
  typeof value === "string"
    ? isUlid(value) || isRelationPath(value)
      ? [value]
      : []
    : isYamlList(value)
      ? value.flatMap(relationsIn)
      : value !== null && typeof value === "object"
        ? Object.values(value).flatMap(relationsIn)
        : [];

/** How many of `notes` name each note in their fields: in sources, supersedes, a referee, an application's packet. */
function linksTo(notes: ReadonlyArray<ReviewNote>): Map<string, number> {
  const resolve = resolver(notes);
  const links = new Map<string, number>();
  for (const note of notes) {
    const { id: _id, title: _title, ...fields } = note.data;
    const targets = new Set(relationsIn(fields).flatMap((value) => resolve(note, value)?.id ?? []));
    for (const id of targets) if (id !== note.id) links.set(id, (links.get(id) ?? 0) + 1);
  }
  return links;
}

export interface RecordMap {
  readonly text: string;
  readonly notes: ReadonlyArray<string>;
}

/**
 * One line per note, grouped by type: what it says, its path and its id. Past `limit` characters it counts every type
 * and lists only the notes the others name most, current facts first. `notes` is everything the reader may see, and
 * nothing else may reach it: even the counts and the ranking come from these alone.
 */
export function recordMap(
  notes: ReadonlyArray<ReviewNote>,
  manifest: Manifest | null,
  limit = Number.POSITIVE_INFINITY,
): RecordMap {
  const types = { ...BUILT_IN_TYPES, ...manifest?.types };
  const order = new Map(Object.keys(types).map((name, i) => [name, i]));
  const resolve = resolver(notes);
  const superseded = new Set(notes.flatMap((note) => resolve(note, note.data["supersedes"])?.id ?? []));
  const lines = notes
    .map((note) => ({
      id: note.id,
      path: note.path,
      type: typeOf(note),
      old: superseded.has(note.id),
      when: whenOf(note.data),
      line: mapLine(note, manifest, superseded.has(note.id)),
    }))
    .toSorted(
      (a, b) =>
        (order.get(a.type) ?? order.size) - (order.get(b.type) ?? order.size) ||
        compare(a.type, b.type) ||
        Number(a.old) - Number(b.old) ||
        compare(b.when, a.when) ||
        compare(a.path, b.path),
    );
  const write = (head: string, listed: typeof lines): RecordMap => ({
    text: [
      head,
      ...[...Map.groupBy(listed, ({ type }) => type)].map(
        ([type, mine]) => `## ${type}\n${mine.map(({ line }) => line).join("\n")}`,
      ),
    ].join("\n\n"),
    notes: listed.map(({ id }) => id),
  });

  const count = `${notes.length} ${notes.length === 1 ? "note" : "notes"}`;
  const whole = write(notes.length === 0 ? "No notes." : `${count}. ${LEGEND}`, lines);
  if (whole.text.length <= limit) return whole;

  const counts = [...Map.groupBy(lines, ({ type }) => type)].map(
    ([type, mine]) => [type, mine.length] as const,
  );
  const more = counts.length - TYPES_COUNTED;
  const head = [
    `${count}, too many to list whole: the most used are below. ${LEGEND}`,
    "For the rest: query {type, fields, limit: 100}.",
    `All: ${counts
      .slice(0, TYPES_COUNTED)
      .map(([type, n]) => `${type} ${n}`)
      .join(", ")}${more > 0 ? ` and ${more} more types` : ""}.`,
  ].join("\n");
  const links = linksTo(notes);
  const claims = (type: string) => (types[type]?.held || type === "Application" ? 0 : 1);
  const ranked = lines
    .map((line, at) => ({ line, at }))
    .toSorted(
      (a, b) =>
        Number(a.line.old) - Number(b.line.old) ||
        (links.get(b.line.id) ?? 0) - (links.get(a.line.id) ?? 0) ||
        claims(a.line.type) - claims(b.line.type) ||
        compare(b.line.when, a.line.when) ||
        a.at - b.at,
    );
  const kept = new Set<number>();
  const headed = new Set<string>();
  let size = head.length;
  for (const { line, at } of ranked) {
    const heading = headed.has(line.type) ? 0 : `\n\n## ${line.type}`.length;
    if (size + heading + line.line.length + 1 > limit) break;
    size += heading + line.line.length + 1;
    headed.add(line.type);
    kept.add(at);
  }
  return write(
    head,
    lines.filter((_, at) => kept.has(at)),
  );
}
