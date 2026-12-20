// Text a person's record lets out for "Help improve search" (docs/internals/01_contract.md §5): a question an agent
// asked, or a normal note's title, with what could identify a document, an account or a login taken out. It errs
// toward taking out: a lost number only costs a sample some detail, a kept one would leave the record.
import { scan } from "./checks.ts";

/** The most characters of redacted text kept. */
const MAX_CHARS = 500;

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
/** A link, with a scheme or without one: a domain and then a path or query (`portal.example.edu/apply?id=9`). */
const LINK = /\b(?:[a-z][\w+.-]*:\/\/\S+|www\.\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}[/?#]\S*)/giu;
const SECRET = /\bsecret:\S+/giu;
/** A word that labels a login or a code. */
const LABEL = String.raw`passwords?|passcodes?|passphrases?|pwd|pins?|otp|api[\s_-]?keys?|access\s+tokens?|(?:access|verification|security|one[\s-]?time|login)\s+codes?`;
/**
 * A label and the rest of its clause, which may hold the secret wherever it says it: "password hunter2", "PIN: 1234",
 * "my password for the portal is hunter2". A clause ends at punctuation before a space, never at a dot inside a word
 * ("hunter.2x").
 */
const CREDENTIAL = new RegExp(`\\b(${LABEL})\\b(.*?)(?=[.,;!?](?:\\s|$)|\\n|$)`, "giu");
/** A label, punctuation, and then a word with a digit, which the clause above ends before: "PIN, 4821". */
const CREDENTIAL_NEXT = new RegExp(`\\b(${LABEL})\\b(\\s*[.,;:!?]\\s*)\\S*\\p{Nd}\\S*`, "giu");
/**
 * A run of digits with only spaces and punctuation between (a phone, a card, an ID in groups, a date), with what is
 * stuck to its front (`+880`, `(555)`, `A1234567`).
 */
const DIGIT_RUN = /[\p{L}+(]*\p{Nd}(?:[\s\p{P}\p{S}]*\p{Nd})+\)?/gu;
/** A word as the rules below read it: letters, digits and the joiners an ID or a key uses. */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}<_/+=-]*/gu;
const digits = (text: string) => text.match(/\p{Nd}/gu)?.length ?? 0;

/** A word that looks generated: long, and mixing cases or letters and digits, as a key or a token does. */
const random = (word: string) =>
  word.length >= 16 &&
  [/\p{Lu}/u, /\p{Ll}/u, /\p{Nd}/u, /[_+/=-]/].filter((kind) => kind.test(word)).length >= 3;

/**
 * `text` with what could identify a document, an account or a login replaced by what it was: emails, links,
 * `secret:` names, the rest of the clause after a password or code label, and generated-looking words (`[email]`, `[url]`,
 * `[secret]`); a run of seven or more digits with only spaces and punctuation between, or a word of five or more,
 * in any script (`[number]`); a word mixing letters and three or more digits (`[id]`). Scores, years and short
 * numbers stay ("IELTS 7.5", "2027"). Control characters become spaces, and at most `MAX_CHARS` are kept. If the
 * upload checks (`scan`) still find anything in what is left, none of it is kept: `[redacted]`.
 */
export function redact(text: string): string {
  const out = text
    .normalize("NFKC")
    .replaceAll(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .slice(0, MAX_CHARS * 4)
    .replaceAll(EMAIL, "[email]")
    .replaceAll(LINK, "[url]")
    .replaceAll(SECRET, "[secret]")
    .replaceAll(CREDENTIAL_NEXT, (_said: string, label: string, gap: string) => `${label}${gap}[secret]`)
    .replaceAll(CREDENTIAL, (said: string, label: string, rest: string) =>
      /[\p{L}\p{N}]/u.test(rest) ? `${label} [secret]` : said,
    )
    .replaceAll(DIGIT_RUN, (run) => (digits(run) >= 7 ? "[number]" : run))
    .replaceAll(WORD, (word) => {
      if (random(word)) return "[secret]";
      const n = digits(word);
      if (n >= 5) return "[number]";
      return n >= 3 && /\p{L}/u.test(word) && word.length >= 6 ? "[id]" : word;
    })
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CHARS);
  return scan(out).length > 0 ? "[redacted]" : out;
}
