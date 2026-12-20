import { scan } from "./checks.ts";

const MAX_CHARS = 500;

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;
const LINK = /\b(?:[a-z][\w+.-]*:\/\/\S+|www\.\S+|(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}[/?#]\S*)/giu;
const SECRET = /\bsecret:\S+/giu;
const LABEL = String.raw`passwords?|passcodes?|passphrases?|pwd|pins?|otp|api[\s_-]?keys?|access\s+tokens?|(?:access|verification|security|one[\s-]?time|login)\s+codes?`;
const CREDENTIAL = new RegExp(`\\b(${LABEL})\\b(.*?)(?=[.,;!?](?:\\s|$)|\\n|$)`, "giu");
const CREDENTIAL_NEXT = new RegExp(`\\b(${LABEL})\\b(\\s*[.,;:!?]\\s*)\\S*\\p{Nd}\\S*`, "giu");
const DIGIT_RUN = /[\p{L}+(]*\p{Nd}(?:[\s\p{P}\p{S}]*\p{Nd})+\)?/gu;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}<_/+=-]*/gu;
const digits = (text: string) => text.match(/\p{Nd}/gu)?.length ?? 0;

const random = (word: string) =>
  word.length >= 16 &&
  [/\p{Lu}/u, /\p{Ll}/u, /\p{Nd}/u, /[_+/=-]/].filter((kind) => kind.test(word)).length >= 3;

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
