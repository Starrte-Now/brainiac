// A file's text by page, for the vault's checks and for search. Extraction is Workers AI `toMarkdown` for a PDF's
// text layer, in the jobs consumer, and OCR (apps/ocr) for photos and a PDF's JPEG images, whose text only the
// checks and the MRZ parse read; what they return, and whether it can be all the file says, is judged here.
import { constants as zlibConstants, inflateSync } from "node:zlib";

/**
 * Which extraction produced a file's checks. A file at a lower version is extracted again (`reindex`); bump it
 * when extraction reads more than it did (OCR for scans, say), so files it couldn't read get another look, and
 * when `pdfHidesText` or `needsReading` gets stricter, so files they cleared are judged again.
 */
export const PIPELINE = 3;

/** A MIME type without its parameters, lower case: `text/plain; charset=utf-8` is `text/plain`. */
export const mediaType = (mime: string) => mime.split(";")[0]?.trim().toLowerCase() ?? "";

/** Photos and scans OCR reads (through Cloudflare Images, which decodes each of these). */
const IMAGES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/avif",
]);

/**
 * Whether OCR reads a type: a photo or a scan. Its text goes to the checks and the MRZ parse, so what they find
 * keeps it in the vault, but it never counts as all the image says: OCR vouches only for text it can lay out, and
 * a tilted, faint or blurred corner beside it goes unseen. So a photo is never cleared by the checks.
 */
export const isImage = (mime: string) => IMAGES.has(mediaType(mime));

/** Whether a `file` job extracts a type's text: a PDF (its text layer, and OCR of its JPEGs) or a photo. */
export const extracts = (mime: string) => mediaType(mime) === "application/pdf" || isImage(mime);

/**
 * A PDF's pages from `toMarkdown`'s output (`## Contents`, then `### Page 1`, `### Page 2`, ...), or `undefined`
 * when it isn't in that shape, which the checks must treat as unread. A page that prints `### Page 3` itself
 * only moves text between pages, so every byte still reaches the checks.
 */
export function splitPages(markdown: string): Array<string> | undefined {
  const contents = markdown.indexOf("\n## Contents\n");
  if (contents === -1) return undefined;
  const pages: Array<string> = [];
  let rest = markdown.slice(contents + "\n## Contents\n".length);
  for (let n = 1; ; n++) {
    const marker = `### Page ${n}\n`;
    if (!rest.startsWith(marker)) return pages.length > 0 && rest.trim() === "" ? pages : undefined;
    rest = rest.slice(marker.length);
    const next = rest.indexOf(`\n### Page ${n + 1}\n`);
    pages.push(next === -1 ? rest : rest.slice(0, next));
    rest = next === -1 ? "" : rest.slice(next + 1);
  }
}

/**
 * Whether a page's text can't be trusted as all it says: garbled text (replacement characters, or mostly symbols),
 * or a table with no numbers in it. The checks never clear a file with such a page, since what they didn't read
 * may print a secret. A page with no text at all is blank unless something on it draws (a scan is an image, which
 * `pdfHidesText` finds), so it counts as read.
 */
export function needsReading(page: string): boolean {
  const ink = page.replaceAll(/\s+/g, "");
  if (ink.includes("\uFFFD")) return true;
  // Vowel signs and viramas (Bangla, Hindi) and Arabic's vowel marks are part of words; an empty page has none.
  const words = ink.match(/[\p{L}\p{M}\p{N}]/gu)?.length ?? 0;
  if (ink.length > 0 && words / ink.length < 0.5) return true;
  const table = page.split("\n").filter((line) => line.trimStart().startsWith("|"));
  return table.length >= 2 && !table.some((line) => /\p{N}/u.test(line));
}

// What a PDF's names may say without letting it pass: a `/Subtype` outside these (an image, a Type3 font, any
// annotation but a link or its popup) can show text the text layer doesn't hold.
const SHOWN = new Set([
  "Link",
  "Popup",
  "Form",
  "XML",
  "Type1",
  "MMType1",
  "TrueType",
  "Type0",
  "CIDFontType0",
  "CIDFontType2",
  "Type1C",
  "CIDFontType0C",
  "OpenType",
]);
// Attached files, forms, appearance streams, encryption, and every filter but Flate: a stream under one of those
// can't be opened here. A filter is always named somewhere in the file or in one of its streams.
const HIDING = new Set([
  "EmbeddedFile",
  "EmbeddedFiles",
  "AcroForm",
  "AP",
  "Encrypt",
  "Crypt",
  "LZWDecode",
  "LZW",
  "RunLengthDecode",
  "RL",
  "ASCII85Decode",
  "A85",
  "ASCIIHexDecode",
  "AHx",
  "DCTDecode",
  "DCT",
  "JPXDecode",
  "JBIG2Decode",
  "CCITTFaxDecode",
  "CCF",
]);
// What all of a PDF's streams may inflate to, together, before it counts as hiding text: well under the Worker's
// memory, since each inflated stream is held as bytes and as text while it is judged.
const INFLATED_MAX = 16 * 1024 * 1024;

// Latin-1 keeps one character per byte, so offsets in the text are offsets in the bytes. No copy of the bytes.
const latin1 = (data: Uint8Array) =>
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("latin1");

/**
 * `#xx` in a name is the byte it escapes: `/Im#61ge` is `/Image`. One that escapes whitespace or a delimiter stays as
 * written, since a reader keeps that byte inside the name: an attachment's `/application#2Fpdf` is one name, not two.
 */
const unescaped = (text: string): string => {
  if (!text.includes("#")) return text;
  // One pass over the bytes, written in place: a piece a match would cost millions of strings on a text of escapes.
  const bytes = Buffer.from(text, "latin1");
  let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    const high = hexValue(bytes[i + 1]);
    const low = hexValue(bytes[i + 2]);
    const byte = high * 16 + low;
    if (bytes[i] === 0x23 && high >= 0 && low >= 0 && !EDGE_BYTES.has(byte)) {
      bytes[n++] = byte;
      i += 2;
    } else bytes[n++] = bytes[i] ?? 0;
  }
  return bytes.toString("latin1", 0, n);
};

// PDF's whitespace and delimiters, as bytes.
const EDGE_BYTES: ReadonlySet<number> = new Set(Buffer.from("\0\t\n\f\r ()<>[]{}/%", "latin1"));

/** A hex digit's value, or -1. */
function hexValue(byte: number | undefined): number {
  if (byte === undefined) return -1;
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x37;
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x57;
  return -1;
}

