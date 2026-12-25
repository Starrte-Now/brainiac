/** What is looked for in a file, and which of the places it is at is the one shown. */
export interface Find {
  readonly query: string;
  readonly at: number;
  /** How many places it's at, once the whole file is read. */
  readonly onFound: (places: number) => void;
}

interface Folded {
  readonly text: string;
  /** Where in the source each character of `text` begins, and where the last one ends. */
  readonly from: ReadonlyArray<number>;
}

// Compatibility forms of whole letters and digits only: 10² isn't 102.
const SAME_LETTER = /[\uFB00-\uFB06\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A]/;
const ACCENT = /[\u0300-\u036F]/g;
const TYPED: Readonly<Record<string, string>> = {
  "\u03C2": "\u03C3",
  "\u2010": "-",
  "\u2011": "-",
  "\u2018": "'",
  "\u2019": "'",
  "\u201A": "'",
  "\u201C": '"',
  "\u201D": '"',
  "\u201E": '"',
  "\u2212": "-",
};
const LETTER = /\p{L}/u;
// Chinese and Japanese have no spaces between words, so a line that ends in the middle of one says nothing.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** A letter as it's typed, without its case, accent or the shape a typesetter gave it. */
const typed = (character: string): string => {
  const letter = SAME_LETTER.test(character) ? character.normalize("NFKC") : character;
  const plain = letter.toLowerCase().normalize("NFD").replaceAll(ACCENT, "");
  return TYPED[plain] ?? plain;
};

/** A text as someone would type it: any space or line end is one space, and a word broken over two lines is whole. */
export function fold(source: string): Folded {
  let text = "";
  const from: Array<number> = [];
  const add = (said: string, at: number) => {
    text += said;
    for (let i = 0; i < said.length; i++) from.push(at);
  };
  for (let i = 0; i < source.length; i++) {
    const code = source.codePointAt(i) ?? 0;
    const character = String.fromCodePoint(code);
    if (/\s/.test(character)) {
      const space = /^\s+/.exec(source.slice(i, i + 256))?.[0] ?? character;
      const [before, after] = [source[i - 1] ?? "", source[i + space.length] ?? ""];
      const wraps = space.includes("\n");
      if (wraps && /[-\u2010]/.test(before) && LETTER.test(source[i - 2] ?? "") && LETTER.test(after)) {
        text = text.slice(0, -1);
        from.pop();
      } else if (!(wraps && UNSPACED.test(before) && UNSPACED.test(after)) && !text.endsWith(" "))
        add(" ", i);
      i += space.length - 1;
    } else {
      add(typed(character), i);
      i += character.length - 1;
    }
  }
  from.push(source.length);
  return { text, from };
}

/** Where `query` is in a folded text, one place after another. With `whole`, never inside a longer word or number. */
export function placesIn({ text }: Pick<Folded, "text">, query: string, whole = false): Array<number> {
  const needle = fold(query.trim()).text;
  if (needle === "") return [];
  const places: Array<number> = [];
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
    const end = at + needle.length;
    if (
      whole &&
      (/[\p{L}\p{N}.,]$/u.test(text.slice(0, at).slice(-2)) ||
        /^[.,]?[\p{L}\p{N}]/u.test(text.slice(end, end + 2)))
    )
      continue;
    places.push(at);
  }
  return places;
}

const LINE = new Set([
  "BR",
  "P",
  "LI",
  "TR",
  "TD",
  "TH",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "PRE",
  "BLOCKQUOTE",
]);

/** The places `query` is at in what an element shows. */
export function rangesIn(root: Element, query: string, whole = false): Array<Range> {
  const nodes: Array<{ readonly node: Text; readonly start: number }> = [];
  let source = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node instanceof Text) {
      nodes.push({ node, start: source.length });
      source += node.data;
    } else if (LINE.has(node.nodeName)) source += "\n";
  }
  const folded = fold(source);
  const size = fold(query.trim()).text.length;
  const point = (at: number) => {
    const found = nodes.findLast(({ node, start }) => start <= at && at <= start + node.length);
    return found && ([found.node, at - found.start] as const);
  };
  return placesIn(folded, query, whole).flatMap((place) => {
    const start = point(folded.from[place] ?? 0);
    // A place ends where the next character begins, or a line end after it would be lit too.
    const last = folded.from[place + size - 1] ?? 0;
    const end = point(last + String.fromCodePoint(source.codePointAt(last) ?? 32).length);
    if (!start || !end) return [];
    const range = document.createRange();
    range.setStart(...start);
    range.setEnd(...end);
    return [range];
  });
}
