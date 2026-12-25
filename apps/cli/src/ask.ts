import { type } from "arktype";

const Summary = type({ id: "string", path: "string", type: "string | null", title: "string | null" });
const Note = Summary.and({
  "values?": { "[string]": "unknown" },
  "unverified?": "string[]",
  "passages?": type({ text: "string", "section?": "string" }).array(),
});
const Answered = type({
  notes: Note.array(),
  "pages?": type({ cite: "string", "text?": "string" }).array(),
  "every?": type({ "rest?": Note.array(), "notListed?": "number", kind: "string" }).array(),
  "alsoMentionedIn?": Summary.and({ "line?": "string" }).array(),
  "unindexed?": { "pending?": "number" },
  "scope?": { "sensitive?": "boolean" },
});

/** A note's words could rewrite what the terminal shows. Joiners stay: Bangla and Persian are spelled with them. */
const printable = (text: string) => text.replaceAll(/[^\P{Cc}\t]|[\u202A-\u202E\u2066-\u2069]/gu, "?");
const lines = (text: string) => text.trim().split(/\r?\n/).map(printable);

const shown = (value: unknown): string =>
  Array.isArray(value)
    ? value.map(shown).join(", ")
    : typeof value === "string"
      ? value
      : JSON.stringify(value);

const named = ({ title, path }: typeof Summary.infer) =>
  title === null ? printable(path) : `${printable(title)}  (${printable(path)})`;

function noteLines(note: typeof Note.infer): Array<string> {
  const unchecked = new Set(note.unverified);
  return [
    named(note),
    // The title is the line above, checked or not.
    ...Object.entries(note.values ?? {})
      .filter(([field]) => field !== "title")
      .map(
        ([field, value]) =>
          `  ${printable(field)}: ${lines(shown(value)).join(" ")}${unchecked.has(field) ? " *" : ""}`,
      ),
    ...(note.passages ?? []).flatMap(({ section, text }) => [
      ...(section === undefined ? [] : [`  ${printable(section)}`]),
      ...lines(text).map((line) => `  ${line}`.trimEnd()),
    ]),
    "",
  ];
}

/** What `kipi ask` prints of the `ask` tool's answer: the record's own words, best first, and never a guess. */
export function askReport(answer: unknown, from: "record" | "copy"): Array<string> {
  const { notes, pages = [], every = [], alsoMentionedIn = [], unindexed, scope } = Answered.assert(answer);
  const found = [...notes, ...every.flatMap(({ rest }) => rest ?? [])];
  const told = [
    ...found.flatMap(noteLines),
    ...pages.flatMap(({ cite, text }) => [
      printable(cite),
      ...lines(text ?? "").map((line) => `  ${line}`),
      "",
    ]),
    ...(alsoMentionedIn.length > 0
      ? [
          "Also in:",
          ...alsoMentionedIn.map(
            (note) => `  ${named(note)}${note.line === undefined ? "" : `: ${lines(note.line).join(" ")}`}`,
          ),
          "",
        ]
      : []),
  ];
  const more = every.flatMap(({ kind, notListed = 0 }) =>
    notListed > 0 ? [`${notListed} more of kind ${printable(kind)} aren't listed here.`] : [],
  );
  const pending = unindexed?.pending ?? 0;
  return [
    ...(told.length > 0 ? told : ["Nothing in your record that this computer may see answers that.", ""]),
    ...more,
    ...(found.some((note) => (note.unverified ?? []).some((field) => field !== "title"))
      ? ["* You haven't checked this value."]
      : []),
    ...(pending > 0 ? [`${pending} ${pending === 1 ? "note is" : "notes are"} still being indexed.`] : []),
    ...(scope?.sensitive === false
      ? [
          "Sensitive notes (grades, scores, IDs, health, money) weren't searched: this computer can't see them.",
        ]
      : []),
    ...(from === "copy"
      ? ["Your record can't be reached, so this is from this computer's copy, by keyword only."]
      : []),
  ];
}
