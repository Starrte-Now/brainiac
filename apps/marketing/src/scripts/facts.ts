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
    "fridge",
    "Fridge warranty",
    "Northvale Home receipt",
    "14 Mar 2028",
    "home kitchen freezer covered guarantee",
    "receipt",
    "warranty",
  ),
  fact("paid", "Fridge, what it cost", "Paid by card", "674.00", "home price receipt", "receipt", "paid"),
  fact(
    "sqlite",
    "Why SQLite",
    "Decision, 3 March",
    "Data stays apart",
    "database postgres choose",
    "decision",
    "why",
  ),
  fact(
    "cost",
    "What SQLite gave up",
    "Decision, 3 March",
    "Shared queries",
    "database postgres trade",
    "decision",
    "cost",
  ),
  fact(
    "next",
    "Harbour, what's next",
    "Project notes, 12 May",
    "Offline search",
    "project work leave off todo",
    "project",
    "next",
  ),
  fact(
    "open",
    "Harbour, still open",
    "Project notes, 12 May",
    "Index size",
    "project work question",
    "project",
    "open",
  ),
  fact(
    "expires",
    "Passport expires",
    "Hidden until you allow it",
    "14 Mar 2031",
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
  fact(
    "emails",
    "How I write emails",
    "Your own words",
    "Keep it short",
    "style preference tone spelling british",
    "card",
    "short",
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