// PDF's own whitespace and delimiters: they end a token (NUL is whitespace there, unlike `\s`).
const TOKEN_EDGE = String.raw`[\x00\t\n\f\r ()<>[\]{}/%]`;
// Anything but those, as one plain class: a lookahead per character recurses, and a token of millions overflows.
const TOKEN_CHAR = String.raw`[^\x00\t\n\f\r ()<>[\]{}/%]`;
// An inline image: the `BI` operator, then `ID` anywhere after it. Readers split `8BI` and `8ID` after the number
// and take `ID` straight before the image data, so only a letter before either keeps it a word, and only a
// regular character after `BI`. Matched without backtracking, so no file is slow to check.
const BI = new RegExp(`(?<![A-Za-z])BI(?=$|${TOKEN_EDGE})`);
const ID = /(?<![A-Za-z])ID/;
// A name runs to the next whitespace or delimiter; a subtype's value is the name after it, if one is.
const NAME = new RegExp(`/(${TOKEN_CHAR}+)`, "g");
const SUBTYPE = new RegExp(
  `/Subtype(?=$|${TOKEN_EDGE})[\\x00\\t\\n\\f\\r ]*(?:/((?:(?!${TOKEN_EDGE}).)+))?`,
  "gs",
);

const inlineImage = (text: string) => {
  const at = BI.exec(text)?.index;
  return at !== undefined && ID.test(text.slice(at + 2));
};

/** What `lex` makes of PDF text: its syntax, with what a page prints blanked out, and where its streams are. */
interface Lexed {
  /** Literal strings, hex strings and comments blanked out, and stream data left out. */
  readonly syntax: string;
  /**
   * Each stream's data, as offsets into the text, where its `stream` keyword is, and whether its data holds an object
   * header outside its own strings (`objectInData`), which a reader reaching objects by offset may read there.
   */
  readonly streams: ReadonlyArray<readonly [start: number, end: number, keyword: number, objects: boolean]>;
  /** `%%EOF` markers: one per revision (two in a linearized file). */
  readonly eofs: number;
  /**
   * A stream it can't account for: a `stream` keyword whose data can't be found (no line break after it, or no
   * `endstream`), or an `endstream` that closed no stream it found, as when a string a writer left unclosed (a
   * Windows path's last backslash escaping its parenthesis) runs on over the streams after it.
   */
  readonly lost: boolean;
  /**
   * A string still open at the end of the text, which a valid PDF never is: it ran on over whatever came after it
   * (a form field's dictionary, say), so that was never read.
   */
  readonly unclosed: boolean;
  /**
   * An object header inside a comment, or a string that holds something for it to draw (`objectIn`), both of which
   * this skips (a stream's data says so in `streams`): a reader that reaches objects by offset may read one there that this never accounts for.
   */
  readonly hidden: boolean;
  /** Where each string, comment and stream's data it skipped starts and ends, in order: `[start, end, start, end…]`. */
  readonly skipped: ReadonlyArray<number>;
}

/**
 * Reads PDF text the way a reader tokenizes it, in one pass: strings (nesting and backslash escapes honored), hex
 * strings and comments are skipped, so the words a page prints (`SAT/AP`, `Data stream processing`) are never
 * taken for names, operators or stream keywords. With `streams`, a `stream` keyword's data is skipped to its
 * `endstream` and recorded: the one its dictionary's `/Length` reaches, as a reader frames it (`held` resolves a length
 * given by reference), else the first after it.
 */
function lex(text: string, streams: boolean, held?: ReadonlyMap<string, number | undefined>): Lexed {
  // Past this many strings, comments and streams, a file is taken for one built to spend memory, and counts as lost
  // (unclosed too): far more than a real PDF's dictionaries or a page's content hold.
  const MAX_SKIPS = 100_000;
  // And past this many streams: a real PDF of thousands of pages has fewer, and each one costs memory to judge.
  const MAX_STREAMS = 10_000;
  let hidden = false;
  let skips = 0;
  const parts: Array<string> = [];
  const found: Array<[number, number, number, boolean]> = [];
  const skipped: Array<number> = [];
  let eofs = 0;
  let from = 0;
  let unclosed = false;
  // The `/Length`s seen since the last stream, and the last one's value, if known.
  let lengths = 0;
  let length: number | undefined;
  const skip = (i: number, end: number) => {
    skips++;
    skipped.push(i, end);
    parts.push(text.slice(from, i), " ");
    from = end;
    return end - 1;
  };
  for (let i = 0; i < text.length; i++) {
    if (skips > MAX_SKIPS || found.length > MAX_STREAMS)
      return { syntax: "", streams: found, eofs, lost: true, unclosed: true, hidden: true, skipped };
    const c = text[i];
    if (c === "%") {
      if (text.startsWith("%%EOF", i)) eofs++;
      let end = i;
      while (end < text.length && text[end] !== "\n" && text[end] !== "\r") end++;
      // No writer puts an object's header in a comment: any there is one this can't account for.
      hidden ||= HEADER_INSIDE.test(text.slice(i, end));
      i = skip(i, end);
    } else if (c === "<" && text[i + 1] === "<") {
      i++;
    } else if (c === "<") {
      const close = text.indexOf(">", i);
      if (close === -1) unclosed = true;
      hidden ||= objectIn(text.slice(i, close === -1 ? text.length : close + 1));
      i = skip(i, close === -1 ? text.length : close + 1);
    } else if (c === "(") {
      let depth = 0;
      let at = i;
      for (; at < text.length; at++) {
        const d = text[at];
        if (d === "\\") at++;
        else if (d === "(") depth++;
        else if (d === ")" && --depth === 0) break;
      }
      if (at >= text.length) unclosed = true;
      hidden ||= objectIn(text.slice(i, Math.min(at + 1, text.length)));
      i = skip(i, Math.min(at + 1, text.length));
    } else if (streams && c === "s" && text.startsWith("stream", i) && !/[A-Za-z]/.test(text[i - 1] ?? "")) {
      const after = text.slice(i + 6, i + 8);
      if (/^[A-Za-z]/.test(after)) continue;
      // The keyword's line break is required; a bare CR or anything else leaves where its data starts unknown.
      const eol = after.startsWith("\r\n") ? 2 : after.startsWith("\n") ? 1 : 0;
      const start = i + 6 + eol;
      // Framed by its one `/Length`, so an uncompressed page that prints "endstream" isn't cut there.
      let end = -1;
      if (eol !== 0 && lengths === 1 && length !== undefined) {
        let at = start + length;
        while (at < text.length && WHITE.test(text[at] ?? "")) at++;
        if (text.startsWith("endstream", at)) end = at;
      }
      if (eol !== 0 && end === -1) end = text.indexOf("endstream", start);
      lengths = 0;
      length = undefined;
      if (end === -1) return { syntax: "", streams: found, eofs, lost: true, unclosed, hidden, skipped };
      found.push([start, end, i, objectInData(text.slice(start, end))]);
      i = skip(i, end + "endstream".length);
    } else if (streams && c === "/" && text.startsWith("/Length", i)) {
      LENGTH_AT.lastIndex = i;
      const given = LENGTH_AT.exec(text);
      if (given) {
        lengths++;
        length = given[0].endsWith("R") ? held?.get(given[1] ?? "") : Number(given[1]);
      }
    }
  }
  parts.push(text.slice(from));
  const syntax = parts.join("");
  // An `endstream` left among the syntax (strings and comments set aside) closed no stream found.
  const lost = streams && (unclosed || /(?<![A-Za-z])endstream/.test(syntax));
  return { syntax, streams: found, eofs, lost, unclosed, hidden, skipped };
}

