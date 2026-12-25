import { constants, inflateRawSync } from "node:zlib";

import { SaxesParser } from "saxes";
import type { SaxesTagNS } from "saxes";

export interface WordText {
  /** What the document prints, a page at a time, as markdown: tables stay in rows, and notes follow their page. */
  readonly pages: ReadonlyArray<string>;
  /** Every word in the file, printed or not (comments, deleted text, properties, links): the checks' alone. */
  readonly all: string;
  /** The file holds something its pages don't say: a picture, an attached file, a comment, a change not yet accepted. */
  readonly more: boolean;
  /** Its photos, for OCR. */
  readonly pictures: ReadonlyArray<Uint8Array>;
}

const XML_MAX = 16 * 1024 * 1024;
const TEXT_MAX = 4 * 1024 * 1024;
/** What its photos may come to together: two files are read at once. */
const PICTURES_MAX = 20 * 1024 * 1024;
const PICTURES = 4;
const PARTS_MAX = 2048;
const DEPTH_MAX = 256;

interface Part {
  readonly name: string;
  readonly deflated: boolean;
  readonly data: Uint8Array;
  readonly size: number;
}

/**
 * A zip's parts, or undefined for one two readers could open differently. `odd` when bytes lie between them that no
 * part owns.
 */
function unzip(bytes: Uint8Array): { parts: Map<string, Part>; odd: boolean } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const names = new TextDecoder("utf-8");
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (
    end >= first &&
    (view.getUint32(end, true) !== 0x06054b50 || end + 22 + view.getUint16(end + 20, true) !== bytes.length)
  )
    end--;
  if (end < first) return undefined;
  const count = view.getUint16(end + 10, true);
  const start = view.getUint32(end + 16, true);
  if (count > PARTS_MAX || start + view.getUint32(end + 12, true) !== end) return undefined;
  const found: Array<Part & { at: number; from: number; described: boolean }> = [];
  let at = start;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || view.getUint32(at, true) !== 0x02014b50) return undefined;
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const from = view.getUint32(at + 42, true);
    const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    // Encrypted, or packed in a way Word never writes.
    if ((flags & 1) !== 0 || (method !== 0 && method !== 8)) return undefined;
    if (at > end || from + 30 > start || view.getUint32(from, true) !== 0x04034b50) return undefined;
    const localName = view.getUint16(from + 26, true);
    const data = from + 30 + localName + view.getUint16(from + 28, true);
    if (data + packed > start || view.getUint16(from + 8, true) !== method) return undefined;
    if (names.decode(bytes.subarray(from + 30, from + 30 + localName)) !== name) return undefined;
    found.push({
      name,
      deflated: method === 8,
      data: bytes.subarray(data, data + packed),
      size,
      from,
      at: data + packed,
      described: (flags & 8) !== 0,
    });
  }
  if (at !== end) return undefined;
  const parts = new Map<string, Part>();
  let odd = end + 22 !== bytes.length;
  let last = 0;
  let described = false;
  const gap = (next: number) => next !== last && !(described && [12, 16, 20, 24].includes(next - last));
  for (const part of found.toSorted((a, b) => a.from - b.from)) {
    if (part.from < last) return undefined;
    odd ||= gap(part.from);
    last = part.at;
    ({ described } = part);
    if (part.name.endsWith("/")) continue;
    // Word finds a part whatever the case of its name, so two that differ only in it are one file to some readers.
    const key = part.name.toLowerCase();
    if (parts.has(key) || key.startsWith("/") || key.includes("\\")) return undefined;
    parts.set(key, part);
  }
  return { parts, odd: odd || gap(start) };
}

function open(part: Part, max: number): Uint8Array | undefined {
  if (part.size > max) return undefined;
  if (!part.deflated) return part.data.length === part.size ? part.data : undefined;
  try {
    const opened = inflateRawSync(part.data, { maxOutputLength: part.size + 1 });
    return opened.length === part.size ? opened : undefined;
  } catch {
    return undefined;
  }
}

