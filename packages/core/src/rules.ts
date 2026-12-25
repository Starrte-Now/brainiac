import { type } from "arktype";

import { isFields, isYamlList, splitNote, str } from "./note.ts";
import type { Fields } from "./note.ts";
import type { YamlValue } from "./patch.ts";
import { BUILT_IN_TYPES } from "./schema.ts";
import type { Manifest } from "./schema.ts";

/** Words the person never wants written about them, as `never` in their agents settings note lists them. */
export interface Rule {
  readonly say: string;
  /** Fine where the same value or paragraph also says this: "Certified Ethical Hacker", unless "Team Matrix". */
  readonly unless?: string;
  readonly because?: string;
}

/** Letters as a reader sees them: full-width and styled ones are the plain ones, and invisible ones aren't there. */
const seen = (text: string) => text.normalize("NFKC").replaceAll(/\p{Default_Ignorable_Code_Point}/gu, "");

const Phrase = type("string").narrow((text) => seen(text).trim() !== "" && text.length <= 200);
const Entry = Phrase.pipe((say): Rule => ({ say })).or({
  "+": "reject",
  say: Phrase,
  "unless?": Phrase,
  "because?": "string <= 500",
});

const isAgentsNote = (data: Partial<Fields>) => data["type"] === "Settings" && data["kind"] === "agents";

const entriesOf = (data: Partial<Fields>): ReadonlyArray<YamlValue> => {
  const never = isAgentsNote(data) ? data["never"] : undefined;
  return isYamlList(never) ? never : [];
};

export function rulesIn(data: Partial<Fields>): Array<Rule> {
  return entriesOf(data).flatMap((entry) => {
    const rule = Entry(entry);
    return rule instanceof type.errors ? [] : [rule];
  });
}

/** Why a `never` list can't be enforced as written. A rule that is quietly skipped would look like one that holds. */
export function ruleIssues(data: Partial<Fields>): Array<string> {
  return entriesOf(data).flatMap((entry, i) =>
    Entry(entry) instanceof type.errors
      ? [
          `never: entry ${i + 1} isn't a rule. Write the words, like "CEH", or {say: Certified Ethical Hacker, unless: Team Matrix, because: it is a course}.`,
        ]
      : [],
  );
}

const WORD = /[\p{L}\p{N}]/u;

