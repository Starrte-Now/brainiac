const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b\.?`;
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?`;
const OF = String.raw`(?: of)?`;

const mm = (month: string) => String(MONTHS.indexOf(month.toLowerCase().slice(0, 3)) + 1).padStart(2, "0");
const dd = (day: string) => day.padStart(2, "0");

const DATES: ReadonlyArray<[RegExp, (m: RegExpMatchArray) => string]> = [
  [/\b(\d{4})-(\d{2})-(\d{2})\b/g, ([, y, m, d]) => `${y}-${m}-${d}`],
  [/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/g, ([, d = "", m = "", y]) => `${y}-${dd(m)}-${dd(d)}`],
  [
    new RegExp(String.raw`\b${DAY}${OF} ${MONTH},? (\d{4})\b`, "gi"),
    ([, d = "", m = "", y]) => `${y}-${mm(m)}-${dd(d)}`,
  ],
  [
    new RegExp(String.raw`\b${MONTH} ${DAY},? (\d{4})\b`, "gi"),
    ([, m = "", d = "", y]) => `${y}-${mm(m)}-${dd(d)}`,
  ],
  [new RegExp(String.raw`\b${MONTH},? (\d{4})\b`, "gi"), ([, m = "", y]) => `${y}-${mm(m)}`],
  [new RegExp(String.raw`\b${DAY}${OF} ${MONTH}`, "gi"), ([, d = "", m = ""]) => `--${mm(m)}-${dd(d)}`],
  [new RegExp(String.raw`\b${MONTH} ${DAY}\b`, "gi"), ([, m = "", d = ""]) => `--${mm(m)}-${dd(d)}`],
];

const CITE = /\b[0-9A-Z]{26}#[\w.]+@\d+|file:[0-9a-f]+#p\d+|(?<![^\s()[\]])[^\s()[\]]+\.md#[\w.]+@\d+/g;

const NUMBERS =
  /(?<![\p{L}\p{N}.])(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:st|nd|rd|th)?(?!\p{L}*\p{N}|\.\d|,\d{3}(?!\d))/gu;

export const numbersIn = (text: string) =>
  Array.from(text.matchAll(NUMBERS), ({ 0: n, index }) => {
    const negative = /[-\u2212]/.test(text[index - 1] ?? "") && !/[\p{L}\p{N}]/u.test(text[index - 2] ?? "");
    const value = Number(n.replaceAll(",", "").replace(/[a-z]+$/, ""));
    return { text: negative ? `-${n}` : n, value: negative ? -value : value, at: index };
  });

const blank = (text: string, pattern: RegExp) =>
  text.replaceAll(pattern, (found) => " ".repeat(found.length));

export const withoutCites = (text: string) => blank(text, CITE);

const whole = (text: string) =>
  new RegExp(
    String.raw`(?<![\p{L}\p{N}.])${text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}(?![\p{L}\p{N}]|\.\d)`,
    "gu",
  );

export function datesIn(text: string) {
  const dates: Array<{ readonly text: string; readonly iso: string; readonly at: number }> = [];
  let rest = text;
  for (const [pattern, iso] of DATES) {
    for (const match of rest.matchAll(pattern))
      dates.push({ text: match[0], iso: iso(match), at: match.index ?? 0 });
    rest = blank(rest, pattern);
  }
  return { dates: dates.toSorted((a, b) => a.at - b.at), rest };
}

const NUMERIC = /^\s*-?\d+(?:\.\d+)?\s*$/;
const ISO_DATE = /^(\d{4})-\d{2}(-\d{2})?/;

const covers = (claimed: string, iso: string) =>
  iso.startsWith("--")
    ? ISO_DATE.test(claimed) && claimed.slice(4, 10) === iso.slice(1)
    : claimed.startsWith(iso);

const numbersOf = (spellings: ReadonlyArray<unknown>) =>
  new Set(
    spellings.flatMap((v) =>
      typeof v === "number" ? [v] : typeof v === "string" && NUMERIC.test(v) ? [Number(v)] : [],
    ),
  );

export function uncited(
  text: string,
  claims: ReadonlyArray<ReadonlyArray<unknown>>,
): Array<{ readonly text: string; readonly kind: "date" | "number" }> {
  const strings = claims.flat().flatMap((v) => (typeof v === "string" && v.trim() !== "" ? [v] : []));
  const left = new Map<number, number>();
  for (const claim of claims) for (const n of numbersOf(claim)) left.set(n, (left.get(n) ?? 0) + 1);
  const years = new Set(strings.flatMap((s) => (ISO_DATE.test(s) ? [Number(s.slice(0, 4))] : [])));
  let quoted = withoutCites(text);
  for (const value of strings) if (!NUMERIC.test(value)) quoted = blank(quoted, whole(value));
  const { dates, rest } = datesIn(quoted);
  const found = [
    ...dates
      .filter(({ iso }) => !strings.some((s) => covers(s, iso)))
      .map((d) => ({ ...d, kind: "date" as const })),
    ...numbersIn(rest)
      .filter((n) => {
        if (years.has(n.value)) return false;
        const claimed = left.get(n.value) ?? 0;
        left.set(n.value, claimed - 1);
        return claimed <= 0;
      })
      .map((n) => ({ ...n, kind: "number" as const })),
  ];
  return found
    .toSorted((a, b) => a.at - b.at)
    .filter((f, i, sorted) => sorted.findIndex((g) => g.text === f.text) === i)
    .map(({ text: said, kind }) => ({ text: said, kind }));
}