// Text a stream may hold as it is: valid UTF-8 (an XMP packet opens with a byte order mark) with no control
// characters but line breaks and tabs. Raw pixels or a compressed font almost never are.
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
function isText(data: Uint8Array): boolean {
  let text: string;
  try {
    text = UTF8.decode(data);
  } catch {
    return false;
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Tab, line feed, form feed and carriage return are text; other C0 controls and DEL aren't.
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0c && code !== 0x0d) || code === 0x7f)
      return false;
  }
  return true;
}

/** An XMP metadata packet: XML, not PDF syntax, which draws nothing, so its words (`SAT/AP`) are only words. */
const isXmp = (text: string) =>
  /^(?:\uFEFF|\u00EF\u00BB\u00BF)?\s*<(?:\?xpacket|\?xml|x:xmpmeta|rdf:RDF)\b/.test(text);

/** Whether a stream's text, read as PDF, leaves a string open or names anything that hides text. */
const opens = (text: string) => lex(text, false).unclosed || names(text);

/** Whether text from a PDF names anything in `HIDING`, a `/Subtype` outside `SHOWN`, or an inline image. */
function names(text: string): boolean {
  const lexed = lex(text, false);
  // Text read only so far (past the lexer's cap) is taken to name anything.
  if (lexed.lost) return true;
  const plain = unescaped(lexed.syntax);
  if (inlineImage(plain)) return true;
  for (const [, name = ""] of plain.matchAll(NAME)) if (HIDING.has(name)) return true;
  // A subtype that isn't a plain name (a comment or a reference in its place) isn't one of `SHOWN` either.
  for (const [, subtype = ""] of plain.matchAll(SUBTYPE)) if (!SHOWN.has(subtype)) return true;
  return false;
}

/**
 * Whether a PDF may show text its text layer doesn't hold, so `toMarkdown`'s output can't be all of it: an image
 * (an XObject or inline), an attached file, form fields, an annotation other than a link, a Type3 font, or a
 * stream it can't open. No dictionary is trusted to say what a stream holds: every stream is inflated if it can
 * be and its contents judged in turn (object streams hold dictionaries too), and one that neither inflates nor is
 * plain text counts as hiding text. It errs toward true: a transcript with its university's logo stays
 * unclassified, which is safe.
 *
 * What it guards against is ordinary software output: a scan, a photo or a filled form inside an otherwise text
 * PDF. A file crafted to slip past it can only hide what its maker already knew, so it stops at what writers do
 * and doesn't decode everything a reader could: a predictor (writers put one on xref streams and images) is left
 * encoded.
 * shortcut: text drawn as vector outlines, and XMP metadata, aren't read.
 */
export function pdfHidesText(bytes: Uint8Array): boolean {
  let budget = INFLATED_MAX;
  /** Whether stream data, at most `depth` inflations deep, hides anything. */
  const hides = (data: Uint8Array, depth: number): boolean => {
    let inflated: Uint8Array;
    try {
      inflated = inflateSync(data, { maxOutputLength: budget + 1 });
    } catch (error) {
      if (error instanceof RangeError) return true;
      // Not deflate: plain text is judged as it is; anything else is something it can't open.
      if (!isText(data)) return true;
      const raw = latin1(data);
      return !isXmp(raw) && opens(raw);
    }
    budget -= inflated.byteLength;
    if (budget < 0 || depth === 0) return true;
    const text = latin1(inflated);
    // A content or object stream that is UTF-8 text, left with a string open, may hide what follows it. Binary data
    // (a font) is full of unmatched parentheses and is judged by names; XMP is XML text, which draws nothing.
    if (isText(inflated) ? !isXmp(text) && opens(text) : names(text)) return true;
    // Only deflate again is opened; anything else (a font, an xref table) was judged by its names.
    try {
      inflateSync(inflated, { maxOutputLength: 1 });
    } catch (error) {
      if (!(error instanceof RangeError)) return false;
    }
    return hides(inflated, depth - 1);
  };
  // The text outside streams holds the dictionaries, judged first: an image XObject is found there with nothing
  // inflated. Then each stream's data is judged by what it holds.
  const { syntax, streams, eofs, lost } = lex(latin1(bytes), true);
  if (lost || names(syntax)) return true;
  // An incremental save keeps what it replaced, which `toMarkdown` doesn't read: one revision only, or two in a
  // linearized file, whose first object says so and which writes its first page's cross-reference separately.
  // Only the file's start is read for it, where a linearized file says so: on all of it this pattern can crawl.
  const first = /\d+\s+\d+\s+obj\s*<<([\s\S]*?)>>/.exec(syntax.slice(0, 1024))?.[1] ?? "";
  if (eofs > (/\/Linearized\b/.test(unescaped(first)) ? 2 : 1)) return true;
  return streams.some(([start, end]) => hides(bytes.subarray(start, end), 3));
}