/** The words themselves, in any case and however they are spaced, and never part of a longer word. */
function matcher(words: string): RegExp {
  const said = seen(words).trim();
  const escaped = said
    .split(/\s+/)
    .map((word) => word.replaceAll(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`))
    .join(String.raw`\s+`);
  const starts = WORD.test(said.slice(0, 1)) ? String.raw`(?<![\p{L}\p{N}])` : "";
  const ends = WORD.test(said.slice(-1)) ? String.raw`(?![\p{L}\p{N}])` : "";
  return new RegExp(`${starts}${escaped}${ends}`, "iu");
}

/** Comments out, in one pass: a text made of openings with no close must not be scanned once for each. */
function uncommented(text: string): string {
  let shown = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("<!--", at);
    const close = open === -1 ? -1 : text.indexOf("-->", open + 4);
    if (close === -1) return shown + text.slice(at);
    shown += text.slice(at, open);
    at = close + 3;
  }
}

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** `&#67;`, `&#x43;` and `&amp;` as the letters they stand for. */
export const unescaped = (text: string) =>
  text.replaceAll(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal, hex, name) => {
    if (typeof name === "string") return NAMED[name.toLowerCase()] ?? whole;
    const code = typeof decimal === "string" ? Number(decimal) : Number.parseInt(String(hex), 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** Tags out, in one pass. A `<` that opens none, like the one in `a < b`, stays. */
function untagged(text: string): string {
  let shown = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("<", at);
    if (open === -1) return shown + text.slice(at);
    const close = /[<>]/g;
    close.lastIndex = open + 1;
    const next = close.exec(text);
    const tag = next?.[0] === ">" && /^<\/?[a-z]/i.test(text.slice(open, open + 3));
    shown += text.slice(at, tag ? open : open + 1);
    at = tag ? close.lastIndex : open + 1;
  }
}

/**
 * Markdown as it reads once shown: a link's words, and no marks around or inside a word. It is only looked through for
 * the person's words, never shown to anyone.
 */
const shownAs = (text: string) =>
  untagged(text)
    .replaceAll(/!?\[([^[\]]*)\](?:\([^()]*\)|\[[^[\]]*\])/g, "$1")
    .replaceAll(/\\(?=[^\p{L}\p{N}\s])|[*_~`]/gu, "");

/** The rules this text breaks. Each paragraph answers for itself, so an `unless` at the top excuses nothing below. */
export function broken(rules: ReadonlyArray<Rule>, text: string): Array<Rule> {
  if (rules.length === 0) return [];
  // A comment is written too, and not everything that prints a note leaves it out.
  const paragraphs = [text, uncommented(text)].flatMap((form) => seen(unescaped(form)).split(/\n[^\S\n]*\n/));
  return rules.filter(({ say, unless }) => {
    const said = matcher(say);
    const excused = unless === undefined ? undefined : matcher(unless);
    return paragraphs.some(
      (paragraph) =>
        (said.test(paragraph) || said.test(shownAs(paragraph))) &&
        // What excuses the words has to be there for whoever reads it, not in a comment, a link's address or a tag.
        !excused?.test(shownAs(uncommented(paragraph))),
    );
  });
}

/** Whether running text with no paragraphs left, like a web page's, breaks a rule: its `unless` has to stand near. */
export function brokenNear({ say, unless }: Rule, text: string, near = 200): boolean {
  const flat = seen(text).replaceAll(/\s+/g, " ");
  const excused = unless === undefined ? undefined : matcher(unless);
  return [...flat.matchAll(new RegExp(matcher(say), "giu"))].some(
    ({ 0: said, index }) => !excused?.test(flat.slice(Math.max(0, index - near), index + said.length + near)),
  );
}

/** What others say, what points elsewhere and what the record keeps for itself: none of it is a claim of the person's. */
const NOT_CLAIMS: ReadonlySet<string> = new Set([
  "id",
  "type",
  "verified",
  "synced",
  "sources",
  "supersedes",
  "claims",
  "file",
]);

const wordsIn = (value: YamlValue | undefined): Array<string> =>
  typeof value === "string"
    ? [value]
    : isYamlList(value)
      ? value.flatMap(wordsIn)
      : isFields(value)
        ? Object.values(value).flatMap(wordsIn)
        : [];

/** Written to be sent or shown as it stands, so its text is held to the rules too. */
const SHOWN: ReadonlySet<string> = new Set(["Draft", "Profile", "Me"]);

export interface Breach {
  readonly rule: Rule;
  readonly field: string;
}

/**
 * Where a note breaks the person's rules. A fact answers for its fields, which drafts and forms are filled from. Its
 * text may say why a rule is there. A decision, a diary entry, a document or an inbox item only records what was said.
 */
export function breaches(
  rules: ReadonlyArray<Rule>,
  data: Partial<Fields>,
  body: string,
  manifest: Manifest | null | undefined,
): Array<Breach> {
  const noteType = str(data["type"]);
  if (rules.length === 0 || noteType === undefined || noteType === "Decision") return [];
  const shown = SHOWN.has(noteType);
  const spec = manifest?.types[noteType] ?? BUILT_IN_TYPES[noteType];
  if (!shown && spec?.held !== true) return [];
  const fields = Object.entries(data).flatMap(([field, value]) =>
    NOT_CLAIMS.has(field)
      ? []
      : [...new Set(wordsIn(value).flatMap((text) => broken(rules, text)))].map((rule) => ({ rule, field })),
  );
  return shown ? [...fields, ...broken(rules, body).map((rule) => ({ rule, field: "body" }))] : fields;
}

export const breachesOf = (
  rules: ReadonlyArray<Rule>,
  data: Partial<Fields>,
  raw: string,
  manifest?: Manifest,
) => breaches(rules, data, splitNote(raw).body, manifest);

export const ruleText = ({ say, unless }: Rule) =>
  `"${say}"${unless === undefined ? "" : ` without "${unless}" beside it`}`;
