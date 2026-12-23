import type { FileItem } from "./record.ts";

/** What a file can be, in the words a person would use. Any other word they type is kept as they typed it. */
const KINDS = {
  passport: "Passport",
  "national-id": "ID card",
  visa: "Visa",
  photo: "Photo of me",
  transcript: "Transcript",
  "test-report": "Test report",
  certificate: "Certificate",
  letter: "Letter",
  cv: "CV",
  "bank-statement": "Bank statement",
} as const satisfies Readonly<Record<string, string>>;
export type Kind = keyof typeof KINDS;
const isKind = (kind: string): kind is Kind => Object.hasOwn(KINDS, kind);

export const KIND_CHOICES: ReadonlyArray<readonly [string, string]> = Object.entries(KINDS);

const sentence = (words: string) => {
  const plain = words.replaceAll(/[-_]+/g, " ").trim();
  return plain.charAt(0).toUpperCase() + plain.slice(1);
};
export const kindLabel = (kind: string) => (isKind(kind) ? KINDS[kind] : sentence(kind));

/** A pile of one kind, by what it holds. A kind someone typed keeps their word. */
const PILES: Readonly<Record<string, string>> = {
  passport: "Passports",
  "national-id": "ID cards",
  visa: "Visas",
  photo: "Photos of me",
  transcript: "Transcripts",
  "test-report": "Test reports",
  certificate: "Certificates",
  letter: "Letters",
  cv: "CVs",
  "bank-statement": "Bank statements",
  document: "Documents",
  other: "Everything else",
};
export const pileLabel = (kind: string) => PILES[kind] ?? kindLabel(kind);

const ALIASES: Readonly<Record<string, Kind>> = {
  id: "national-id",
  identity: "national-id",
  "identity-card": "national-id",
  "id-card": "national-id",
  resume: "cv",
  "curriculum-vitae": "cv",
  headshot: "photo",
  "passport-photo": "photo",
  marksheet: "transcript",
  "reference-letter": "letter",
  "recommendation-letter": "letter",
  "score-report": "test-report",
};

/** A kind someone typed, as the record keeps it: their word for one Kipi knows is that one. */
export function typedKind(text: string): string {
  const kind = text
    .trim()
    .toLowerCase()
    .replaceAll(/[\s_]+/g, "-");
  const known = Object.entries(KINDS).find(([, label]) => label.toLowerCase().replaceAll(" ", "-") === kind);
  return known?.[0] ?? (Object.hasOwn(ALIASES, kind) ? (ALIASES[kind] ?? kind) : kind);
}

const GROUPS: Readonly<Record<string, string>> = {
  Application: "Applying to",
  TestScore: "Tests",
  Role: "Work",
  Paper: "Papers",
  Project: "Projects",
  Award: "Awards",
  Certificate: "Certificates",
  Document: "Documents",
  IdDocument: "IDs",
  Person: "People",
  Profile: "Profiles",
  Letter: "Letters",
  Fact: "Facts",
};
/** The record in the order a person tells it: what they're aiming for, what they did, then the papers behind it. */
const ORDER = [
  "Application",
  "Education",
  "TestScore",
  "Role",
  "Project",
  "Paper",
  "Award",
  "Certificate",
  "Volunteering",
  "Talk",
  "Fact",
  "Document",
  "IdDocument",
  "Letter",
  "Person",
  "Profile",
];
/** A type Kipi doesn't know sits after the ones someone did, before the papers. */
export const groupRank = (type: string) => {
  const at = ORDER.indexOf(type);
  return at === -1 ? ORDER.indexOf("Document") - 0.5 : at;
};
export const groupLabel = (type: string) => GROUPS[type] ?? type.replaceAll(/(?<=[a-z])(?=[A-Z])/g, " ");

const SPELLED = new Map([
  ["cgpa", "CGPA"],
  ["gpa", "GPA"],
  ["doi", "DOI"],
  ["url", "Link"],
  ["org", "Organization"],
  ["trf_number", "Report number"],
  ["supersedes", "Replaces"],
]);
export const fieldLabel = (name: string) => SPELLED.get(name) ?? sentence(name);

/** The title every upload's note starts with (packages/base/src/vault.ts). It names nothing, so the file's name does. */
export const UNNAMED = "Uploaded document";

/** A file's note by what it holds: its own title, or else what the person said it is, or else the file's name. */
export function nameOf(title: string, file: FileItem | undefined): string {
  if (title !== UNNAMED || !file) return title;
  if (file.confirmed && file.kind) return kindLabel(file.kind);
  return file.name ?? title;
}

const HINTS: ReadonlyArray<readonly [Kind, RegExp]> = [
  ["passport", /passport|passeport|reisepass|\bpass\b|パスポート|جواز/iu],
  ["national-id", /\bid[-_ ]?(?:card|kort)|identity|residence|permit|\bnid\b/iu],
  ["visa", /visa/iu],
  ["photo", /photo|foto|passbild|headshot|portrait|写真|\d{2}\s?x\s?\d{2}/iu],
  ["transcript", /transcript|marksheet|grades/iu],
  ["test-report", /ielts|toefl|\bgre\b|\bsat\b|score|\btrf\b/iu],
  ["cv", /\bcv\b|(?:^|[ _])cv[ _.]|resume|résumé/iu],
  ["letter", /letter|reference|recommendation/iu],
  ["certificate", /certificate|diploma|degree|licen[cs]e|examensbevis/iu],
  ["bank-statement", /bank|statement/iu],
];

