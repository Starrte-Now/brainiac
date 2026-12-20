import type { Fields } from "./note.ts";
import { headline, resolver } from "./review.ts";
import type { ReviewNote } from "./review.ts";
import { BUILT_IN_TYPES } from "./schema.ts";
import type { Manifest } from "./schema.ts";

const PER_TYPE = 10;

const whenOf = (data: Fields) => {
  if (data["current"] === true && typeof data["end"] !== "string") return "9999-99-99";
  return (
    ["end", "date", "start", "deadline"].map((key) => data[key]).find((v) => typeof v === "string") ?? ""
  );
};

export function aboutYou(
  notes: ReadonlyArray<ReviewNote>,
  manifest: Manifest | null,
): { readonly text: string; readonly notes: ReadonlyArray<string> } {
  const types = { ...BUILT_IN_TYPES, ...manifest?.types };
  const resolve = resolver(notes);
  const superseded = new Set(notes.flatMap((note) => resolve(note, note.data["supersedes"])?.id ?? []));
  const sections: Array<string> = [];
  const shown: Array<string> = [];
  for (const [name, spec] of Object.entries(types)) {
    if (!spec.held && name !== "Application") continue;
    const items = notes
      .filter(
        (note) =>
          note.data["type"] === name &&
          !superseded.has(note.id) &&
          (name !== "Application" || note.data["status"] !== "decision"),
      )
      .toSorted((a, b) => (whenOf(a.data) < whenOf(b.data) ? 1 : whenOf(a.data) > whenOf(b.data) ? -1 : 0));
    if (items.length === 0) continue;
    const listed = items.slice(0, PER_TYPE);
    shown.push(...listed.map((note) => note.id));
    const lines = listed.map(
      (note) => `- [${headline(note, manifest).replaceAll(/[[\]]/g, "")}](<${note.path}>)`,
    );
    if (items.length > PER_TYPE) lines.push(`- and ${items.length - PER_TYPE} more`);
    sections.push(`## ${name === "Application" ? "Open applications" : name}\n\n${lines.join("\n")}`);
  }
  return { text: sections.join("\n\n"), notes: shown };
}
