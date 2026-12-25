import { foldText, placesIn } from "@kipi/core";

/** What is looked for in a file, and which of the places it is at is the one shown. */
export interface Find {
  readonly query: string;
  readonly at: number;
  /** The page to begin at, when someone comes from a place on it. */
  readonly page?: number | undefined;
  /** How many places it's at, once the whole file is read, and which of them is the first from `page` on. */
  readonly onFound: (places: number, first: number) => void;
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
  const folded = foldText(source);
  const size = foldText(query.trim()).text.length;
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