/** The kinds to offer, likeliest first. `sure` when the file itself gave it away, not only its name. */
export function guessKinds(file: Pick<FileItem, "name" | "mime" | "findings">): {
  readonly kinds: ReadonlyArray<Kind>;
  readonly likely: Kind | undefined;
} {
  const name = file.name ?? "";
  const named = HINTS.find(([, pattern]) => pattern.test(name))?.[0];
  const identity = file.findings.includes("mrz");
  const likely = identity ? (named === "national-id" || named === "visa" ? named : "passport") : named;
  const picture = file.mime.startsWith("image/");
  const order: ReadonlyArray<Kind> = picture
    ? ["photo", "passport", "national-id", "visa", "certificate", "transcript", "letter"]
    : [
        "transcript",
        "certificate",
        "test-report",
        "cv",
        "letter",
        "passport",
        "national-id",
        "bank-statement",
      ];
  return { kinds: [...(likely ? [likely] : []), ...order.filter((kind) => kind !== likely)], likely };
}

const FOUND = new Map([
  ["mrz", "the code lines of a passport or ID"],
  ["iban", "a bank account number"],
  ["card", "a card number"],
]);

/** Who can see a file, in one sentence a person can act on. */
export function whoSees(file: FileItem): string {
  if (file.shared && !file.unreadable)
    return file.text === "searched"
      ? "Your Claude can see this and search its text, because you let it."
      : "Your Claude can see this, because you let it.";
  if (file.class === "vault") {
    const found = file.findings.map((finding) => FOUND.get(finding) ?? finding).join(" and ");
    return `In your vault. Only you can open it, with your passkey.${found ? ` Kipi saw ${found} in it.` : ""}`;
  }
  if (file.class === "unclassified")
    return file.text === "searched"
      ? "Only you can open it. Its text can be searched by you, and by agents you let see sensitive notes."
      : file.confirmed
        ? "Only you can open it. Kipi can't read every part of it, so no agent sees it."
        : "Only you can see it until you say what it is.";
  return file.class === "sensitive"
    ? "You can see this, and agents you let see sensitive notes."
    : "You can see this, and agents you share it with.";
}

export const fileSize = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
export const fileFormat = (file: Pick<FileItem, "name" | "mime">) =>
  (/\.(\w{2,5})$/.exec(file.name ?? "")?.[1] ?? file.mime.split("/").at(-1) ?? "file").toUpperCase();

const TESTS = /\b(?:ielts|toefl|gre|gmat|sat|ibt|jlpt|pte)\b/gi;

/** A stored value as a person would say it: "2026-11-02" is 2 November 2026, and "ielts-academic" is IELTS Academic. */
export function plainly(value: string): string {
  const date = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value);
  if (date) {
    const at = new Date(`${value.length === 7 ? `${value}-01` : value}T00:00:00Z`);
    if (Number.isNaN(at.getTime())) return value;
    return at.toLocaleDateString("en-GB", {
      ...(date[3] && { day: "numeric" as const }),
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  }
  // Only a slug that names a test: a file name or an address is shown as it is.
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(value) || value.search(TESTS) === -1) return value;
  return sentence(value)
    .replaceAll(/\b[a-z]/g, (c) => c.toUpperCase())
    .replaceAll(TESTS, (t) => (t.toLowerCase() === "ibt" ? "iBT" : t.toUpperCase()));
}

/** One of a field's fixed choices, or a kind: "test-report" is Test report. */
export function choiceLabel(value: string): string {
  if (isKind(value)) return KINDS[value];
  const plain = plainly(value);
  return plain === value && /^[a-z]+(?:[-_][a-z]+)*$/.test(value) ? sentence(value) : plain;
}

/** A folder by its name: "tum-msc-2027" is Tum msc 2027. */
export const folderLabel = (folder: string) => sentence(folder);

/** The same for each part of a line such as "2026-11-02 · expires 2028-11". */
export const plainLine = (line: string) =>
  line
    // Only a date that stands alone or in a range. One inside a file's name is part of the name.
    .replaceAll(/(?<=^|[\s–])\d{4}-\d{2}(?:-\d{2})?(?=$|[\s–,])/g, plainly)
    .split(" · ")
    .map((part) => (isKind(part) ? part.replaceAll("-", " ") : plainly(part)))
    .join(" · ");

const DAY_MS = 24 * 60 * 60_000;

/** How long until a deadline, to the day. A deadline known only to its month or year has no count. */
export function timeLeft(deadline: string, now: number): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) return undefined;
  const today = new Date(now);
  const days = Math.round(
    (Date.parse(deadline) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / DAY_MS,
  );
  if (Number.isNaN(days)) return undefined;
  if (days === 0) return "Due today";
  if (days < 0) return "The deadline has passed";
  return days === 1 ? "1 day left" : `${days} days left`;
}

/**
 * Whether saying what a file is could let agents that see sensitive notes read it, now or once its checks finish. A
 * photo never can, since Kipi can't vouch for a picture, and neither can what stays in the vault.
 */
export const opensToAgents = (file: Pick<FileItem, "checks" | "confirmed" | "mime">, kind?: Kind) =>
  !file.confirmed &&
  file.checks !== "found" &&
  (!file.mime.startsWith("image/") || file.mime === "image/svg+xml") &&
  !(kind === "passport" || kind === "national-id" || kind === "visa" || kind === "bank-statement");
