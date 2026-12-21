export type Finding = "mrz" | "iban" | "id-number" | "account-number";

export function scan(text: string, read: "text" | "ocr" = "text"): Array<Finding> {
  const found = new Set<Finding>();
  if (mrzRuns(text).some(isMrz)) found.add("mrz");
  if (hasIban(text, read === "ocr")) found.add("iban");
  if (
    hasLabelledNumber(text, ID_LABEL, 0, matchId) ||
    hasLabelledNumber(text, VISA_LABEL, 1, matchId) ||
    SSN.test(text)
  )
    found.add("id-number");
  if (
    hasLabelledNumber(text, ACCOUNT_LABEL, 0, matchAccount) ||
    hasLabelledNumber(text, ACCT_LABEL, 1, matchAccount)
  )
    found.add("account-number");
  return FINDINGS.filter((finding) => found.has(finding));
}

const FINDINGS: ReadonlyArray<Finding> = ["mrz", "iban", "id-number", "account-number"];

const runsIn = (part: string) => part.match(/[A-Za-z0-9<]+/g) ?? [];

const isMrz = (run: string) =>
  (run.length >= 28 && run.includes("<<") && mostlyCapitals(run)) || isTd3Bottom(run.toUpperCase());
const mostlyCapitals = (run: string) =>
  (run.match(/[a-z]/g)?.length ?? 0) * 5 < (run.match(/[A-Za-z]/g)?.length ?? 0);

function mrzRuns(raw: string): Array<string> {
  const lines = raw
    .split(/\r?\n|\r/)
    .map((line) =>
      /[\u00bb\u203a]/.test(line) ? line : line.replaceAll("\u00ab", "<<").replaceAll("\u2039", "<"),
    );
  const text = lines.join("\n");
  return [
    ...lines.flatMap((line) => runsIn(line.replaceAll(/\s/g, ""))),
    "",
    ...text.split(/\s+/).flatMap(runsIn),
  ];
}

