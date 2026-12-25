import { constants as zlibConstants, inflateSync } from "node:zlib";

export const PIPELINE = 3;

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

export const isImage = (mime: string) => IMAGES.has(mediaType(mime));

export const isPdf = (mime: string) => mediaType(mime) === "application/pdf";

export const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Files whose words a job reads before any check can speak for them. */
export const extracts = (mime: string) => isPdf(mime) || mediaType(mime) === WORD || isImage(mime);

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

export function needsReading(page: string): boolean {
  const ink = page.replaceAll(/\s+/g, "");
  if (ink.includes("\uFFFD")) return true;
  const words = ink.match(/[\p{L}\p{M}\p{N}]/gu)?.length ?? 0;
  if (ink.length > 0 && words / ink.length < 0.5) return true;
  const table = page.split("\n").filter((line) => line.trimStart().startsWith("|"));
  return table.length >= 2 && !table.some((line) => /\p{N}/u.test(line));
}

const SUBTYPES_WITHOUT_HIDDEN_TEXT = new Set([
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
const UNOPENABLE_STREAM_NAMES = new Set([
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

const EDGE_BYTES: ReadonlySet<number> = new Set(Buffer.from("\0\t\n\f\r ()<>[]{}/%", "latin1"));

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
const NAME = new RegExp(`/(${TOKEN_CHAR}+)`, "g");
const SUBTYPE = new RegExp(
  `/Subtype(?=$|${TOKEN_EDGE})[\\x00\\t\\n\\f\\r ]*(?:/((?:(?!${TOKEN_EDGE}).)+))?`,
  "gs",
);

const inlineImage = (text: string) => {
  const at = BI.exec(text)?.index;
  return at !== undefined && ID.test(text.slice(at + 2));
};

interface Lexed {
  readonly syntax: string;
  readonly streams: ReadonlyArray<readonly [start: number, end: number, keyword: number, objects: boolean]>;
  readonly eofs: number;
  readonly lost: boolean;
  readonly unclosed: boolean;
  readonly hidden: boolean;
  readonly skipped: ReadonlyArray<number>;
}

function lex(text: string, streams: boolean, held?: ReadonlyMap<string, number | undefined>): Lexed {
  const MAX_SKIPS = 100_000;
  const MAX_STREAMS = 10_000;
  let hidden = false;
  let skips = 0;
  const parts: Array<string> = [];
  const found: Array<[number, number, number, boolean]> = [];
  const skipped: Array<number> = [];
  let eofs = 0;
  let from = 0;
  let unclosed = false;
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
  const lost = streams && (unclosed || /(?<![A-Za-z])endstream/.test(syntax));
  return { syntax, streams: found, eofs, lost, unclosed, hidden, skipped };
}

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
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0c && code !== 0x0d) || code === 0x7f)
      return false;
  }
  return true;
}

const isXmp = (text: string) =>
  /^(?:\uFEFF|\u00EF\u00BB\u00BF)?\s*<(?:\?xpacket|\?xml|x:xmpmeta|rdf:RDF)\b/.test(text);

const opens = (text: string) => lex(text, false).unclosed || names(text);

function names(text: string): boolean {
  const lexed = lex(text, false);
  if (lexed.lost) return true;
  const plain = unescaped(lexed.syntax);
  if (inlineImage(plain)) return true;
  for (const [, name = ""] of plain.matchAll(NAME)) if (UNOPENABLE_STREAM_NAMES.has(name)) return true;
  for (const [, subtype = ""] of plain.matchAll(SUBTYPE))
    if (!SUBTYPES_WITHOUT_HIDDEN_TEXT.has(subtype)) return true;
  return false;
}

