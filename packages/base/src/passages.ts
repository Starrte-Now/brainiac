import { sectionsOf } from "@kipi/core";

import type { Holds } from "./search.ts";

/** About a paragraph: long enough to answer from, short enough that many notes fit in one reply. */
const PASSAGE = 900;

const PER_NOTE = 4;

/** What each further passage of one note is worth, so a long README leaves room for the short note that answers. */
const AGAIN = 0.6;

export interface Passage {
  readonly at: number;
  readonly section?: string;
  readonly text: string;
}

export interface Word {
  readonly spellings: ReadonlyArray<string>;
  readonly weight: number;
}

function* pieces(line: string): Generator<string> {
  let left = line;
  while (left.length > PASSAGE) {
    const space = left.lastIndexOf(" ", PASSAGE);
    let cut = space > 0 ? space : PASSAGE;
    // Never half of a character outside the Basic Multilingual Plane.
    if (/[\uD800-\uDBFF]/.test(left.charAt(cut - 1))) cut--;
    yield left.slice(0, cut);
    left = left.slice(cut).trimStart();
  }
  yield left;
}

export function passagesOf(body: string): Array<Passage> {
  const { lead, sections } = sectionsOf(body);
  const passages: Array<Passage> = [];
  for (const { heading, text } of [{ heading: undefined, text: lead }, ...sections]) {
    let held = "";
    const flush = () => {
      if (held.trim())
        passages.push({
          at: passages.length,
          ...(heading !== undefined && { section: heading }),
          text: held.trim(),
        });
      held = "";
    };
    for (const line of text.split("\n"))
      for (const piece of pieces(line)) {
        if (held.length + piece.length > PASSAGE) flush();
        held += `${piece}\n`;
      }
    flush();
  }
  return passages;
}

/** The share of the question a text holds, each word weighed by how rare it is in the record. */
export function shareOf(text: string, words: ReadonlyArray<Word>, matcher: Holds): number {
  const whole = words.reduce((sum, word) => sum + word.weight, 0);
  if (whole === 0) return 0;
  const holds = matcher(text);
  return words.reduce((sum, word) => sum + (word.spellings.some(holds) ? word.weight : 0), 0) / whole;
}

export interface Source {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** The section search matched the note by, which may hold none of the question's words. */
  readonly section?: string | undefined;
}

export interface Ranked {
  readonly id: string;
  readonly passage: Passage;
}

/**
 * The passages of `notes` (best first) in the order a reply takes them: a note's place in the ranking, times how much
 * of the question the passage holds, so a long note can't push out the next one and its answer needn't come first.
 */
export function rankPassages(
  notes: ReadonlyArray<Source>,
  words: ReadonlyArray<Word>,
  matcher: Holds,
): Array<Ranked> {
  return notes
    .flatMap(({ id, title, body, section }, rank) =>
      passagesOf(body)
        .map((passage) => ({
          id,
          passage,
          score:
            (0.25 +
              shareOf(`${title} ${passage.section ?? ""} ${passage.text}`, words, matcher) +
              (section !== undefined && passage.section === section ? 0.25 : 0)) /
            (20 + rank),
        }))
        .toSorted((a, b) => b.score - a.score || a.passage.at - b.passage.at)
        .slice(0, PER_NOTE)
        .map((one, nth) => ({ ...one, score: one.score * AGAIN ** nth })),
    )
    .toSorted((a, b) => b.score - a.score);
}

const LINE = 230;

/** The line of a text that holds the most of `words`, cut to fit a list. */
export function lineHolding(text: string, words: ReadonlyArray<Word>, matcher: Holds): string | undefined {
  let best: { readonly line: string; readonly share: number } | undefined;
  for (const line of text.split(/\n|(?<=[.;])\s/)) {
    const share = shareOf(line, words, matcher);
    if (share > (best?.share ?? 0)) best = { line, share };
  }
  if (!best) return undefined;
  const at = text.indexOf(best.line);
  return text
    .slice(at, at + Math.max(LINE, 1))
    .replaceAll(/\s+/g, " ")
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
}