// What this opens: Flate, ASCII85 and hex. A stream it must read under any other filter (LZW, a picture's) can't be
// read here, so it counts as unseen; a picture or a font under one is never read anyway.
const OPENED: ReadonlySet<string> = new Set([
  "FlateDecode",
  "Fl",
  "ASCII85Decode",
  "A85",
  "ASCIIHexDecode",
  "AHx",
]);
// The text render modes a reader paints: fill, stroke, both, and each with clipping. `3 Tr` and `7 Tr` paint nothing.
const PAINTED: ReadonlySet<number> = new Set([0, 1, 2, 4, 5, 6]);
// A page's tokens, one pass: each delimiter on its own, each run between them one token.
// A number is a token of its own, as a reader splits `3Tr` into `3` and `Tr`.
// What else a page's token is made of: anything but a delimiter, whitespace or a number's characters.
const CONTENT_CHAR = String.raw`[^\x00\t\n\f\r ()<>[\]{}/%+\-.0-9]`;
const CONTENT_TOKEN = new RegExp(`[()<>[\\]{}/%]|[+\\-.0-9]+|${CONTENT_CHAR}+`, "g");
// PDF whitespace, as a regex class.
const WS = String.raw`[\x00\t\n\f\r ]`;
// Each name a `/Filter` array may hold for a stream this opens, to see that nothing else is in it.
const FLATE_IN_ARRAY = new RegExp(
  `/(?:FlateDecode|Fl|ASCII85Decode|A85|ASCIIHexDecode|AHx)(?=$|${TOKEN_EDGE})`,
  "g",
);
// A page's `/Contents`: one reference, or an array of them. Anything else (a reference to an array object) is left
// for the caller to treat as unknown.
const CONTENTS = new RegExp(`/Contents(?=$|${TOKEN_EDGE})`, "g");
// What follows `/Contents`, read forward from it: a reference, or an array of them.
// `R` may follow its generation with no space, as a reader splits `0R`.
const CONTENT_REF = new RegExp(`${WS}*(\\d+)${WS}+\\d+${WS}*R(?=$|${TOKEN_EDGE})`, "y");
const AFTER_CONTENTS = new RegExp(`${WS}*(?:$|/|>>)`, "y");
const ARRAY_OPEN = new RegExp(`${WS}*\\[`, "y");
const ARRAY_CLOSE = new RegExp(`${WS}*\\]`, "y");
// A stream's own length, as a number or a reference.
const LENGTH = new RegExp(`/Length${WS}+(\\d+)(?:${WS}+\\d+${WS}*R)?(?=$|${TOKEN_EDGE})`, "g");
const LENGTH_AT = new RegExp(LENGTH.source, "y");
// An object that is only a number, which a length can refer to. Anchored, so a long run of digits is read once.
const HELD_NUMBER = new RegExp(`(?<![0-9])(\\d+)${WS}+\\d+${WS}+obj${WS}+(\\d+)${WS}+endobj`, "g");
/**
 * Whether a string may hold an object a reader could be sent to: an object's header and its dictionary, as a reader
 * reads them from its offset (comments between their parts, names unescaped), and a stream or a page's `/Contents`
 * for it to draw. A title that prints "12 0 obj and stream offsets" holds no such object; one hand-built to hide
 * content does.
 */
function objectIn(literal: string): boolean {
  const plain = unescaped(literal);
  if (!STREAM_WORD.test(plain) && !plain.includes("/Contents")) return false;
  // As written and with names unescaped, since a reader unescapes only names.
  return OBJECT_BODY.test(literal) || OBJECT_BODY.test(plain);
}
/**
 * Whether a stream's data holds an object header a reader could be sent to: any header outside the data's own strings,
 * unless the data is XMP. An uncompressed page that prints "12 0 obj" in its text, or an XMP title that says it, is
 * only words.
 */
function objectInData(data: string): boolean {
  if (!HEADER_INSIDE.test(data)) return false;
  // XML says nothing a reader draws; a header there (a title) is only words.
  if (isXmp(data)) return false;
  // A page's printed strings set aside: a header left among its operators is one this can't account for.
  return HEADER_INSIDE.test(lex(data, false).syntax);
}
// The keyword `stream` as a word of its own, not "livestream" or "streams".
const STREAM_WORD = /(?<![A-Za-z])stream(?![A-Za-z])/;
// An object's header, wherever it is; anchored, so a run of digits is read once. A reader splits `0obj` after the
// number, so no space need come before `obj`.
const HEADER_INSIDE = new RegExp(`(?<![0-9])\\d+${WS}+\\d+${WS}*obj(?=$|${TOKEN_EDGE})`);
// The same, opening the dictionary every object a page can draw has, a comment allowed wherever whitespace is (a
// reader that starts at the header never sees a `%` before it).
const GAP = `(?:${WS}|%[^\\r\\n]*[\\r\\n])`;
const OBJECT_BODY = new RegExp(`(?<![0-9])\\d+${GAP}+\\d+${GAP}*obj${GAP}*<<`);
// The object number a stream's `N G obj` gives it, read back from its `stream` keyword.
const HEADER = new RegExp(`(?:^|${WS})(\\d+)${WS}+\\d+${WS}+obj(?=$|${TOKEN_EDGE})`, "g");
// One token of a dictionary's text at its top level: a name, or a run of anything else up to a delimiter.
const TOKEN = new RegExp(`/${TOKEN_CHAR}*|${TOKEN_CHAR}+`, "y");
// A stream dictionary longer than this isn't read for whether it is an image: it is checked like content.
const DICTIONARY_MAX = 64 * 1024;

/**
 * Each stream with its object's number and dictionary text (strings and comments blanked): from the last `N G obj`
 * between the previous stream's end and this stream's `stream` keyword, read with strings and comments set aside, so a
 * header written inside one is never taken for the object's own, and no further back than `DICTIONARY_MAX`, so a file
 * of many streams is read once. No header: number `NaN`, no dictionary.
 */
function headed(raw: string, streams: Lexed["streams"]) {
  let previous = 0;
  return streams.map(([start, end, keyword, objects]) => {
    const from = Math.max(previous, keyword - DICTIONARY_MAX - 32);
    previous = end;
    const { syntax, lost } = lex(raw.slice(from, keyword), false);
    let last: RegExpExecArray | undefined;
    // A window read only so far has no header it can trust: no number, no dictionary, so the stream is unknown.
    if (!lost) for (const found of syntax.matchAll(HEADER)) last = found;
    return {
      start,
      end,
      objects,
      number: last ? Number(last[1]) : Number.NaN,
      dictionary: last ? unescaped(syntax.slice(last.index + last[0].length)) : undefined,
    };
  });
}

/** ASCII85 data decoded, as a reader decodes it, up to `max` bytes; `undefined` if it isn't ASCII85 or runs past. */
function ascii85(text: string, max: number): Uint8Array | undefined {
  const out = new Uint8Array(Math.min(text.length * 4 + 4, max + 4));
  let at = 0;
  let group = 0;
  let count = 0;
  const put = (bytes: number) => {
    for (let k = 0; k < bytes; k++) {
      if (at >= out.length) return false;
      out[at++] = Math.floor(group / 256 ** (3 - k)) % 256;
    }
    return true;
  };
  for (let i = text.startsWith("<~") ? 2 : 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x7e) break;
    if (code <= 0x20) continue;
    if (code === 0x7a && count === 0) {
      group = 0;
      if (!put(4)) return undefined;
      continue;
    }
    if (code < 0x21 || code > 0x75) return undefined;
    group = group * 85 + (code - 0x21);
    if (++count === 5) {
      if (!put(4)) return undefined;
      group = 0;
      count = 0;
    }
  }
  if (count > 0) {
    for (let k = count; k < 5; k++) group = group * 85 + 84;
    if (!put(count - 1)) return undefined;
  }
  return out.subarray(0, at);
}

