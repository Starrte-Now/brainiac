/** What a file can be, as the record keeps it. A person can also type a word of their own. */
export type FileKind =
  | "passport"
  | "national-id"
  | "visa"
  | "photo"
  | "transcript"
  | "test-report"
  | "certificate"
  | "letter"
  | "cv"
  | "bank-statement";

const HINTS: ReadonlyArray<readonly [FileKind, RegExp]> = [
  ["passport", /passport|passeport|reisepass|\bpass\b|パスポート|جواز/iu],
  [
    "national-id",
    /driv(?:ing|er)[^a-z]*s?[-_ ]*licen[cs]e|\bid[-_ ]?(?:card|kort)|identity|residence|permit|\bnid\b/iu,
  ],
  ["visa", /visa/iu],
  ["photo", /photo|foto|passbild|headshot|portrait|写真|\d{2}\s?x\s?\d{2}/iu],
  ["transcript", /transcript|marksheet|grades/iu],
  ["test-report", /ielts|toefl|\bgre\b|\bsat\b|score|\btrf\b/iu],
  ["cv", /\bcv\b|(?:^|[ _])cv[ _.]|resume|résumé/iu],
  ["letter", /letter|reference|recommendation/iu],
  ["certificate", /certificate|diploma|degree|licen[cs]e|examensbevis/iu],
  ["bank-statement", /bank|statement(?![-_ ]*of[-_ ]*purpose)/iu],
];

/** What a file's name says it is. The first hint wins, so a name that could be an ID is taken for one. */
export const likelyKind = (name: string): FileKind | undefined =>
  HINTS.find(([, pattern]) => pattern.test(name))?.[0];

const VAULT_KIND =
  /(?:^|-)(?:passports?|visas?|n?ids?|identity|identities|identification|permits?|residen(?:ce|cy|t)|driv(?:ing|er|ers)-licen[cs]es?|bank|(?:account|card|financial)-statements?)(?:-|$)/;
/** Whether a kind, in whatever words, is one only the person may open. */
export const isVaultKind = (kind: string): boolean => VAULT_KIND.test(kind);

const PRIVATE: ReadonlySet<FileKind> = new Set([
  "passport",
  "national-id",
  "visa",
  "photo",
  "bank-statement",
]);

/**
 * Whether anything in a file's name suggests a photo or something only the person may open. Every hint counts here, not
 * the likeliest alone: "Statement March, reference 1234" reads as a letter first and is a bank statement all the same.
 */
export const namesPrivate = (name: string): boolean =>
  HINTS.some(([kind, pattern]) => PRIVATE.has(kind) && pattern.test(name)) ||
  isVaultKind(
    name
      .replace(/\.\w{1,5}$/, "")
      .toLowerCase()
      .replaceAll(/[^\p{L}\p{N}]+/gu, "-"),
  );