/** How a part begins, without opening the rest. */
function startOf(part: Part): Uint8Array {
  const start = part.data.subarray(0, 512);
  if (!part.deflated) return start;
  try {
    return inflateRawSync(start, { finishFlush: constants.Z_SYNC_FLUSH });
  } catch {
    return new Uint8Array();
  }
}

function xmlText(data: Uint8Array): string | undefined {
  const wide = data[0] === 0xff && data[1] === 0xfe ? "le" : data[0] === 0xfe && data[1] === 0xff ? "be" : "";
  try {
    const text = new TextDecoder(wide ? `utf-16${wide}` : "utf8", { fatal: true, ignoreBOM: false }).decode(
      data,
    );
    const named = /^<\?xml\s[^>]*?\bencoding\s*=\s*["']([^"']*)/.exec(text.slice(0, 256))?.[1];
    return named === undefined || (wide ? /^utf-16/i : /^(?:utf-8|us-ascii)$/i).test(named)
      ? text
      : undefined;
  } catch {
    return undefined;
  }
}

const WORDS: ReadonlySet<string> = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main",
]);
const MATH: ReadonlySet<string> = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/math",
  "http://purl.oclc.org/ooxml/officeDocument/math",
]);
// The roots of parts that draw: a chart, a diagram, ink. A theme's colours and fonts draw nothing.
const DRAWS = /\/drawingml\/(?!(?:2006\/)?main$)|\/office\/drawing\/|\/InkML$/;

const isWords = (tag: SaxesTagNS, name?: string) =>
  WORDS.has(tag.uri) && (name === undefined || tag.local === name);
const valueOf = (tag: SaxesTagNS, name: string) =>
  Object.values(tag.attributes).find((attribute) => attribute.local === name)?.value;
const isOn = (tag: SaxesTagNS) => !/^(?:0|false|off)$/.test(valueOf(tag, "val") ?? "");

interface Reads {
  readonly open?: (tag: SaxesTagNS) => void;
  readonly close?: (tag: SaxesTagNS) => void;
  readonly text?: (text: string) => void;
  readonly comment?: (text: string) => void;
}

/** Reads a part's XML, or throws where it is broken or declares its own entities, which nothing here expands. */
function parse(xml: string, reads: Reads): void {
  const parser = new SaxesParser({ xmlns: true });
  let depth = 0;
  parser.on("doctype", () => {
    throw new Error("A part of a Word file never declares a document type.");
  });
  parser.on("opentag", (tag) => {
    if (++depth > DEPTH_MAX) throw new Error("This part is nested too deeply.");
    reads.open?.(tag);
  });
  parser.on("closetag", (tag) => {
    depth--;
    reads.close?.(tag);
  });
  parser.on("text", (text) => reads.text?.(text));
  parser.on("cdata", (text) => reads.text?.(text));
  parser.on("comment", (text) => reads.comment?.(text));
  parser.write(xml).close();
}

function rootOf(xml: string): SaxesTagNS | undefined {
  let root: SaxesTagNS | undefined;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => {
    root ??= tag;
  });
  try {
    for (let at = 0; root === undefined && at < xml.length; at += 4096)
      parser.write(xml.slice(at, at + 4096));
  } catch {
    // Broken further on than its root: reading the whole part says so.
  }
  return root;
}

/**
 * All a part's words, for the checks: its text, and with `values` what its attributes say too. Values are kept apart,
 * so a label in one never makes a number of the next.
 */