/** ASCIIHex data decoded, as a reader decodes it. */
function asciiHex(text: string): Uint8Array {
  const end = text.indexOf(">");
  const digits = (end === -1 ? text : text.slice(0, end)).replaceAll(/[^0-9a-fA-F]/g, "");
  return Uint8Array.from(Buffer.from(digits.length % 2 ? `${digits}0` : digits, "hex"));
}

/**
 * A stream dictionary's top-level entries (its strings and comments blanked), read in one pass as key and value
 * pairs, each nested dictionary or array one value and a reference one value: every value each key has. `undefined`
 * when it can't be read so, doesn't close exactly at its end, or is too long.
 */
function entries(dictionary: string): Map<string, Array<string>> | undefined {
  const text = dictionary.trim();
  if (!text.startsWith("<<") || text.length > DICTIONARY_MAX) return undefined;
  const tokens: Array<string> = [];
  let depth = 0;
  let i = 2;
  // Where the nested value being read began: it becomes one token, its own text.
  let nested = 0;
  while (i < text.length && depth >= 0) {
    const opening = text.startsWith("<<", i) ? 2 : text[i] === "[" ? 1 : 0;
    const closing = text.startsWith(">>", i) ? 2 : text[i] === "]" ? 1 : 0;
    if (opening) {
      if (depth++ === 0) nested = i;
      i += opening;
    } else if (closing) {
      if (--depth === 0) tokens.push(text.slice(nested, i + closing));
      i += closing;
    } else if (/[\s\0]/.test(text[i] ?? "")) {
      i++;
    } else {
      TOKEN.lastIndex = i;
      const token = TOKEN.exec(text)?.[0] ?? text[i] ?? "";
      if (depth === 0) tokens.push(token);
      i += Math.max(token.length, 1);
    }
  }
  // Closed by its own last `>>`, and nowhere before it.
  if (depth !== -1 || i !== text.length) return undefined;
  const found = new Map<string, Array<string>>();
  for (let k = 0; k < tokens.length;) {
    const key = tokens[k] ?? "";
    if (!key.startsWith("/")) return undefined;
    const reference =
      /^\d+$/.test(tokens[k + 1] ?? "") && /^\d+$/.test(tokens[k + 2] ?? "") && tokens[k + 3] === "R";
    const value = reference ? "R" : (tokens[k + 1] ?? "");
    const values = found.get(key);
    if (values) values.push(value);
    else found.set(key, [value]);
    k += reference ? 4 : 2;
  }
  return found;
}

/** The filters a stream's `/Filter` names, alone or in an array, without their slashes. */
const filterNames = (dictionary: Map<string, Array<string>>) =>
  (dictionary.get("/Filter") ?? []).flatMap((value) =>
    value.startsWith("[") ? [...value.matchAll(NAME)].map(([, name = ""]) => name) : [value.slice(1)],
  );

/**
 * Whether a stream is a picture a reader only paints as pixels: exactly one `/Subtype`, `/Image`, no `/Type` but
 * `/XObject`, a `/Width`, a `/Height` and a `/BitsPerComponent` or `/ImageMask` (or JPEG 2000's own), and none of an object stream's `/N`
 * and `/First`. A page or a stream of dictionaries can't pass as one.
 */
const isPicture = (dictionary: Map<string, Array<string>>) =>
  dictionary.get("/Subtype")?.join() === "/Image" &&
  (dictionary.get("/Type") ?? ["/XObject"]).join() === "/XObject" &&
  dictionary.has("/Width") &&
  dictionary.has("/Height") &&
  // A JPEG 2000 picture may leave its depth to its own data.
  (dictionary.has("/BitsPerComponent") ||
    dictionary.has("/ImageMask") ||
    filterNames(dictionary).includes("JPXDecode")) &&
  !dictionary.has("/N") &&
  !dictionary.has("/First");

// A `/Subtype` given indirectly, anywhere: what any stream is can't be known.
const INDIRECT_SUBTYPE = new RegExp(`/Subtype${WS}*\\d`);
// A font program's own subtypes; the others carry `/Length1`, `/Length2` or `/Length3`.
const FONT_FILES: ReadonlySet<string> = new Set(["/Type1C", "/CIDFontType0C", "/OpenType"]);

/**
 * Whether a stream is one that draws nothing whatever a page does with it: a font program, metadata, a stream of
 * objects or of cross-references, an attached file, or a colour profile, each by plain names it can read. Anything else, an unknown
 * kind or one named indirectly (`/Subtype 5 0 R`, which a reader resolves), may be drawn, and is read for hidden text.
 */
function drawsNothing(dictionary: Map<string, Array<string>>): boolean {
  const one = (key: string) => {
    const values = dictionary.get(key);
    return values?.length === 1 ? values[0] : values === undefined ? null : "?";
  };
  const subtype = one("/Subtype");
  const type = one("/Type");
  if (subtype === "/Form" || dictionary.has("/PatternType") || type === "R" || subtype === "?") return false;
  if (
    ["/Length1", "/Length2", "/Length3"].some((key) => dictionary.has(key)) ||
    (subtype && FONT_FILES.has(subtype))
  )
    return true;
  // An attached file is never drawn: a page that names it as content still has it read.
  if (type === "/Metadata" || type === "/XRef" || type === "/EmbeddedFile") return true;
  if (type === "/ObjStm") return dictionary.has("/N") && dictionary.has("/First");
  // A colour profile: its number of components, and no type or subtype of its own.
  return subtype === null && type === null && dictionary.has("/N") && !dictionary.has("/First");
}
// PDF whitespace, and what ends a token, one character each.
const WHITE = new RegExp(WS);
const EDGE = new RegExp(TOKEN_EDGE);
// The `EI` that ends an inline image's data: after whitespace, a token of its own.
const INLINE_END = new RegExp(`${WS}EI(?=$|${TOKEN_EDGE})`, "g");
// The same right after hex data's `>`, or after ASCII85's `~`, which writers may break from its `>` with a line break.
// Neither is a character of the data itself, so the first one is its end.
const HEX_END = new RegExp(`${WS}*EI(?=$|${TOKEN_EDGE})`, "y");
const ASCII85_END = new RegExp(`${WS}*>${WS}*EI(?=$|${TOKEN_EDGE})`, "y");

/** Whether `text` has the operator `name` at `at`: no letter before it, and what may follow it after. */
const operatorAt = (text: string, at: number, name: string, after: RegExp) =>
  text.startsWith(name, at) &&
  !/[A-Za-z]/.test(text[at - 1] ?? "") &&
  (at + name.length === text.length || after.test(text[at + name.length] ?? ""));

