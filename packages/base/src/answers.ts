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

const DIGIT = String.raw`\p{Nd}`;
const LEADING_UNIT = String.raw`(?:Tk|Rs|BDT|USD|EUR|GBP|INR|CAD|AUD|CHF|JPY|CNY|SGD|HKD|PKR|NPR|LKR|MYR|KRW|TRY|AED|SAR|SEK|NOK|DKK|PLN)\.?`;
const NUMBERS = new RegExp(
  String.raw`(?<![\p{L}\p{N}.])(?:${LEADING_UNIT})?((?:${DIGIT}{1,3}(?:,${DIGIT}{3})+|${DIGIT}+)(?:\.${DIGIT}+)?|\.${DIGIT}+)(?:st|nd|rd|th)?(?!\p{L}*\p{N}|\.${DIGIT}|,${DIGIT}{3}(?!${DIGIT}))`,
  "gu",
);

const DECIMAL_DIGIT = /\p{Nd}/gu;

const asciiDigits = (text: string) =>
  text.replaceAll(DECIMAL_DIGIT, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x30 && code <= 0x39) return ch;
    let offset = 0;
    while (code - offset > 0 && /\p{Nd}/u.test(String.fromCodePoint(code - offset - 1))) offset++;
    return String(offset % 10);
  });

export const numbersIn = (text: string) =>
  Array.from(text.matchAll(NUMBERS), (match) => {
    const full = match[0];
    const n = match[1] ?? full;
    const prefix = full.indexOf(n);
    const start = match.index + prefix;
    const negative =
      prefix === 0 && /[-\u2212]/.test(text[start - 1] ?? "") && !/[\p{L}\p{N}]/u.test(text[start - 2] ?? "");
    const value = Number(asciiDigits(n).replaceAll(",", ""));
    const suffix = full.slice(prefix + n.length);
    return { text: `${negative ? "-" : ""}${n}${suffix}`, value: negative ? -value : value, at: start };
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
      dates.push({ text: match[0], iso: iso(match), at: match.index });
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

const nonEmptyStrings = (claims: ReadonlyArray<ReadonlyArray<unknown>>) =>
  claims.flat().flatMap((v) => (typeof v === "string" && v.trim() !== "" ? [v] : []));

const claimedYears = (strings: ReadonlyArray<string>) =>
  new Set(strings.flatMap((s) => (ISO_DATE.test(s) ? [Number(s.slice(0, 4))] : [])));

const claimedNumberCounts = (claims: ReadonlyArray<ReadonlyArray<unknown>>) => {
  const counts = new Map<number, number>();
  for (const claim of claims) for (const n of numbersOf(claim)) counts.set(n, (counts.get(n) ?? 0) + 1);
  return counts;
};

const blankQuotedClaims = (text: string, strings: ReadonlyArray<string>) => {
  let quoted = withoutCites(text);
  for (const value of strings) if (!NUMERIC.test(value)) quoted = blank(quoted, whole(value));
  return quoted;
};

const isDateCovered = (strings: ReadonlyArray<string>, iso: string) => strings.some((s) => covers(s, iso));

const isNumberCovered = (remaining: Map<number, number>, years: ReadonlySet<number>, value: number) => {
  if (years.has(value)) return true;
  const count = remaining.get(value) ?? 0;
  remaining.set(value, count - 1);
  return count > 0;
};

export function uncited(
  text: string,
  claims: ReadonlyArray<ReadonlyArray<unknown>>,
): Array<{ readonly text: string; readonly kind: "date" | "number" }> {
  const strings = nonEmptyStrings(claims);
  const remaining = claimedNumberCounts(claims);
  const years = claimedYears(strings);
  const { dates, rest } = datesIn(blankQuotedClaims(text, strings));
  const found = [
    ...dates.filter(({ iso }) => !isDateCovered(strings, iso)).map((d) => ({ ...d, kind: "date" as const })),
    ...numbersIn(rest)
      .filter((n) => !isNumberCovered(remaining, years, n.value))
      .map((n) => ({ ...n, kind: "number" as const })),
  ];
  return found
    .toSorted((a, b) => a.at - b.at)
    .filter((f, i, sorted) => sorted.findIndex((g) => g.text === f.text) === i)
    .map(({ text: said, kind }) => ({ text: said, kind }));
}