function wordsOf(xml: string, values: boolean): string {
  let text = "";
  const said = new Set<string>();
  parse(xml, {
    open: (tag) => {
      // Where a drawing sits is a bare number, which belongs to no label before it.
      if (/drawing/i.test(tag.uri)) text += APART;
      if (!values) return;
      for (const { prefix, name, value } of Object.values(tag.attributes))
        if (prefix !== "xmlns" && name !== "xmlns" && value.length > 4 && !/^[\dA-F]{8}$/i.test(value))
          said.add(value);
    },
    // Word breaks a word across runs as it likes, so only a paragraph's end parts two of them.
    close: (tag) => {
      if (!WORDS.has(tag.uri) || tag.local === "p") text += "\n";
    },
    text: (more) => {
      text += more;
    },
    comment: (more) => said.add(more),
  });
  const lines = text.split("\n").map((line) => line.trim());
  const kept = lines.filter((line, i) => line !== "" && !(line === ";" && lines[i - 1] === ";"));
  return [kept.join("\n"), ...said].filter(Boolean).join(APART);
}
const APART = "\n;\n";

interface Styles {
  readonly headings: Map<string, number>;
  readonly hidden: Set<string>;
  /** Hidden text is the document's own default. */
  hides: boolean;
}

function readStyles(xml: string, styles: Styles): void {
  const parents = new Map<string, string>();
  let id: string | undefined;
  parse(xml, {
    open: (tag) => {
      if (!isWords(tag)) return;
      if (tag.local === "style") id = valueOf(tag, "styleId") ?? "";
      else if (tag.local === "vanish" && isOn(tag)) {
        if (id === undefined) styles.hides = true;
        else styles.hidden.add(id);
      } else if (id === undefined) return;
      else if (tag.local === "basedOn") parents.set(id, valueOf(tag, "val") ?? "");
      else if (tag.local === "name") {
        const level = /^(?:heading ([1-9])|title)$/i.exec(valueOf(tag, "val") ?? "");
        if (level) styles.headings.set(id, Number(level[1] ?? 1));
      } else if (tag.local === "outlineLvl" && !styles.headings.has(id)) {
        const level = Number(valueOf(tag, "val"));
        if (level < 9) styles.headings.set(id, level + 1);
      }
    },
    close: (tag) => {
      if (isWords(tag, "style")) id = undefined;
    },
  });
  for (const style of parents.keys()) {
    const seen = new Set<string>();
    for (
      let from: string | undefined = style;
      from !== undefined && !seen.has(from) && seen.size < DEPTH_MAX;
      from = parents.get(from)
    ) {
      seen.add(from);
      const level = styles.headings.get(from);
      if (level !== undefined && !styles.headings.has(style)) styles.headings.set(style, level);
      if (styles.hidden.has(from)) styles.hidden.add(style);
    }
  }
}

interface Link {
  readonly type: string;
  readonly target: string;
  readonly external: boolean;
}

function readLinks(xml: string): Map<string, Link> {
  const links = new Map<string, Link>();
  parse(xml, {
    open: (tag) => {
      if (tag.local !== "Relationship") return;
      links.set(valueOf(tag, "Id") ?? "", {
        type: (valueOf(tag, "Type") ?? "").split("/").at(-1) ?? "",
        target: valueOf(tag, "Target") ?? "",
        external: valueOf(tag, "TargetMode")?.toLowerCase() === "external",
      });
    },
  });
  return links;
}

/** The part a relationship in the folder `from` means, as `unzip` names it. */
function partAt(from: string, target: string): string {
  const path: Array<string> = target.startsWith("/") ? [] : from.split("/").filter(Boolean);
  for (const step of target.split("/"))
    if (step === "..") path.pop();
    else if (step !== "" && step !== ".") path.push(step);
  return path.join("/").toLowerCase();
}

interface Told {
  readonly pages: Array<string>;
  /** The headers and footers its sections use, by relationship. */
  readonly uses: Set<string>;
  /** Its notes by id, when the part holds footnotes or endnotes. */
  readonly notes: Map<string, string>;
  /** The notes it refers to, by id. */
  readonly cites: ReadonlySet<string>;
  readonly more: boolean;
}