/**
 * A page's content with each inline image (`BI` to its `EI`) cut out, as a reader skips its data, so the text around
 * a photo is still read; `undefined` when an image's end can't be found. One pass: `BI` and `ID` count only among the
 * operators, so a CV that prints "Power BI" isn't cut there, and an image under ASCII85 or hex ends only after its
 * data's own end mark, since that data can hold " EI" before it.
 */
function withoutInlineImages(content: string): string | undefined {
  const parts: Array<string> = [];
  let from = 0;
  // Where the `BI` being read began; -1 among the page's operators.
  let image = -1;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (c === "%") {
      while (i + 1 < content.length && content[i + 1] !== "\n" && content[i + 1] !== "\r") i++;
    } else if (c === "(") {
      let depth = 0;
      for (; i < content.length; i++) {
        const d = content[i];
        if (d === "\\") i++;
        else if (d === "(") depth++;
        else if (d === ")" && --depth === 0) break;
      }
    } else if (c === "<") {
      if (content[i + 1] === "<") i++;
      else {
        const close = content.indexOf(">", i);
        i = close === -1 ? content.length : close;
      }
    } else if (image === -1) {
      if (operatorAt(content, i, "BI", EDGE)) image = i;
    } else if (operatorAt(content, i, "ID", WHITE)) {
      const end = inlineEnd(content, content.slice(image + 2, i), i + 3);
      if (end === undefined) return undefined;
      parts.push(content.slice(from, image), " ");
      from = end;
      i = end - 1;
      image = -1;
    }
  }
  if (image !== -1) return undefined;
  parts.push(content.slice(from));
  return parts.join("");
}

/** Where an inline image whose keys are `keys` and whose data starts at `data` ends, past its `EI`. */
function inlineEnd(content: string, keys: string, data: number): number | undefined {
  // The first filter is the one its data is written in, read as a reader reads the keys: pairs of key and value, with
  // strings and comments set aside, so no string or value can plant a decoy. Keys it can't read as pairs (or too
  // many), a filter given twice, or one that isn't a name or an array of names leave its end unknown.
  const { unclosed, skipped } = lex(keys, false);
  if (unclosed) return undefined;
  // Each string stays one value (`0`), so the keys pair as a reader pairs them; a comment is only whitespace.
  const parts: Array<string> = [];
  let from = 0;
  for (let k = 0; k < skipped.length; k += 2) {
    const start = skipped[k] ?? 0;
    parts.push(keys.slice(from, start), keys[start] === "%" ? " " : " 0 ");
    from = skipped[k + 1] ?? start;
  }
  parts.push(keys.slice(from));
  const dictionary = entries(`<< ${unescaped(parts.join(""))} >>`);
  if (dictionary === undefined) return undefined;
  const given = [...(dictionary.get("/F") ?? []), ...(dictionary.get("/Filter") ?? [])];
  if (given.length > 1) return undefined;
  const [value] = given;
  // An array's first element is the filter its data is in, and must be a name.
  const first = value?.startsWith("[")
    ? FIRST_IN_ARRAY.exec(value)?.[1]
    : value?.startsWith("/")
      ? value.slice(1)
      : undefined;
  if (value !== undefined && first === undefined) return undefined;
  const [mark, after] =
    first === "A85" || first === "ASCII85Decode"
      ? ["~", ASCII85_END]
      : first === "AHx" || first === "ASCIIHexDecode"
        ? [">", HEX_END]
        : [];
  if (mark === undefined || after === undefined) {
    // The `ID`'s own whitespace may stand before it: an image of no bytes.
    INLINE_END.lastIndex = data - 1;
    return INLINE_END.exec(content) ? INLINE_END.lastIndex : undefined;
  }
  const at = content.indexOf(mark, data);
  if (at === -1) return undefined;
  after.lastIndex = at + 1;
  return after.test(content) ? after.lastIndex : undefined;
}

/**
 * Whether a page's content may draw text unseen: a `Tr` whose operand isn't a painted mode (`+3` and `3.0` are 3 to a
 * reader; anything not a number counts), read token by token in one pass. Each inline image's data is cut out first,
 * as a reader skips it; one whose end can't be found, or a string left open, counts as unseen: a picture's bytes can
 * open a string here that a reader never sees, and hide the operators after it.
 */
function unseenIn(content: string): boolean {
  // Strings set aside first, so a page that prints "BI" and "ID" isn't taken for one drawing an inline image.
  let lexed = lex(content, false);
  if (lexed.unclosed || inlineImage(lexed.syntax)) {
    const pixels = withoutInlineImages(content);
    if (pixels === undefined) return true;
    lexed = lex(pixels, false);
    if (lexed.unclosed) return true;
  }
  const { syntax } = lexed;
  // A stream that opens with `Tr` takes its operand from the stream before it, which a reader joins to it.
  let before = "?";
  for (const [token] of syntax.matchAll(CONTENT_TOKEN)) {
    if (token === "Tr" && !PAINTED.has(Number(before))) return true;
    before = token;
  }
  return false;
}

/**
 * Whether every member of a stream of objects starts where `lex` read syntax: its `/N` and `/First` plain numbers, its
 * header that many pairs of object number and offset (read one at a time, so a long header costs no memory) and
 * nothing more before `/First`, and each `/First` plus offset outside every string, comment and stream's data it
 * skipped (`skipped`, in order). A member that starts where a string does is a string object, read as one.
 */
function membersRead(
  text: string,
  dictionary: Map<string, Array<string>>,
  skipped: ReadonlyArray<number>,
): boolean {
  const count = Number(dictionary.get("/N")?.join());
  const first = Number(dictionary.get("/First")?.join());
  if (!Number.isInteger(count) || !Number.isInteger(first) || first < 0 || first > text.length) return false;
  MEMBER.lastIndex = 0;
  for (let k = 0; k < count; k++) {
    const member = MEMBER.exec(text);
    if (!member || MEMBER.lastIndex > first) return false;
    const at = first + Number(member[1]);
    // The last skipped region starting at or before `at`, by binary search over the starts.
    let low = 0;
    let high = skipped.length / 2 - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if ((skipped[mid * 2] ?? 0) <= at) low = mid + 1;
      else high = mid - 1;
    }
    // A member at a skipped region's very start is a string object, or a comment a reader steps over to the syntax
    // after it, which this reads: only one starting inside a region is unread.
    const inside = high >= 0 && at > (skipped[high * 2] ?? 0) && at < (skipped[high * 2 + 1] ?? 0);
    if (at >= text.length || inside) return false;
  }
  HEADER_END.lastIndex = MEMBER.lastIndex;
  return HEADER_END.exec(text) !== null && HEADER_END.lastIndex === first;
}
// A file specification's embedded files (no nested dictionary, within a dictionary's length), and each one's reference.
const EMBEDDED = new RegExp(`/EF${WS}*<<([^<>]{0,1024})>>`, "g");
const FILE_REF = new RegExp(`/(?:F|UF|DOS|Mac|Unix)${WS}*(\\d+)${WS}+\\d+${WS}*R`, "g");
const FIRST_IN_ARRAY = new RegExp(`^\\[${WS}*/(${TOKEN_CHAR}+)`);
// One pair of a stream of objects' header: a number and its member's offset.
const MEMBER = new RegExp(`${WS}*\\d+${WS}+(\\d+)`, "y");
// Whitespace and comments, as qpdf's QDF writes one before `/First`; a reader's parser skips both.
const HEADER_END = new RegExp(`(?:${WS}|%[^\\r\\n]*)*`, "y");

