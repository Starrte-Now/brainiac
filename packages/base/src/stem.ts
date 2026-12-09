// FTS5's `porter` stemmer (SQLite's fts5_tokenize.c), so the words search matches in SQL can be found again in a
// note's current text: which section holds them now, and where a snippet starts. It must cut exactly as SQLite does,
// so it works on UTF-8 bytes as that code does, and the engine suite compares the two word for word.
const code = (letter: string) => letter.charCodeAt(0);
const [A, B, E, I, L, N, O] = [code("a"), code("b"), code("e"), code("i"), code("l"), code("n"), code("o")];
const [S, T, U, W, X, Y, Z] = [code("s"), code("t"), code("u"), code("w"), code("x"), code("y"), code("z")];

const isVowel = (c: number | undefined, yIsVowel: boolean) =>
  c === A || c === E || c === I || c === O || c === U || (yIsVowel && c === Y);

/** Past the first vowel-then-consonant of `buf[from, to)`, or 0 when it has none: one unit of Porter's measure. */
function gobble(buf: Uint8Array, from: number, to: number, afterConsonant: boolean): number {
  let consonant = afterConsonant;
  let i = from;
  for (; i < to; i++) {
    consonant = !isVowel(buf[i], consonant);
    if (!consonant) break;
  }
  for (i++; i < to; i++) {
    consonant = !isVowel(buf[i], consonant);
    if (consonant) return i + 1;
  }
  return 0;
}

/** Whether the first `n` bytes have a second unit of measure; `undefined` when they haven't a first. */
function second(buf: Uint8Array, n: number): boolean | undefined {
  const first = gobble(buf, 0, n, false);
  return first === 0 ? undefined : gobble(buf, first, n, true) !== 0;
}
const measured = (buf: Uint8Array, n: number) => second(buf, n) !== undefined;
const measuredTwice = (buf: Uint8Array, n: number) => second(buf, n) === true;
const measuredOnce = (buf: Uint8Array, n: number) => second(buf, n) === false;

/** Ends consonant, vowel, consonant, the last not w, x or y ("hop", not "how"). */
function endsShort(buf: Uint8Array, n: number): boolean {
  const last = buf[n - 1];
  if (last === W || last === X || last === Y) return false;
  let ending = 0;
  let consonant = false;
  for (let i = 0; i < n; i++) {
    consonant = !isVowel(buf[i], consonant);
    ending = ((ending << 1) | (consonant ? 1 : 0)) & 0b111;
  }
  return ending === 0b101;
}