const GAP_RUN = /[\s:.()*_"'`,|=/\-\u2018\u2019\u201c\u201d\u2013\u2014]+/y;
const PAREN_TAG = /\([a-z ]{1,20}\)/iy;
const FILLER = /(?:(?:no|nos|number|num|nr|id|is)\b|n\.?[\u00b0\u00ba]|#)\.?/iy;
const HSPACE = /[^\S\r\n]+/y;
const LETTERS_1_3 = /[A-Z]{1,3}/iy;
const ID_CHUNK = /\d[\dA-Z-]{0,24}/iy;
const ID_ALNUM = /[A-Z0-9][A-Z0-9-]{5,24}/iy;
const DOTTED_ACCOUNT = /\d{2,}(?:\.\d{2,}){2,}/y;
const PLAIN_ACCOUNT = /\d(?:[^\S\r\n]|[\d-])*/y;
const IBAN_AFTER_LABEL = /[A-Z]{2}\d{2}[A-Z0-9 \t.\u00a0-]{11,50}/y;

const ID_LABEL =
  /\b(?:passport|passeport|passaporte|pasaporte|reisepass(?:nummer)?|national\s+id(?:entity)?(?:\s+card)?|nid|identity\s+card|id\s+card|social\s+security|ssn|aadhaar|personalausweis|residence\s+permit|tax\s+id|driv(?:er['\u2019]?s|ing)\s+licen[cs]e)(?:['\u2019]s)?\b/gi;
const VISA_LABEL = /\bvisa(?:['\u2019]s)?\b/gi;
const ACCOUNT_LABEL = /\b(?:account|a\/c|acct(?=[^\S\r\n]*:))(?:['\u2019]s)?\b/gi;
const ACCT_LABEL = /\bacct(?:['\u2019]s)?\b/gi;
const IBAN_LABEL = /\biban(?:[\s/-]*(?:bic|code|nummer))?(?:['\u2019]s)?\b/gi;

const YEARS = /^(?:19|20)\d\d\s*[-\u2013]\s*(?:\d\d|(?:19|20)\d\d)$/;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/;

const isDigit = (code: number) => code >= 48 && code <= 57;

function skipGap(text: string, from: number): number {
  GAP_RUN.lastIndex = from;
  return GAP_RUN.test(text) ? GAP_RUN.lastIndex : from;
}

type ReadNumber = (text: string, pos: number) => string | undefined;

function afterFillers(text: string, start: number, minFillers: number, read: ReadNumber) {
  const positions = [start];
  let pos = start;
  while (positions.length <= 2) {
    FILLER.lastIndex = pos;
    if (!FILLER.test(text)) break;
    pos = skipGap(text, FILLER.lastIndex);
    positions.push(pos);
  }
  while (positions.length > minFillers) {
    const candidate = positions.pop();
    if (candidate === undefined) break;
    const number = read(text, candidate);
    if (number !== undefined) return number;
  }
}

function* labelled(text: string, label: RegExp, minFillers: number, read: ReadNumber) {
  for (const match of text.matchAll(label)) {
    const start = match.index + match[0].length;
    const pos = skipGap(text, start);
    const number = afterFillers(text, pos, minFillers, read);
    if (number !== undefined) {
      yield number;
      continue;
    }
    const gap = text.slice(start, pos);
    const open = gap.lastIndexOf("(");
    if (open < 0) continue;
    PAREN_TAG.lastIndex = start + open;
    if (!PAREN_TAG.test(text)) continue;
    const tagged = afterFillers(text, skipGap(text, PAREN_TAG.lastIndex), minFillers, read);
    if (tagged !== undefined) yield tagged;
  }
}

function matchId(text: string, pos: number): string | undefined {
  let at = pos;
  LETTERS_1_3.lastIndex = at;
  const letters = LETTERS_1_3.exec(text);
  if (letters) {
    let after = at + letters[0].length;
    if (text[after] === "-") {
      after++;
    } else {
      HSPACE.lastIndex = after;
      const space = HSPACE.exec(text);
      if (space) after += space[0].length;
    }
    if (isDigit(text.charCodeAt(after))) at = after;
  }
  ID_CHUNK.lastIndex = at;
  const first = ID_CHUNK.exec(text);
  if (first) {
    let end = at + first[0].length;
    for (let group = 0; group < 5; group++) {
      HSPACE.lastIndex = end;
      const space = HSPACE.exec(text);
      if (!space) break;
      const nextStart = end + space[0].length;
      ID_CHUNK.lastIndex = nextStart;
      const next = ID_CHUNK.exec(text);
      if (!next) break;
      end = nextStart + next[0].length;
    }
    return text.slice(pos, end);
  }
  ID_ALNUM.lastIndex = pos;
  return ID_ALNUM.exec(text)?.[0];
}

function matchAccount(text: string, pos: number): string | undefined {
  DOTTED_ACCOUNT.lastIndex = pos;
  const dotted = DOTTED_ACCOUNT.exec(text);
  if (dotted) return dotted[0];
  PLAIN_ACCOUNT.lastIndex = pos;
  const plain = PLAIN_ACCOUNT.exec(text);
  if (!plain) return undefined;
  let end = plain[0].length;
  while (end > 0 && !isDigit(plain[0].charCodeAt(end - 1))) end--;
  return end >= 6 ? plain[0].slice(0, end) : undefined;
}

const isNumber = (number: string) =>
  (number.match(/\d/g)?.length ?? 0) >= 4 &&
  number.replaceAll(/[\s.-]/g, "").length >= 6 &&
  !YEARS.test(number.trim());

function hasLabelledNumber(text: string, label: RegExp, minFillers: number, read: ReadNumber): boolean {
  for (const number of labelled(text, label, minFillers, read)) {
    if (isNumber(number)) return true;
  }
  return false;
}

// IBAN lengths by country (the SWIFT registry). An unlisted country may be any legal length, 15 to 34.
const IBAN_LENGTHS = new Map(
  "AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BI27 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DJ27 DK18 DO28 EE20 EG29 ES24 FI18 FK18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HN28 HR21 HU28 IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 LY25 MC27 MD24 ME22 MK19 MN20 MR27 MT31 MU30 NI28 NL18 NO15 OM23 PK24 PL28 PS29 PT25 QA29 RO24 RS22 RU33 SA24 SC31 SD18 SE24 SI19 SK24 SM27 SO23 ST25 SV28 TL23 TN24 TR26 UA29 VA22 VG24 XK20 YE30"
    .split(" ")
    .map((entry) => [entry.slice(0, 2), Number(entry.slice(2))] as const),
);

const IBAN =
  /\b(?=([A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}\b|(?:[\s.-]+[A-Z0-9]{4}\b){2,8}(?:[\s.-]+[A-Z0-9]{1,3}\b)?)))/g;

const readIban: ReadNumber = (text, pos) => {
  IBAN_AFTER_LABEL.lastIndex = pos;
  return IBAN_AFTER_LABEL.exec(text)?.[0];
};

function hasIban(text: string, misread: boolean): boolean {
  const checks = (iban: string) => misread || mod97(iban) === 1;
  const upper = text.toUpperCase();
  for (const afterLabel of labelled(upper, IBAN_LABEL, 0, readIban)) {
    const compact = afterLabel.replaceAll(/[^A-Z0-9]/g, "");
    const listed = IBAN_LENGTHS.get(compact.slice(0, 2));
    const lengths = listed === undefined ? Array.from({ length: 20 }, (_, i) => i + 15) : [listed];
    if (lengths.some((length) => compact.length >= length && checks(compact.slice(0, length)))) return true;
  }
  for (const [, candidate = ""] of upper.matchAll(IBAN)) {
    const groups = candidate.split(/[\s.-]+/);
    const tries = groups.map((_, i) => groups.slice(0, i + 1).join(""));
    const listed = IBAN_LENGTHS.get(candidate.slice(0, 2));
    const fits = (iban: string) =>
      listed === undefined ? iban.length >= 15 && iban.length <= 34 : iban.length === listed;
    if (tries.some((iban) => fits(iban) && checks(iban))) return true;
  }
  return false;
}

/** ISO 7064 mod 97-10 over an IBAN: the first four characters move to the end, letters count as 10 to 35. */
function mod97(iban: string): number {
  let rest = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    const value = Number.parseInt(char, 36);
    rest = (value > 9 ? rest * 100 + value : rest * 10 + value) % 97;
  }
  return rest;
}

export interface Passport {
  /** The issuing state, ICAO's three-letter code (`D` for Germany). */
  readonly issuer: string;
  readonly number: string;
  readonly surname: string;
  readonly givenNames: string;
  readonly nationality: string;
  /** `YYYY-MM-DD`. The MRZ has two-digit years: a birth year ahead of `now` is in the last century. */
  readonly birthDate: string;
  readonly sex: string;
  readonly expires: string;
}

export function parsePassport(text: string, now: number): Passport | undefined {
  const runs = mrzRuns(text).map((run) => run.toUpperCase());
  const nextLong: Array<string | undefined> = [];
  for (let i = runs.length - 1, found: string | undefined; i >= 0; i--) {
    nextLong[i] = found;
    const run = runs[i] ?? "";
    if (run === "" || run.length >= 28) found = run;
  }
  for (const [i, run] of runs.entries()) {
    const next = nextLong[i];
    const bottom = next?.length === 44 ? next : "";
    const passport = run.length === 88 ? td3(run.slice(0, 44), run.slice(44), now) : td3(run, bottom, now);
    if (passport) return passport;
  }
  return undefined;
}

function isTd3Bottom(bottom: string): boolean {
  const checked = (from: number, to: number) =>
    checkDigit(bottom.slice(from, to)) === bottom.slice(to, to + 1);
  return bottom.length === 44 && checked(0, 9) && checked(13, 19) && checked(21, 27);
}

function td3(top: string, bottom: string, now: number): Passport | undefined {
  if (!/^P[A-Z<][A-Z<]{3}[A-Z<]{39}$/.test(top) || !/^[A-Z0-9<]{44}$/.test(bottom)) return undefined;
  const field = (from: number, to: number) => bottom.slice(from, to);
  const checked = (from: number, to: number) => checkDigit(field(from, to)) === field(to, to + 1);
  const composite = field(0, 10) + field(13, 20) + field(21, 43);
  // Optional data left empty may carry a filler instead of its check digit.
  const optional = checked(28, 42) || /^<{15}$/.test(field(28, 43));
  if (!checked(0, 9) || !checked(13, 19) || !checked(21, 27) || !optional) return undefined;
  if (checkDigit(composite) !== field(43, 44)) return undefined;
  const year = new Date(now).getUTCFullYear() % 100;
  const birthDate = date(field(13, 19), (yy) => (yy > year ? 1900 : 2000));
  const expires = date(field(21, 27), () => 2000);
  const sex = field(20, 21);
  if (!birthDate || !expires || !/^[MFX<]$/.test(sex)) return undefined;
  // No check digit covers the nationality: letters only, as ICAO writes it, so a misread `UT0` isn't one.
  if (!/^[A-Z<]{3}$/.test(field(10, 13))) return undefined;
  const [surname = "", given = ""] = top.slice(5).split("<<");
  return {
    issuer: code(top.slice(2, 5)),
    number: code(field(0, 9)),
    surname: name(surname),
    givenNames: name(given),
    nationality: code(field(10, 13)),
    birthDate,
    sex: sex === "<" ? "X" : sex,
    expires,
  };
}

const name = (part: string) => part.replaceAll(/<+/g, " ").trim();
const code = (part: string) => part.replaceAll("<", "");

/** ICAO 9303's check digit: weights 7, 3, 1; digits as themselves, A to Z as 10 to 35, the filler as 0. */
function checkDigit(chars: string): string {
  let sum = 0;
  for (const [i, char] of [...chars].entries())
    sum += (char === "<" ? 0 : Number.parseInt(char, 36)) * ([7, 3, 1][i % 3] ?? 0);
  return String(sum % 10);
}

function date(yymmdd: string, century: (yy: number) => number): string | undefined {
  if (!/^\d{6}$/.test(yymmdd)) return undefined;
  const yy = Number(yymmdd.slice(0, 2));
  const iso = `${century(yy) + yy}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(iso) ? iso : undefined;
}