export function pdfHidesText(bytes: Uint8Array): boolean {
  let budget = INFLATED_MAX;
  const hides = (data: Uint8Array, depth: number): boolean => {
    let inflated: Uint8Array;
    try {
      inflated = inflateSync(data, { maxOutputLength: budget + 1 });
    } catch (error) {
      if (error instanceof RangeError) return true;
      if (!isText(data)) return true;
      const raw = latin1(data);
      return !isXmp(raw) && opens(raw);
    }
    budget -= inflated.byteLength;
    if (budget < 0 || depth === 0) return true;
    const text = latin1(inflated);
    if (isText(inflated) ? !isXmp(text) && opens(text) : names(text)) return true;
    try {
      inflateSync(inflated, { maxOutputLength: 1 });
    } catch (error) {
      if (!(error instanceof RangeError)) return false;
    }
    return hides(inflated, depth - 1);
  };
  const { syntax, streams, eofs, lost } = lex(latin1(bytes), true);
  if (lost || names(syntax)) return true;
  // An incremental save keeps what it replaced, which `toMarkdown` doesn't read: one revision only, or two in a
  // linearized file, whose first object says so and which writes its first page's cross-reference separately.
  // Only the file's start is read for it, where a linearized file says so: on all of it this pattern can crawl.
  const first = /\d+\s+\d+\s+obj\s*<<([\s\S]*?)>>/.exec(syntax.slice(0, 1024))?.[1] ?? "";
  if (eofs > (/\/Linearized\b/.test(unescaped(first)) ? 2 : 1)) return true;
  return streams.some(([start, end]) => hides(bytes.subarray(start, end), 3));
}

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
// A number is a token of its own, as a reader splits `3Tr` into `3` and `Tr`.
const CONTENT_CHAR = String.raw`[^\x00\t\n\f\r ()<>[\]{}/%+\-.0-9]`;
const CONTENT_TOKEN = new RegExp(`[()<>[\\]{}/%]|[+\\-.0-9]+|${CONTENT_CHAR}+`, "g");
const WS = String.raw`[\x00\t\n\f\r ]`;
const FLATE_IN_ARRAY = new RegExp(
  `/(?:FlateDecode|Fl|ASCII85Decode|A85|ASCIIHexDecode|AHx)(?=$|${TOKEN_EDGE})`,
  "g",
);
const CONTENTS = new RegExp(`/Contents(?=$|${TOKEN_EDGE})`, "g");
// `R` may follow its generation with no space, as a reader splits `0R`.
const CONTENT_REF = new RegExp(`${WS}*(\\d+)${WS}+\\d+${WS}*R(?=$|${TOKEN_EDGE})`, "y");
const AFTER_CONTENTS = new RegExp(`${WS}*(?:$|/|>>)`, "y");
const ARRAY_OPEN = new RegExp(`${WS}*\\[`, "y");
const ARRAY_CLOSE = new RegExp(`${WS}*\\]`, "y");
const LENGTH = new RegExp(`/Length${WS}+(\\d+)(?:${WS}+\\d+${WS}*R)?(?=$|${TOKEN_EDGE})`, "g");
const LENGTH_AT = new RegExp(LENGTH.source, "y");
const HELD_NUMBER = new RegExp(`(?<![0-9])(\\d+)${WS}+\\d+${WS}+obj${WS}+(\\d+)${WS}+endobj`, "g");
function objectIn(literal: string): boolean {
  const plain = unescaped(literal);
  if (!STREAM_WORD.test(plain) && !plain.includes("/Contents")) return false;
  // As written and with names unescaped, since a reader unescapes only names.
  return OBJECT_BODY.test(literal) || OBJECT_BODY.test(plain);
}
function objectInData(data: string): boolean {
  if (!HEADER_INSIDE.test(data)) return false;
  if (isXmp(data)) return false;
  return HEADER_INSIDE.test(lex(data, false).syntax);
}
const STREAM_WORD = /(?<![A-Za-z])stream(?![A-Za-z])/;
// An object's header, wherever it is; anchored, so a run of digits is read once. A reader splits `0obj` after the
// number, so no space need come before `obj`.
const HEADER_INSIDE = new RegExp(`(?<![0-9])\\d+${WS}+\\d+${WS}*obj(?=$|${TOKEN_EDGE})`);
// The same, opening the dictionary every object a page can draw has, a comment allowed wherever whitespace is (a
// reader that starts at the header never sees a `%` before it).
const GAP = `(?:${WS}|%[^\\r\\n]*[\\r\\n])`;
const OBJECT_BODY = new RegExp(`(?<![0-9])\\d+${GAP}+\\d+${GAP}*obj${GAP}*<<`);
const HEADER = new RegExp(`(?:^|${WS})(\\d+)${WS}+\\d+${WS}+obj(?=$|${TOKEN_EDGE})`, "g");
const TOKEN = new RegExp(`/${TOKEN_CHAR}*|${TOKEN_CHAR}+`, "y");
const DICTIONARY_MAX = 64 * 1024;