/**
 * Whether a PDF's text layer may not be what its pages print: text set to draw invisibly, which is how scanning
 * software lays its own reading of a page under the picture of it, and how a page can carry words nobody sees. That
 * text is OCR's guess (a grade misread, a line missed) or hidden, so it never stands for the page, with a picture or
 * without. A PDF that prints its text and also holds a picture (a CV with a headshot, a transcript with a crest)
 * passes: `pdfHidesText` keeps the file itself from clearing, and its text is still what the page says. It errs
 * toward true: content it can't open counts as unseen, and a cut-off stream is read as far as it goes, as a reader
 * draws it. An image's own stream is skipped, since pixels hold no text operators and a large headshot would spend
 * the whole inflate budget, but only when no page names it as its content: a stream's own dictionary is never
 * trusted to say it isn't a page.
 * shortcut: a scan whose reading is painted and then covered by the picture isn't told apart, nor is text painted
 * transparent (an alpha of 0) or white on white; add the
 * paint order or the graphics state if one turns up.
 */
export function pdfTextUnseen(bytes: Uint8Array): boolean {
  const raw = latin1(bytes);
  // Objects that are only a number, which a length can refer to; one defined twice can't be known. Read over every
  // byte, so a second definition hidden where this doesn't read makes the length unknown.
  const held = new Map<string, number | undefined>();
  for (const [, n = "", value = ""] of raw.matchAll(HELD_NUMBER)) {
    held.set(n, held.has(n) ? undefined : Number(value));
    // Far more objects that are only a number than any real file's lengths: one built to spend memory.
    if (held.size > 100_000) return true;
  }
  const { syntax, streams, lost, hidden } = lex(raw, true, held);
  if (lost) return true;
  // Encrypted, nothing in it can be read.
  for (const [, name = ""] of unescaped(syntax).matchAll(NAME)) if (name === "Encrypt") return true;
  let budget = INFLATED_MAX;
  // The streams pages name as their content, from the dictionaries outside streams and inside object streams;
  // `undefined` once one can't be read as references. A page without `/Contents` draws nothing.
  let contents: Set<number> | undefined = new Set<number>();
  // Read forward from each `/Contents` only as far as its value goes, and not at all once one can't be read, so no
  // file makes this scan past its own text more than once. Read from syntax (strings and comments blanked), so a CV
  // that prints "/Contents" names nothing; a page written in a comment or a string is a header there (`hidden`).
  const named = (plain: string) => {
    for (const key of plain.matchAll(CONTENTS)) {
      if (contents === undefined) return;
      let at = key.index + "/Contents".length;
      const reference = () => {
        CONTENT_REF.lastIndex = at;
        const found = CONTENT_REF.exec(plain);
        if (!found) return false;
        contents?.add(Number(found[1]));
        at = CONTENT_REF.lastIndex;
        return true;
      };
      // An annotation's `/Contents` is its description, a string (blanked here): followed by a name or the
      // dictionary's end, it names no page's content.
      AFTER_CONTENTS.lastIndex = at;
      if (AFTER_CONTENTS.test(plain)) continue;
      ARRAY_OPEN.lastIndex = at;
      if (ARRAY_OPEN.exec(plain)) {
        at = ARRAY_OPEN.lastIndex;
        while (reference());
        ARRAY_CLOSE.lastIndex = at;
        if (!ARRAY_CLOSE.exec(plain)) contents = undefined;
      } else if (!reference()) contents = undefined;
    }
  };
  /** A stream's data as a reader decodes it, at most `depth` inflations deep; `undefined` past the budget. */
  const decoded = (data: Uint8Array, filters: ReadonlyArray<string>): string | undefined => {
    let current = data;
    for (const filter of filters) {
      let next: Uint8Array | undefined;
      if (filter === "ASCII85Decode" || filter === "A85") next = ascii85(latin1(current), budget);
      else if (filter === "ASCIIHexDecode" || filter === "AHx") next = asciiHex(latin1(current));
      else {
        try {
          // Flushed as it goes, so a stream cut off part way is read up to the cut, as a reader draws it.
          next = inflateSync(current, {
            maxOutputLength: budget + 1,
            finishFlush: zlibConstants.Z_SYNC_FLUSH,
          });
        } catch (error) {
          if (error instanceof RangeError) return undefined;
          // Not deflate after all: what a reader has is these bytes.
          return latin1(current);
        }
      }
      if (next === undefined) return undefined;
      budget -= next.byteLength;
      if (budget < 0) return undefined;
      current = next;
    }
    return latin1(current);
  };
  const outside = unescaped(syntax);
  named(outside);
  // Streams a file specification attaches (`/EF << /F 9 0 R >>`), whatever they call themselves: MuPDF's file
  // annotation writes its attached file with no `/Type`.
  const attached = new Set<number>();
  const attach = (plain: string) => {
    for (const [, files = ""] of plain.matchAll(EMBEDDED))
      for (const [, n = ""] of files.matchAll(FILE_REF)) attached.add(Number(n));
  };
  attach(outside);
  // A `/Subtype` given indirectly, outside what pages print: what any stream is can't be known.
  let indirect = INDIRECT_SUBTYPE.test(outside);
  const heads = headed(raw, streams);
  // Each stream framed as a reader frames it: by its `/Length` (a number, or an object holding one), and with no
  // other stream's keyword inside it. Otherwise a reader may draw what this never reads.
  // A reader reaches objects by offset, inside a comment or a string too: an object header there, which this skipped,
  // is one it can't account for. (In a stream's data, below.)
  if (hidden) return true;
  for (const { start, end, dictionary = "" } of heads) {
    const lengths = [...dictionary.matchAll(LENGTH)];
    if (lengths.length !== 1) return true;
    const [whole = "", n = ""] = lengths[0] ?? [];
    const length = whole.endsWith("R") ? held.get(n) : Number(n);
    if (length === undefined || start + length > end || raw.slice(start + length, end).trim() !== "")
      return true;
  }
  const all = heads.map(({ start, end, objects, number, dictionary: plain }) => {
    const dictionary = plain === undefined ? undefined : entries(plain);
    // What may be an attached file: not a form or a pattern, which a page draws whatever points at it. (A stream with no
    // subtype that a reader draws another way, a Type3 glyph or an appearance, pointed at by a hand-built `/EF`, is
    // within the stated limit.)
    const subtype = dictionary?.get("/Subtype");
    const fileLike =
      dictionary !== undefined &&
      (subtype === undefined || (subtype.length === 1 && subtype[0] !== "/Form" && subtype[0] !== "R")) &&
      !dictionary.has("/PatternType");
    const attachment = fileLike && dictionary?.get("/Type")?.join() === "/EmbeddedFile";
    const picture = dictionary !== undefined && isPicture(dictionary);
    // Its filters as its own top-level `/Filter` names them, each Flate: one given indirectly, alone or in an array,
    // or a `/Filter` given twice, can't be known.
    const filter = dictionary?.get("/Filter") ?? [];
    const opened =
      dictionary !== undefined &&
      filter.length <= 1 &&
      filter.every((value) =>
        value.startsWith("[")
          ? value.slice(1, -1).replaceAll(FLATE_IN_ARRAY, "").trim() === ""
          : OPENED.has(value.slice(1)),
      );
    const data = bytes.subarray(start, end);
    // Only a stream of objects is decoded here, for the `/Contents` it holds; every other stream only when it is read
    // below, so a large attachment or headshot no page draws never spends the budget a page's text needs. A stream of
    // objects it can't open leaves them unknown. A predictor (`/DecodeParms`) is a decoding step this doesn't take, so
    // such a stream isn't opened either. A cross-reference stream a reader can't take for objects (no `/N`, `/First`)
    // holds no dictionaries.
    const predicted = dictionary !== undefined && (dictionary.has("/DecodeParms") || dictionary.has("/DP"));
    const xref =
      dictionary?.get("/Type")?.join() === "/XRef" && !dictionary.has("/N") && !dictionary.has("/First");
    const filters = dictionary === undefined ? [] : filterNames(dictionary);
    // A reader takes objects from a stream only as a stream of objects, which needs `/First` to find them (whatever
    // the stream calls itself): only one is read for the pages' `/Contents` and an indirect `/Subtype`. Any other
    // stream's words (a page printing "/Contents", XMP saying "/Subtype 5 0 R") are only words.
    const members =
      dictionary !== undefined && (dictionary.has("/First") || dictionary.get("/Type")?.join() === "/ObjStm");
    const text = members && !picture && opened && !predicted ? decoded(data, filters) : "";
    if (text !== undefined && members) {
      const lexed = lex(text, false);
      const keys = unescaped(lexed.syntax);
      // Read only so far, or a member it can't place: what it names can't be known.
      if (lexed.lost || !membersRead(text, dictionary, lexed.skipped)) contents = undefined;
      else {
        named(keys);
        attach(keys);
      }
      indirect ||= INDIRECT_SUBTYPE.test(keys);
    }
    // Anything but a picture it can't open may hold objects, whatever it calls itself: then it can't say what a
    // page draws.
    if ((!opened || (predicted && !xref)) && !picture) contents = undefined;
    return {
      number,
      objects,
      attachment,
      fileLike,
      members,
      picture,
      opened: opened && !predicted,
      filters,
      drawn: dictionary === undefined || (!picture && !drawsNothing(dictionary)),
      text,
      data,
    };
  });
  // Past the budget: it can't say what the rest draws.
  if (all.some(({ text }) => text === undefined)) return true;
  // An object header in a stream's data, unless the stream is an attached file: an attached PDF (pypdf embeds one
  // uncompressed) is full of its own headers, framed by its `/Length` like any data.
  const isAttached = (stream: { number: number; attachment: boolean; fileLike: boolean }) =>
    stream.attachment || (stream.fileLike && attached.has(stream.number));
  if (all.some((stream) => stream.objects && !isAttached(stream))) return true;
  // What a reader draws: every page's content, each a stream here, and every form and pattern. Anything else (a
  // font, a colour profile, metadata, a stream of dictionaries) holds no operators a page runs; a Type3 font's glyphs
  // are streams of no kind it knows, so they are read too. When it can't tell (a page whose contents it can't read,
  // none found at all, a subtype given indirectly), it reads every stream, pixels included.
  const known = new Set<number>();
  const repeated = new Set<number>();
  for (const { number } of all) (known.has(number) ? repeated : known).add(number);
  const sure =
    contents !== undefined &&
    contents.size > 0 &&
    [...contents].every((n) => known.has(n)) &&
    // Each stream its own object: a number given twice (an incremental save) leaves which one a page draws open,
    // unless every stream with it is a picture no page names (a photo replaced, saved incrementally).
    [...repeated].every(
      (n) => !contents?.has(n) && all.every(({ number, picture }) => number !== n || picture),
    ) &&
    !indirect;
  const pages = sure ? contents : undefined;
  return all.some((stream) => {
    const { number, members, opened, drawn, text, data, filters } = stream;
    if (pages && !pages.has(number) && (!drawn || isAttached(stream))) return false;
    if (!opened) return true;
    const content = members ? text : decoded(data, filters);
    return content === undefined || unseenIn(content);
  });
}