interface Paragraph {
  text: string;
  heading: number;
  list: number | undefined;
  hidden: boolean;
  /** What its text boxes say, which follows it. */
  readonly after: Array<string>;
}
interface Cell {
  readonly lines: Array<string>;
  span: number;
  /** Covered by the cell above it, so nothing in it prints. */
  covered: boolean;
}
type Row = Array<{ readonly lines: ReadonlyArray<string>; readonly span: number }>;

const CELL_LINES = 5;
const CELLS_MAX = 100_000;

/** A table as rows, or, for one that only lays a page out, what its cells say one after another. */
function tableText(rows: ReadonlyArray<Row>): Array<string> {
  const columns = Math.max(0, ...rows.map((row) => row.reduce((sum, { span }) => sum + span, 0)));
  const laysOut = rows.some((row) =>
    row.some(({ lines }) => lines.length > CELL_LINES || lines.some((line) => /^(?:#+ |\|)/.test(line))),
  );
  if (columns < 2 || columns * rows.length > CELLS_MAX || laysOut)
    return rows.flatMap((row) => row.flatMap(({ lines }) => lines));
  const written = rows.map((row) => {
    const cells = row.flatMap(({ lines, span }) => [
      lines
        .join("<br>")
        .replaceAll("|", String.raw`\|`)
        .replaceAll("\n", "<br>"),
      ...Array.from({ length: span - 1 }, () => ""),
    ]);
    return `| ${Array.from({ length: columns }, (_, i) => cells[i] ?? "").join(" | ")} |`;
  });
  return [[written[0], `|${" --- |".repeat(columns)}`, ...written.slice(1)].join("\n")];
}

/** What Wingdings draws at the numbers people use it for: contact details, bullets and boxes to tick. */
const WINGDINGS: ReadonlyMap<number, string> = new Map([
  [0x28, "\u260E"],
  [0x2a, "\u2709"],
  [0x6c, "\u25CF"],
  [0x6e, "\u25A0"],
  [0x6f, "\u25A1"],
  [0xa7, "\u25AA"],
  [0xa8, "\u25FB"],
  [0xd8, "\u27A2"],
  [0xfb, "\u2717"],
  [0xfc, "\u2713"],
  [0xfd, "\u2612"],
  [0xfe, "\u2611"],
]);

/** The longest paragraph whose links are told, and the longest address. */
const LINKED_MAX = 32 * 1024;
const ADDRESS_MAX = 2048;

const ESCAPE: Readonly<Record<string, string>> = { sup: "^", sub: "_", den: "/" };

/** Reads a part that holds paragraphs: the document, a header or footer, its notes. */
function tell(
  xml: string,
  styles: Styles,
  links: ReadonlyMap<string, Link>,
  notes: ReadonlyMap<string, string>,
): Told {
  const pages: Array<string> = [];
  const uses = new Set<string>();
  const own = new Map<string, string>();
  let more = styles.hides;

  const stack: Array<string> = [];
  // How many open elements keep their text from printing, and how many hold formatting a change replaced.
  let unprinted = 0;
  let replaced = 0;
  // The same thing is told twice, for old and new readers: only the first telling is read.
  let retold = 0;
  let paragraph: Paragraph | undefined;
  const paragraphs: Array<Paragraph | undefined> = [];
  let run: { hidden: boolean; raised: boolean } | undefined;
  const runs: Array<typeof run> = [];
  let lines: Array<string> = [];
  const containers: Array<Array<string>> = [];
  const tables: Array<Array<Row>> = [];
  let cell: Cell | undefined;
  const cells: Array<Cell | undefined> = [];
  const anchors: Array<{ readonly from: number; readonly target: string } | undefined> = [];
  const tellings: Array<number> = [];
  let cited: Array<string> = [];
  const seen = new Set<string>();
  let note = "";
  let length = 0;
  // The page ends since the paragraph or table being read began, and which cell of a row they were counted in.
  let ends = 0;
  let counted: number | undefined;

  const parent = (above = 1) => stack[stack.length - above];
  const say = (text: string) => {
    if (retold > 0) return;
    if (paragraph && unprinted === 0 && !paragraph.hidden && !run?.hidden) paragraph.text += text;
    else if (text.trim() !== "") more = true;
  };
  const turn = () => {
    // A table told whole on the page it starts on leaves the others it covers blank, so later pages keep their number.
    const covered = Math.max(0, ends - 1);
    ends = 0;
    if (lines.length === 0) return;
    pages.push([...lines, ...cited].join("\n\n"), ...Array.from({ length: covered }, () => ""));
    lines = [];
    cited = [];
  };
  // A page ends only between two of the document's own paragraphs, so a table stays whole.
  const endPage = () => {
    const table = tables.at(-1);
    if (table) {
      // Each cell of a row that runs over a page says so.
      const column = table.at(-1)?.length ?? 0;
      counted ??= column;
      if (counted === column) ends++;
    } else if (containers.length > 0) return;
    else if ((paragraph?.text ?? "").trim() === "") turn();
    else ends = 1;
  };

  parse(xml, {
    open: (tag) => {
      const { local } = tag;
      if (replaced > 0 || (isWords(tag) && local.endsWith("Change"))) replaced++;
      stack.push(local);
      if (replaced > 0) return;
      if (MATH.has(tag.uri)) {
        if (ESCAPE[local]) say(ESCAPE[local]);
        return;
      }
      if (local === "AlternateContent") tellings.push(0);
      else if (local === "Choice" || local === "Fallback") {
        const told = (tellings.pop() ?? 0) + 1;
        tellings.push(told);
        if (told > 1) retold++;
      } else if (local === "textpath") say(` ${valueOf(tag, "string") ?? ""} `);
      if (!isWords(tag)) return;
      switch (local) {
        case "p":
          paragraphs.push(paragraph);
          runs.push(run);
          run = undefined;
          paragraph = { text: "", heading: 0, list: undefined, hidden: styles.hides, after: [] };
          break;
        case "pStyle":
          if (paragraph) {
            const style = valueOf(tag, "val") ?? "";
            paragraph.heading = styles.headings.get(style) ?? 0;
            paragraph.hidden ||= styles.hidden.has(style);
          }
          break;
        case "outlineLvl":
          if (paragraph) paragraph.heading = (Number(valueOf(tag, "val")) + 1) % 10;
          break;
        case "ilvl":
          if (paragraph) paragraph.list = Math.min(8, Number(valueOf(tag, "val")) || 0);
          break;
        case "numId":
          if (paragraph) paragraph.list = valueOf(tag, "val") === "0" ? undefined : (paragraph.list ?? 0);
          break;
        case "pageBreakBefore":
          if (isOn(tag)) endPage();
          break;
        case "r":
          runs.push(run);
          run = { hidden: false, raised: false };
          break;
        case "rStyle":
          if (run && styles.hidden.has(valueOf(tag, "val") ?? "")) run.hidden = true;
          break;
        case "vanish":
          // In a paragraph's own properties it hides only the paragraph's mark.
          if (run && parent(3) === "r") run.hidden = isOn(tag);
          break;
        case "vertAlign":
          if (run && parent(3) === "r") run.raised = valueOf(tag, "val") === "superscript";
          break;
        case "del":
        case "moveFrom":
          more = true;
          unprinted++;
          break;
        case "ins":
        case "moveTo":
        case "cellIns":
        case "cellDel":
        case "cellMerge":
        case "altChunk":
        case "subDoc":
          more = true;
          break;
        case "tab":
        case "ptab":
          if (parent(2) === "r") say("\t");
          break;
        case "br":
          if (valueOf(tag, "type") === "page") endPage();
          else say("\n");
          break;
        case "cr":
          say("\n");
          break;
        case "lastRenderedPageBreak":
          endPage();
          break;
        case "noBreakHyphen":
          say("-");
          break;
        case "sym": {
          const known = /^wingdings$/i.test(valueOf(tag, "font") ?? "")
            ? WINGDINGS.get(Number.parseInt(valueOf(tag, "char") ?? "", 16) & 0xff)
            : undefined;
          // Any other character of a symbol font can't be told from its number: the reader sees that something is there.
          if (known === undefined) more = true;
          say(known ?? "\uFFFD");
          break;
        }
        case "footnoteReference":
        case "endnoteReference": {
          const id = `${local.slice(0, -"Reference".length)} ${valueOf(tag, "id")}`;
          const says = notes.get(id);
          if (says === undefined || retold > 0 || unprinted > 0) break;
          const mark = `[^${id.startsWith("end") ? "e" : ""}${id.split(" ")[1]}]`;
          say(mark);
          if (!seen.has(id)) cited.push(`${mark}: ${says}`);
          seen.add(id);
          break;
        }
        case "hyperlink": {
          const link = links.get(valueOf(tag, "id") ?? "");
          anchors.push(
            paragraph &&
              link?.external &&
              link.target.length <= ADDRESS_MAX &&
              /^(?:https?:|mailto:)/i.test(link.target)
              ? { from: paragraph.text.length, target: link.target }
              : undefined,
          );
          break;
        }
        case "headerReference":
        case "footerReference":
          uses.add(valueOf(tag, "id") ?? "");
          break;
        case "txbxContent":
        case "footnote":
        case "endnote":
          containers.push(lines);
          lines = [];
          cells.push(cell);
          cell = undefined;
          if (local !== "txbxContent") note = `${local} ${valueOf(tag, "id")}`;
          break;
        case "tbl":
          tables.push([]);
          break;
        case "tr":
          tables.at(-1)?.push([]);
          counted = undefined;
          break;
        case "tc":
          containers.push(lines);
          lines = [];
          cells.push(cell);
          cell = { lines, span: 1, covered: false };
          break;
        case "gridSpan":
          if (cell) cell.span = Math.min(63, Math.max(1, Number(valueOf(tag, "val")) || 1));
          break;
        case "vMerge":
          if (cell) cell.covered = valueOf(tag, "val") !== "restart";
          break;
        default:
      }
    },
    text: (text) => {
      if (replaced > 0) return;
      const name = parent();
      if (name === "t") say(run?.raised && /^\s*[-+\u2212]?\d/.test(text) ? `^${text}` : text);
      else if (name === "delText" && text.trim() !== "") more = true;
    },
    close: (tag) => {
      stack.pop();
      if (replaced > 0) {
        replaced--;
        return;
      }
      const { local } = tag;
      if (local === "AlternateContent") tellings.pop();
      else if ((local === "Choice" || local === "Fallback") && (tellings.at(-1) ?? 0) > 1) retold--;
      if (!isWords(tag)) return;
      switch (local) {
        case "p": {
          const done = paragraph;
          paragraph = paragraphs.pop();
          run = runs.pop();
          if (!done) break;
          const text = done.text.trim();
          length += text.length;
          if (length > TEXT_MAX) throw new Error("This part says more than Kipi reads.");
          if (text !== "") {
            const lead = done.heading
              ? `${"#".repeat(Math.min(6, done.heading))} `
              : done.list === undefined
                ? ""
                : `${"  ".repeat(done.list)}- `;
            lines.push(lead + (done.heading ? text.replaceAll("\n", " ") : text));
          }
          lines.push(...done.after);
          if (ends > 0 && containers.length === 0) turn();
          break;
        }
        case "r":
          run = runs.pop();
          break;
        case "del":
        case "moveFrom":
          unprinted--;
          break;
        case "hyperlink": {
          const anchor = anchors.pop();
          if (!anchor || !paragraph || paragraph.text.length > LINKED_MAX) break;
          const text = paragraph.text.slice(anchor.from);
          if (text.trim() === "" || /[\n[\]]/.test(text) || anchor.target.replace(/^mailto:/i, "") === text)
            break;
          paragraph.text = `${paragraph.text.slice(0, anchor.from)}[${text}](${anchor.target})`;
          break;
        }
        case "txbxContent": {
          const said = lines;
          lines = containers.pop() ?? [];
          cell = cells.pop();
          if (paragraph) paragraph.after.push(...said);
          else lines.push(...said);
          break;
        }
        case "footnote":
        case "endnote":
          own.set(note, lines.join(" "));
          lines = containers.pop() ?? [];
          cell = cells.pop();
          break;
        case "tc": {
          const done = cell;
          lines = containers.pop() ?? [];
          cell = cells.pop();
          if (!done) break;
          if (done.covered && done.lines.length > 0) more = true;
          tables
            .at(-1)
            ?.at(-1)
            ?.push({ lines: done.covered ? [] : done.lines, span: done.span });
          break;
        }
        case "tbl":
          lines.push(...tableText((tables.pop() ?? []).filter((row) => row.some((c) => c.lines.length > 0))));
          if (ends > 0 && containers.length === 0 && tables.length === 0) turn();
          break;
        default:
      }
    },
  });
  turn();
  while (pages.at(-1) === "") pages.pop();
  return { pages, uses, notes: own, cites: seen, more };
}

const lengthOf = (word: WordText) => word.pages.reduce((sum, page) => sum + page.length, word.all.length);

/**
 * A Word file's words, or undefined for one that isn't whole. Every part is read: what prints goes to `pages`, all of
 * it to the checks, and whatever is left (a picture, an attached file, a macro) counts as `more`.
 */
export function readWord(bytes: Uint8Array): WordText | undefined {
  try {
    const word = readParts(bytes);
    return word && lengthOf(word) <= TEXT_MAX ? word : undefined;
  } catch {
    return undefined;
  }
}

function readParts(bytes: Uint8Array): WordText | undefined {
  const zip = unzip(bytes);
  if (!zip) return undefined;
  let more = zip.odd;
  let budget = XML_MAX;
  const texts = new Map<string, { readonly xml: string; readonly root: SaxesTagNS }>();
  const others: Array<readonly [name: string, part: Part]> = [];
  for (const [name, part] of zip.parts) {
    if (/\.(?:xml|rels|vml)$/.test(name)) {
      const data = open(part, budget);
      const xml = data && xmlText(data);
      const root = xml === undefined ? undefined : rootOf(xml);
      if (data === undefined || xml === undefined || root === undefined) return undefined;
      budget -= data.length;
      texts.set(name, { xml, root });
    } else others.push([name, part]);
  }
  const linksOf = (name: string) => {
    const cut = name.lastIndexOf("/") + 1;
    const xml = texts.get(`${name.slice(0, cut)}_rels/${name.slice(cut)}.rels`)?.xml;
    return xml === undefined ? new Map<string, Link>() : readLinks(xml);
  };
  const fonts = new Set<string>();
  const shown = new Set<string>();
  for (const name of texts.keys()) {
    const owner = /^(.*?)_rels\/[^/]*\.rels$/.exec(name);
    if (!owner) continue;
    for (const { type, target, external } of readLinks(texts.get(name)?.xml ?? "").values()) {
      if (external) more ||= !SEEN_LINKS.has(type);
      else (type === "font" ? fonts : shown).add(partAt(owner[1] ?? "", target));
    }
  }
  const pictures: Array<Uint8Array> = [];
  let room = PICTURES_MAX;
  for (const [name, part] of others) {
    const start = startOf(part);
    if (fonts.has(name) && !shown.has(name) && isFont(start)) continue;
    more = true;
    if (pictures.length === PICTURES || !isPhoto(start)) continue;
    const picture = open(part, room);
    if (!picture) continue;
    room -= picture.length;
    // A copy, not a view: RPC sends a view's whole buffer.
    pictures.push(new Uint8Array(picture));
  }
  const main = [...linksOf("").values()].find(({ type }) => type === "officeDocument");
  const at = main && partAt("", main.target);
  const body = at === undefined ? undefined : texts.get(at);
  if (at === undefined || !body || !isWords(body.root, "document")) return undefined;

  const styles: Styles = { headings: new Map(), hidden: new Set(), hides: false };
  const notes = new Map<string, string>();
  for (const { xml, root } of texts.values()) if (isWords(root, "styles")) readStyles(xml, styles);
  for (const [name, { xml, root }] of texts)
    if (isWords(root, "footnotes") || isWords(root, "endnotes")) {
      const told = tell(xml, styles, linksOf(name), new Map());
      more ||= told.more;
      for (const [id, note] of told.notes) if (note !== "") notes.set(id, note);
    }

  const links = linksOf(at);
  const told = tell(body.xml, styles, links, notes);
  more ||= told.more || [...notes.keys()].some((id) => !told.cites.has(id));
  const edges: Record<"hdr" | "ftr", Set<string>> = { hdr: new Set(), ftr: new Set() };
  const folder = at.slice(0, at.lastIndexOf("/") + 1);
  const used = new Set([...told.uses].map((id) => partAt(folder, links.get(id)?.target ?? "")));
  const all: Array<string> = [];
  for (const [name, { xml, root }] of texts) {
    const words = wordsOf(xml, !(isWords(root) && QUIET.has(root.local)));
    all.push(words);
    if (DRAWS.test(root.uri) || (isWords(root, "document") && name !== at)) more = true;
    else if (isWords(root, "comments")) more ||= /[\p{L}\p{N}]/u.test(wordsOf(xml, false));
    else if (isWords(root, "hdr") || isWords(root, "ftr")) {
      const edge = tell(xml, styles, linksOf(name), notes);
      more ||= edge.more || (!used.has(name) && edge.pages.length > 0);
      if (used.has(name))
        for (const page of edge.pages) edges[root.local === "hdr" ? "hdr" : "ftr"].add(page);
    }
  }
  const pages = told.pages.length > 0 ? told.pages : [""];
  // What every page repeats is told once: a CV's header often holds its owner's name and address.
  const [first = "", ...rest] = pages;
  const whole = [[...edges.hdr, first, ...edges.ftr].filter(Boolean).join("\n\n"), ...rest];
  return { pages: whole, all: all.filter(Boolean).join(APART), more, pictures };
}

/** Parts whose attributes only name fonts, colours and sizes. */
const QUIET: ReadonlySet<string> = new Set(["styles", "fonts", "webSettings"]);
/** Links out of the file that hold nothing it shows: a web address, and the template it was made from. */
const SEEN_LINKS: ReadonlySet<string> = new Set(["hyperlink", "attachedTemplate"]);

/**
 * Whether this begins as a font does: with a list of its tables, by name. The third is read, as Word
 * scrambles the first 32 bytes of a font it embeds.
 */
const isFont = (start: Uint8Array) =>
  [44, 60, 76].every((at) => FONT_TABLES.has(String.fromCharCode(...start.subarray(at, at + 4))));
const FONT_TABLES: ReadonlySet<string> = new Set(
  "BASE,CFF ,CFF2,COLR,CPAL,DSIG,EBDT,EBLC,EBSC,FFTM,GDEF,GPOS,GSUB,HVAR,JSTF,LTSH,MATH,MERG,MVAR,OS/2,PCLT,STAT,TSIV,VDMX,VORG,Zapf,avar,cmap,cvt ,feat,fpgm,fvar,gasp,glyf,gvar,hdmx,head,hhea,hmtx,kern,loca,maxp,meta,name,post,prep,vhea,vmtx".split(
    ",",
  ),
);
const isPhoto = (data: Uint8Array) =>
  (data[0] === 0xff && data[1] === 0xd8) || (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e);
