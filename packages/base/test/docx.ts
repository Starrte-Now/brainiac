import { crc32, deflateRawSync } from "node:zlib";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";

/** Every prefix a test's XML uses, for any part's root. */
const NS = [
  `xmlns:w="${W}"`,
  `xmlns:r="${R}"`,
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"',
  'xmlns:v="urn:schemas-microsoft-com:vml"',
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"',
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
].join(" ");

export type Link = readonly [id: string, type: string, target: string, external?: "external"];

export const links = (all: ReadonlyArray<Link>) =>
  `<Relationships xmlns="${RELS}">${all
    .map(
      ([id, type, target, external]) =>
        `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`,
    )
    .join("")}</Relationships>`;

/** A zip of these parts, `junk` after the first. */
export function zip(parts: Readonly<Record<string, string | Uint8Array>>, junk = ""): Buffer {
  const files: Array<Buffer> = [];
  const directory: Array<Buffer> = [];
  let at = 0;
  for (const [i, [name, content]] of Object.entries(parts).entries()) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt16LE(8, 4);
    about.writeUInt32LE(crc32(data), 10);
    about.writeUInt32LE(packed.length, 14);
    about.writeUInt32LE(data.length, 18);
    about.writeUInt16LE(Buffer.byteLength(name), 22);
    const own = Buffer.concat([
      Buffer.from("PK\u0003\u0004"),
      about,
      Buffer.from(name),
      packed,
      Buffer.from(i === 0 ? junk : ""),
    ]);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    directory.push(
      Buffer.concat([Buffer.from("PK\u0001\u0002\u0014\u0000"), about, place, Buffer.from(name)]),
    );
    files.push(own);
    at += own.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\u0005\u0006", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...files, listed, end]);
}

/** A Word file whose document holds `body`, with these other parts. */
export const docx = (
  body: string,
  parts: Readonly<Record<string, string | Uint8Array>> = {},
  used: ReadonlyArray<Link> = [],
  junk = "",
): Buffer =>
  zip(
    {
      "_rels/.rels": links([["rId1", "officeDocument", "word/document.xml"]]),
      "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}</w:body></w:document>`,
      "word/_rels/document.xml.rels": links(used),
      ...parts,
    },
    junk,
  );

export const p = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr>${r(text)}</w:p>`;
export const r = (text: string, properties = "") =>
  `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
export const part = (root: string, inside: string) => `<w:${root} ${NS}>${inside}</w:${root}>`;