// A passport's page, an ID card's two sides: more than a few JPEGs would hold a batch's other jobs behind OCR (one
// at a time, a second or more each), and only the first are read.
const MAX_JPEGS = 4;

/**
 * The JPEG images a PDF holds (a scan's pages, a photo), for OCR to look for what the checks find: a passport's
 * MRZ, an account number. Only finding: a PDF with any image stays unread whatever OCR makes of it
 * (`pdfHidesText`), so this needn't account for every image, only hand over what it easily can.
 */
export function pdfJpegs(bytes: Uint8Array, max = MAX_JPEGS): Array<Uint8Array> {
  const raw = latin1(bytes);
  const jpegs: Array<Uint8Array> = [];
  for (const { start, end, dictionary = "" } of headed(raw, lex(raw, true).streams)) {
    if (!/\/Filter\s*(?:\/DCTDecode|\[\s*\/DCTDecode\s*\])/.test(dictionary)) continue;
    // Without the line break a writer puts before `endstream`.
    let last = end;
    if (last > start && bytes[last - 1] === 0x0a) last--;
    if (last > start && bytes[last - 1] === 0x0d) last--;
    // A copy, not a view (a Buffer's `slice` is one too): RPC sends a view's whole buffer, which is the whole PDF.
    jpegs.push(new Uint8Array(bytes.subarray(start, last)));
    if (jpegs.length === max) break;
  }
  return jpegs;
}
