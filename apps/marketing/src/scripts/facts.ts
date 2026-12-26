/** The fictional person's memory, as search shows it on the page. */
export interface Fact {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly value: string;
  /** Other words that should find it. */
  readonly words: string;
  readonly source?: { readonly paper: string; readonly line: string };
}
const fact = (
  id: string,
  name: string,
  detail: string,
  value: string,
  words: string,
  paper?: string,
  line = "",
): Fact => ({
  id,
  name,
  detail,
  value,
  words,
  ...(paper ? { source: { paper, line } } : null),
});
export const FACTS: ReadonlyArray<Fact> = [
  fact(
    "warranty",
    "Laptop warranty",
    "Northvale Tech receipt",
    "14 Mar 2028",
    "covered guarantee repair",
    "receipt",
    "warranty",
  ),
  fact("date", "Launch date", "Launch plan", "12 May", "release project work", "project", "date"),
  fact(
    "next",
    "Launch, what's next",
    "Launch plan",
    "Press invite",
    "release project work todo",
    "project",
    "next",
  ),
  fact(
    "agency",
    "Why not an agency",
    "Decision, 3 March",
    "Over budget",
    "quotes hire build",
    "decision",
    "why",
  ),
  fact(
    "again",
    "Agency, look again",
    "Decision, 3 March",
    "After launch",
    "quotes hire build",
    "decision",
    "until",
  ),
  fact(
    "expires",
    "Passport expires",
    "Hidden until you allow it",
    "14 Aug 2027",
    "travel trip id visa",
    "passport",
    "expires",
  ),
  fact(
    "number",
    "Passport number",
    "Fills with your passkey",
    "ends 526",
    "travel trip id",
    "passport",
    "number",
  ),
  fact("overall", "IELTS overall", "November 2026", "8.0", "english test score study", "ielts", "overall"),
  fact("writing", "IELTS writing", "November 2026", "7.0", "english test score study", "ielts", "writing"),
];

/** Every typed word must appear somewhere in the fact, as it must in the app's own search box. */
export function find(query: string, limit = 3): ReadonlyArray<Fact> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return FACTS.filter((one) => {
    const text = `${one.name} ${one.detail} ${one.value} ${one.words}`.toLowerCase();
    return words.every((word) => text.includes(word));
  }).slice(0, limit);
}