function headed(raw: string, streams: Lexed["streams"]) {
  let previous = 0;
  return streams.map(([start, end, keyword, objects]) => {
    const from = Math.max(previous, keyword - DICTIONARY_MAX - 32);
    previous = end;
    const { syntax, lost } = lex(raw.slice(from, keyword), false);
    let last: RegExpExecArray | undefined;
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

function asciiHex(text: string): Uint8Array {
  const end = text.indexOf(">");
  const digits = (end === -1 ? text : text.slice(0, end)).replaceAll(/[^0-9a-fA-F]/g, "");
  return Uint8Array.from(Buffer.from(digits.length % 2 ? `${digits}0` : digits, "hex"));
}

function entries(dictionary: string): Map<string, Array<string>> | undefined {
  const text = dictionary.trim();
  if (!text.startsWith("<<") || text.length > DICTIONARY_MAX) return undefined;
  const tokens: Array<string> = [];
  let depth = 0;
  let i = 2;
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

const filterNames = (dictionary: Map<string, Array<string>>) =>
  (dictionary.get("/Filter") ?? []).flatMap((value) =>
    value.startsWith("[") ? [...value.matchAll(NAME)].map(([, name = ""]) => name) : [value.slice(1)],
  );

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

const INDIRECT_SUBTYPE = new RegExp(`/Subtype${WS}*\\d`);
// A font program's own subtypes; the others carry `/Length1`, `/Length2` or `/Length3`.
const FONT_FILES: ReadonlySet<string> = new Set(["/Type1C", "/CIDFontType0C", "/OpenType"]);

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
  if (type === "/Metadata" || type === "/XRef" || type === "/EmbeddedFile") return true;
  if (type === "/ObjStm") return dictionary.has("/N") && dictionary.has("/First");
  // A colour profile: its number of components, and no type or subtype of its own.
  return subtype === null && type === null && dictionary.has("/N") && !dictionary.has("/First");
}
const WHITE = new RegExp(WS);
const EDGE = new RegExp(TOKEN_EDGE);
const INLINE_END = new RegExp(`${WS}EI(?=$|${TOKEN_EDGE})`, "g");
// The same right after hex data's `>`, or after ASCII85's `~`, which writers may break from its `>` with a line break.
// Neither is a character of the data itself, so the first one is its end.
const HEX_END = new RegExp(`${WS}*EI(?=$|${TOKEN_EDGE})`, "y");
const ASCII85_END = new RegExp(`${WS}*>${WS}*EI(?=$|${TOKEN_EDGE})`, "y");

const operatorAt = (text: string, at: number, name: string, after: RegExp) =>
  text.startsWith(name, at) &&
  !/[A-Za-z]/.test(text[at - 1] ?? "") &&
  (at + name.length === text.length || after.test(text[at + name.length] ?? ""));

function withoutInlineImages(content: string): string | undefined {
  const parts: Array<string> = [];
  let from = 0;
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

function inlineEnd(content: string, keys: string, data: number): number | undefined {
  const { unclosed, skipped } = lex(keys, false);
  if (unclosed) return undefined;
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
    INLINE_END.lastIndex = data - 1;
    return INLINE_END.exec(content) ? INLINE_END.lastIndex : undefined;
  }
  const at = content.indexOf(mark, data);
  if (at === -1) return undefined;
  after.lastIndex = at + 1;
  return after.test(content) ? after.lastIndex : undefined;
}

function unseenIn(content: string): boolean {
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
    let low = 0;
    let high = skipped.length / 2 - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if ((skipped[mid * 2] ?? 0) <= at) low = mid + 1;
      else high = mid - 1;
    }
    const inside = high >= 0 && at > (skipped[high * 2] ?? 0) && at < (skipped[high * 2 + 1] ?? 0);
    if (at >= text.length || inside) return false;
  }
  HEADER_END.lastIndex = MEMBER.lastIndex;
  return HEADER_END.exec(text) !== null && HEADER_END.lastIndex === first;
}
const EMBEDDED = new RegExp(`/EF${WS}*<<([^<>]{0,1024})>>`, "g");
const FILE_REF = new RegExp(`/(?:F|UF|DOS|Mac|Unix)${WS}*(\\d+)${WS}+\\d+${WS}*R`, "g");
const FIRST_IN_ARRAY = new RegExp(`^\\[${WS}*/(${TOKEN_CHAR}+)`);
const MEMBER = new RegExp(`${WS}*\\d+${WS}+(\\d+)`, "y");
// Whitespace and comments, as qpdf's QDF writes one before `/First`; a reader's parser skips both.
const HEADER_END = new RegExp(`(?:${WS}|%[^\\r\\n]*)*`, "y");

export function pdfTextUnseen(bytes: Uint8Array): boolean {
  const raw = latin1(bytes);
  const held = new Map<string, number | undefined>();
  for (const [, n = "", value = ""] of raw.matchAll(HELD_NUMBER)) {
    held.set(n, held.has(n) ? undefined : Number(value));
    if (held.size > 100_000) return true;
  }
  const { syntax, streams, lost, hidden } = lex(raw, true, held);
  if (lost) return true;
  for (const [, name = ""] of unescaped(syntax).matchAll(NAME)) if (name === "Encrypt") return true;
  let budget = INFLATED_MAX;
  const contents = { known: true, ids: new Set<number>() };
  const named = (plain: string) => {
    for (const key of plain.matchAll(CONTENTS)) {
      if (!contents.known) return;
      let at = key.index + "/Contents".length;
      const reference = () => {
        CONTENT_REF.lastIndex = at;
        const found = CONTENT_REF.exec(plain);
        if (!found) return false;
        contents.ids.add(Number(found[1]));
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
        if (!ARRAY_CLOSE.exec(plain)) contents.known = false;
      } else if (!reference()) contents.known = false;
    }
  };
  const decoded = (data: Uint8Array, filters: ReadonlyArray<string>): string | undefined => {
    let current = data;
    for (const filter of filters) {
      let next: Uint8Array | undefined;
      if (filter === "ASCII85Decode" || filter === "A85") next = ascii85(latin1(current), budget);
      else if (filter === "ASCIIHexDecode" || filter === "AHx") next = asciiHex(latin1(current));
      else {
        try {
          next = inflateSync(current, {
            maxOutputLength: budget + 1,
            finishFlush: zlibConstants.Z_SYNC_FLUSH,
          });
        } catch (error) {
          if (error instanceof RangeError) return undefined;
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
  let indirect = INDIRECT_SUBTYPE.test(outside);
  const heads = headed(raw, streams);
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
    const subtype = dictionary?.get("/Subtype");
    const fileLike =
      dictionary !== undefined &&
      (subtype === undefined || (subtype.length === 1 && subtype[0] !== "/Form" && subtype[0] !== "R")) &&
      !dictionary.has("/PatternType");
    const attachment = fileLike && dictionary.get("/Type")?.join() === "/EmbeddedFile";
    const picture = dictionary !== undefined && isPicture(dictionary);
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
      if (lexed.lost || !membersRead(text, dictionary, lexed.skipped)) contents.known = false;
      else {
        named(keys);
        attach(keys);
      }
      indirect ||= INDIRECT_SUBTYPE.test(keys);
    }
    if ((!opened || (predicted && !xref)) && !picture) contents.known = false;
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
  if (all.some(({ text }) => text === undefined)) return true;
  // An object header in a stream's data, unless the stream is an attached file: an attached PDF (pypdf embeds one
  // uncompressed) is full of its own headers, framed by its `/Length` like any data.
  const isAttached = (stream: { number: number; attachment: boolean; fileLike: boolean }) =>
    stream.attachment || (stream.fileLike && attached.has(stream.number));
  if (all.some((stream) => stream.objects && !isAttached(stream))) return true;
  const known = new Set<number>();
  const repeated = new Set<number>();
  for (const { number } of all) (known.has(number) ? repeated : known).add(number);
  const sure =
    contents.known &&
    contents.ids.size > 0 &&
    [...contents.ids].every((n) => known.has(n)) &&
    [...repeated].every(
      (n) => !contents.ids.has(n) && all.every(({ number, picture }) => number !== n || picture),
    ) &&
    !indirect;
  const pages = sure ? contents.ids : undefined;
  return all.some((stream) => {
    const { number, members, opened, drawn, text, data, filters } = stream;
    if (pages && !pages.has(number) && (!drawn || isAttached(stream))) return false;
    if (!opened) return true;
    const content = members ? text : decoded(data, filters);
    return content === undefined || unseenIn(content);
  });
}

const MAX_JPEGS = 4;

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

const numbersIn = (text: string) => text.match(/\p{N}+(?:[.,:/-]\p{N}+)*/gu) ?? [];

/**
 * How often each letter and digit is in a text. Taken apart (NFKD), as one reader writes "ﬁ" or "é" where another writes
 * "fi" or an "e" and its accent, and one character at a time, as some come apart into eighteen.
 */
function inkOf(text: string): Map<string, number> {
  const ink = new Map<string, number>();
  for (const written of text)
    for (const character of written.normalize("NFKD"))
      if (/[\p{L}\p{N}]/u.test(character)) ink.set(character, (ink.get(character) ?? 0) + 1);
  return ink;
}

/** Whether `rows` has every number in `page` and every letter as often: a grade can be a single one. */
function holds(rows: string, page: string): boolean {
  const numbers = new Set(numbersIn(rows));
  if (!numbersIn(page).every((number) => numbers.has(number))) return false;
  const ink = inkOf(rows);
  return [...inkOf(page)].every(([character, times]) => (ink.get(character) ?? 0) >= times);
}

/** What either reading may come to: the reader's own limit (apps/reader/engine/source/lib.rs), held to here as well. */
const ROWS_MAX = 4 * 1024 * 1024;
const tooLong = (texts: ReadonlyArray<string>) =>
  texts.reduce((sum, { length }) => sum + length, 0) > ROWS_MAX;

/**
 * A PDF's pages as a second reader laid them out, each row whole, or undefined to keep `pages` as they are. The second
 * reader only ever adds order: it isn't used where either reading is in doubt, or where it lacks anything the first has.
 */
export function inRows(
  pages: ReadonlyArray<string>,
  laidOut: ReadonlyArray<string> | undefined,
): Array<string> | undefined {
  if (laidOut?.length !== pages.length) return undefined;
  if (tooLong(pages) || tooLong(laidOut)) return undefined;
  const whole = laidOut.every((rows, i) => {
    const page = pages[i] ?? "";
    return !needsReading(page) && !needsReading(rows) && holds(rows, page);
  });
  return whole
    ? laidOut.map((rows) =>
        rows
          .split("\n")
          .map((row) => row.trimEnd())
          .join("\n")
          .trim(),
      )
    : undefined;
}