function hasVowel(buf: Uint8Array, n: number): boolean {
  for (let i = 0; i < n; i++) if (isVowel(buf[i], i > 0)) return true;
  return false;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type Rule = readonly [suffix: Uint8Array, becomes: Uint8Array];
const rules = (list: string) =>
  list.split(" ").map((rule): Rule => {
    const [suffix = "", becomes = ""] = rule.split(">");
    return [encoder.encode(suffix), encoder.encode(becomes)];
  });
// In SQLite's order: where two suffixes of a step share their letter before last, the earlier is tried first.
const STEP_2 = rules(
  "ational>ate tional>tion enci>ence anci>ance izer>ize logi>log bli>ble alli>al entli>ent eli>e ousli>ous " +
    "ization>ize ation>ate ator>ate alism>al iveness>ive fulness>ful ousness>ous aliti>al iviti>ive biliti>ble",
);
const STEP_3 = rules("ical>ic ness> icate>ic iciti>ic ful> ative> alize>al");
const STEP_4 = rules(
  "al> ance> ence> er> ic> able> ible> ant> ement> ment> ent> ion> ou> ism> ate> iti> ous> ive> ize>",
);
const [ED, EED, ING] = rules("ed> eed> ing>").map(([suffix]) => suffix);
const isIon = (suffix: Uint8Array) =>
  suffix.length === 3 && suffix[0] === I && suffix[1] === O && suffix[2] === N;

/** Whether the first `n` bytes end with `suffix`, with something before it. */
function ends(buf: Uint8Array, n: number, suffix: Uint8Array | undefined): suffix is Uint8Array {
  if (!suffix || n <= suffix.length) return false;
  for (let i = 0; i < suffix.length; i++) if (buf[n - suffix.length + i] !== suffix[i]) return false;
  return true;
}

/**
 * One step: the first rule whose suffix the word ends with decides. It applies if what is left before the suffix
 * passes `allowed`, and no later rule is tried instead. Returns the word's new length.
 */
function step(
  buf: Uint8Array,
  n: number,
  table: ReadonlyArray<Rule>,
  allowed: (rest: number, suffix: Uint8Array) => boolean,
): number {
  for (const [suffix, becomes] of table) {
    if (!ends(buf, n, suffix)) continue;
    const rest = n - suffix.length;
    if (!allowed(rest, suffix)) return n;
    buf.set(becomes, rest);
    return rest + becomes.length;
  }
  return n;
}

/**
 * A word as FTS5's `porter` tokenizer stores and matches it: "courses" and "course" are both `cours`. It expects the
 * word as `unicode61` hands it over (lower case, diacritics off). Like SQLite it leaves a word under 3 bytes or over
 * 64 alone, and only ever cuts English endings, so a word of another script comes back as it went in.
 */
export function stem(word: string): string {
  const bytes = encoder.encode(word);
  if (bytes.length < 3 || bytes.length > 64) return word;
  // One byte of room: a step can add an "e".
  const buf = new Uint8Array(bytes.length + 1);
  buf.set(bytes);
  let n = bytes.length;
  // 1a: plurals.
  if (buf[n - 1] === S) {
    if (buf[n - 2] === E) {
      n -= (n > 4 && buf[n - 4] === S && buf[n - 3] === S) || (n > 3 && buf[n - 3] === I) ? 2 : 1;
    } else if (buf[n - 2] !== S) n -= 1;
  }
  // 1b: -eed, -ed and -ing, then a tidy-up of what cutting -ed or -ing left.
  let cut = false;
  if (ends(buf, n, EED)) {
    if (measured(buf, n - 3)) n -= 1;
  } else if (ends(buf, n, ED)) {
    if (hasVowel(buf, n - 2)) [n, cut] = [n - 2, true];
  } else if (ends(buf, n, ING)) {
    if (hasVowel(buf, n - 3)) [n, cut] = [n - 3, true];
  }
  if (cut) {
    const [before, last] = [buf[n - 2], buf[n - 1]];
    if (
      n > 2 &&
      ((before === A && last === T) || (before === B && last === L) || (before === I && last === Z))
    )
      buf[n++] = E;
    else if (!isVowel(last, false) && last !== L && last !== S && last !== Z && last === before) n--;
    else if (measuredOnce(buf, n) && endsShort(buf, n)) buf[n++] = E;
  }
  // 1c: a final y after a vowel becomes i.
  if (buf[n - 1] === Y && hasVowel(buf, n - 1)) buf[n - 1] = I;
  n = step(buf, n, STEP_2, (rest) => measured(buf, rest));
  n = step(buf, n, STEP_3, (rest) => measured(buf, rest));
  // -ion goes only after s or t.
  n = step(
    buf,
    n,
    STEP_4,
    (rest, suffix) =>
      measuredTwice(buf, rest) && (!isIon(suffix) || buf[rest - 1] === S || buf[rest - 1] === T),
  );
  // 5: a final e, and one l of a final ll.
  if (buf[n - 1] === E && (measuredTwice(buf, n - 1) || (measuredOnce(buf, n - 1) && !endsShort(buf, n - 1))))
    n--;
  if (n > 1 && buf[n - 1] === L && buf[n - 2] === L && measuredTwice(buf, n - 1)) n--;
  return decoder.decode(buf.subarray(0, n));
}
