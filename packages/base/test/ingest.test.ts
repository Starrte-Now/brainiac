import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  chunkFile,
  chunkNote,
  dequantize,
  LONG_BODY,
  needsReading,
  pdfHidesText,
  pdfJpegs,
  pdfTextUnseen,
  photoImages,
  quantize,
  inRows,
  splitPages,
} from "../src/index.ts";

const TO_MARKDOWN_TRANSCRIPT =
  "# t3.pdf\n## Contents\n### Page 1\nNorthvale University transcript, page 1 of 3\nStudent: Nadia Karim (fictional fixture)\nCourse CSE101 Data Structures 1: grade A, 3.0 credits\nCourse MAT201 Linear Algebra 1: grade B+, 3.0 credits\nSemester 1 GPA 3.1\n\n\n\n### Page 2\n\n\n\n\n### Page 3\nNorthvale University transcript, page 3 of 3\nStudent: Nadia Karim (fictional fixture)\nCourse CSE103 Data Structures 3: grade A, 3.0 credits\nCourse MAT203 Linear Algebra 3: grade B+, 3.0 credits\nSemester 3 GPA 3.3\n\n";

const IELTS = `---
id: 01M6ADBH80DEGPEVAAVR2625V1
type: TestScore
title: "IELTS Academic, November 2026"
overall: 8.0
sections: {listening: 8.5, writing: 7.0}
trf_number: "26GB001234KARN001A"
portal_login: secret:portal.ielts
verified: {by: human, at: 2026-11-03, rev: 2, fields: [overall]}
---
## Notes

Took the computer-delivered test.
`;

const note = (raw: string) =>
  ({
    raw,
    class: "sensitive",
    type: "TestScore",
    title: "IELTS Academic, November 2026",
    path: "x.md",
  }) as const;

describe("inRows", () => {
  const read = ["Reading\n28\nListening\n27\nTotal score\n104 / 120"];
  const rows = ["Reading      28\nListening    27\nTotal score  104 / 120  "];

  it("takes the second reading's rows when it holds every number of the first", () =>
    expect(inRows(read, rows)).toEqual(["Reading      28\nListening    27\nTotal score  104 / 120"]));

  it("parts words the first reading ran together", () =>
    expect(
      inRows(["Field Methods ACumulative GPA 3.91"], ["Field Methods   A\nCumulative GPA  3.91"]),
    ).toEqual(["Field Methods   A\nCumulative GPA  3.91"]));

  it("takes a letter for the same however either reading writes it", () =>
    expect(inRows(["Pro\uFB01l d\u00E9tude"], ["Profil  de\u0301tude"])).toEqual(["Profil  de\u0301tude"]));

  it.each([
    ["lacks a number", read, ["Reading\nListening    27\nTotal score  104 / 120"]],
    ["has another in its place", read, ["Reading      23\nListening    27\nTotal score  104 / 120"]],
    ["lacks a grade", ["Field Methods ACumulative GPA 3.91"], ["Field Methods\nCumulative GPA  3.91"]],
    ["is far more than a document says", read, [`${rows[0]}${" x".repeat(2 * 1024 * 1024)}`]],
    ["has other pages", read, [...rows, "One more"]],
    ["came to nothing", read, [""]],
    ["didn't happen", read, undefined],
    ["has a letter nobody could read", read, [`${rows[0]} \uFFFD`]],
    [
      "is of a page the first couldn't read, which the checks must still see",
      ["Reading \uFFFD 28"],
      ["Reading 28"],
    ],
  ])("keeps the first reading when the second %s", (_, first, second) =>
    expect(inRows(first, second)).toBeUndefined(),
  );
});

describe("splitPages", () => {
  it("cuts toMarkdown's output into its pages, keeping an empty one in its place", () => {
    const pages = splitPages(TO_MARKDOWN_TRANSCRIPT);
    expect(pages?.map((page) => page.trim().split("\n")[0] ?? "")).toEqual([
      "Northvale University transcript, page 1 of 3",
      "",
      "Northvale University transcript, page 3 of 3",
    ]);
    for (const line of TO_MARKDOWN_TRANSCRIPT.split("\n").filter((l) => l && !l.startsWith("#")))
      expect(pages?.join("\n")).toContain(line);
  });

  it("refuses output in any other shape, so the checks treat it as unread", () => {
    expect(splitPages("# t.pdf\n\nsome text")).toBeUndefined();
    expect(splitPages("# t.pdf\n## Contents\n### Page 2\nskipped page one")).toBeUndefined();
    expect(splitPages("# t.pdf\n## Contents\n")).toBeUndefined();
  });

  it("a page that prints a page marker only moves text, never hides it", () => {
    const sneaky = "# t.pdf\n## Contents\n### Page 1\nIBAN\n### Page 3\nDE89\n### Page 2\nrest\n";
    expect(splitPages(sneaky)?.join("\n")).toContain("IBAN\n### Page 3\nDE89");
  });
});

describe("needsReading", () => {
  it("flags pages whose text can't be all they say", () => {
    expect(needsReading("\n\n\n")).toBe(false);
    expect(needsReading("Semester 1 GPA 3.1 ��")).toBe(true);
    expect(needsReading("%$#@!*&^%$#@!*&^ ~~ ##")).toBe(true);
    expect(needsReading("| Course | Grade |\n| --- | --- |\n| Data Structures | |\n")).toBe(true);
    expect(needsReading("| Course | Grade |\n| --- | --- |\n| CSE101 | 3.7 |\n")).toBe(false);
    expect(needsReading("Northvale University transcript\nSemester 1 GPA 3.1")).toBe(false);
    expect(needsReading("নর্থভেল বিশ্ববিদ্যালয়, সিজিপিএ ৩.৮২")).toBe(false);
    expect(needsReading("| বিষয় | গ্রেড |\n| কম্পিউটার বিজ্ঞান | ৩.৭ |\nমোট ক্রেডিট: ১২০")).toBe(false);
    expect(needsReading("नॉर्थवेल विश्वविद्यालय, कुल क्रेडिट: १२०, सीजीपीए ३.८२")).toBe(false);
  });
});

function toAscii85(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 4) {
    const chunk = [...bytes.subarray(i, i + 4)];
    let group = chunk.reduce((n, byte, k) => n + byte * 256 ** (3 - k), 0);
    const digits: Array<string> = [];
    for (let k = 0; k < 5; k++, group = Math.floor(group / 85))
      digits.unshift(String.fromCharCode(33 + (group % 85)));
    out += digits.slice(0, chunk.length + 1).join("");
  }
  return `${out}~>`;
}

const reportlab = (content: string) =>
  ["<< /Filter [/ASCII85Decode /FlateDecode] >>", Buffer.from(toAscii85(deflateSync(content)))] as const;

const jpx = (filter: string) =>
  [
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter " + filter + " >>",
    Buffer.from([0, 0]),
  ] as const;

function pdf(...objects: Array<string | readonly [string, Uint8Array]>): Uint8Array {
  const parts = objects.flatMap((object, i) =>
    typeof object === "string"
      ? [Buffer.from(`${i + 1} 0 obj\n${object}\nendobj\n`)]
      : [
          Buffer.from(
            `${i + 1} 0 obj\n${object[0].includes("/Length ") ? object[0] : object[0].replace(/^<</, `<< /Length ${object[1].length}`)}\nstream\n`,
          ),
          Buffer.from(object[1]),
          Buffer.from("\nendstream\nendobj\n"),
        ],
  );
  return Buffer.concat([Buffer.from("%PDF-1.7\n"), ...parts, Buffer.from("%%EOF\n")]);
}
const text = (content: string) => ["<< /Filter /FlateDecode >>", deflateSync(content)] as const;
const PAGE = "<< /Type /Page /Resources << /Font << /F1 3 0 R >> /ProcSet [/PDF /Text /ImageB] >> >>";
const TEXT = text("BT /F1 12 Tf 72 720 Td (Semester 1 GPA 3.1) Tj ET");

describe("pdfHidesText", () => {
  it("passes a PDF that only draws text, compressed or not", () => {
    expect(pdfHidesText(pdf(PAGE, TEXT, "<< /Type /Font /Subtype /Type1 >>"))).toBe(false);
    expect(pdfHidesText(pdf(PAGE, ["<< /Length 11 >>", Buffer.from("BT (x) Tj ET")]))).toBe(false);
    const link = "<< /Type /Annot /Subtype /Link /A << /URI (https://example.edu) >> >>";
    expect(pdfHidesText(pdf(PAGE, TEXT, link, "<< /Type /Metadata /Subtype /XML >>"))).toBe(false);
    expect(pdfHidesText(pdf(PAGE, ["<< /Filter [/FlateDecode /FlateDecode] >>", deflateSync(TEXT[1])]))).toBe(
      false,
    );
  });

  it("flags anything that can print text the text layer doesn't hold", () => {
    const image = [
      "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /DCTDecode >>",
      Buffer.from([0xff, 0xd8]),
    ] as const;
    const flagged = [
      pdf(PAGE, TEXT, image),
      pdf(PAGE, "<< /Type /XObject /Subtype /Im#61ge >>"),
      pdf(PAGE, text("q BI /W 8 /H 8 /CS /G /BPC 8 ID \u0000\u0001 EI Q")),
      pdf(PAGE, [
        "<< /Filter [/FlateDecode /FlateDecode] >>",
        deflateSync(text("q BI /W 8 ID \u0000 EI Q")[1]),
      ]),
      pdf(PAGE, text("q\nBI/W 8/H 8/BPC 8 ID \u0000 EI Q")),
      pdf(PAGE, text("q BI % inline\n/W 8 ID \u0000 EI Q")),
      pdf(PAGE, text("q BI\nID \u0000 EI Q")),
      pdf(PAGE, text("q BI\u0000/W 8 ID \u0000 EI Q")),
      pdf(PAGE, text("q 8BI/W 8/H 8 8ID\u00ff\u00d8 EI Q")),
      pdf(PAGE, "<< /Type /XObject /Subtype /Image\u0000/Width 8 >>"),
      pdf(PAGE, "<< /Type /XObject /Subtype\u0000/Image >>"),
      pdf(PAGE, ["<< /Type /ObjStm /N 1 /Filter /FlateDecode >>", deflateSync("4 0 << /AcroForm 5 0 R >>")]),
      pdf(PAGE, TEXT, "<< /Type /EmbeddedFile >>"),
      pdf(PAGE, TEXT, "<< /Type /Annot /Subtype /FreeText /Contents (IBAN DE89) >>"),
      pdf(PAGE, TEXT, "<< /Type /Annot /Subtype /Ink /InkList [[1 2 3 4]] >>"),
      pdf(PAGE, TEXT, "<< /Type /Annot /Subtype /Highlight /Contents (IBAN DE89) >>"),
      pdf(PAGE, TEXT, "<< /Type /Annot /Subtype /Link /AP << /N 9 0 R >> >>"),
      pdf(PAGE, TEXT, "<< /Type /Font /Subtype /Type3 >>"),
      pdf(PAGE, TEXT, "<< /Type /XObject /Subtype % a comment\n/Image >>"),
      pdf(PAGE, TEXT, "<< /Type /XObject /Subtype 9 0 R >>"),
      pdf(PAGE, ["<< /Filter /ASCII85Decode >>", Buffer.from('87cURD]i,"Ebo80~>')]),
      pdf(PAGE, ["<< /Filter 9 0 R >>", Buffer.from("BT (x) Tj ET")], "[/FlateDecode /LZWDecode]"),
      pdf(PAGE, TEXT, "<< /Filter /Standard /V 2 >>", "<< /Encrypt 4 0 R >>"),
      pdf(PAGE, ["<< >>", Uint8Array.of(0x00, 0xff, 0x13, 0x88)]),
    ];
    for (const [i, bytes] of flagged.entries()) expect(pdfHidesText(bytes), `case ${i}`).toBe(true);
  });

  it("doesn't let the dictionary say what a compressed stream holds", () => {
    const inline = deflateSync("q BI /W 8 /H 8 /CS /G /BPC 8 ID \u0000\u0001 EI Q");
    for (const dictionary of [
      "<< /Filt#65r /FlateDecode >>",
      "<< /Filter % comment\n/FlateDecode >>",
      "<< /Filter /FlateDecode /Xobj 1 >>",
      "<< /Filter 9 0 R >>",
    ])
      expect(pdfHidesText(pdf(PAGE, [dictionary, inline])), dictionary).toBe(true);
    const bare = Buffer.concat([
      Buffer.from("%PDF-1.7\n1 0 obj\n<< >>\nstream\r"),
      inline,
      Buffer.from("\nendstream"),
    ]);
    expect(pdfHidesText(bare)).toBe(true);
  });

  it("passes an xref stream packed with a predictor, as writers make them", () => {
    const xref =
      "<< /Type /XRef /W [1 2 1] /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >> >>";
    expect(pdfHidesText(pdf(PAGE, TEXT, [xref, deflateSync(Uint8Array.of(2, 1, 0, 16, 0))]))).toBe(false);
  });

  it("doesn't take what a page prints for PDF syntax", () => {
    const transcript = "BT (SAT/AP courses) Tj (Business Intelligence BI 101, Student ID: N2026001) Tj ET";
    expect(pdfHidesText(pdf(PAGE, text(transcript)))).toBe(false);
    expect(pdfHidesText(pdf(PAGE, TEXT, "<< /Title (My /Image and /AP notes) >> % /AcroForm"))).toBe(false);
    expect(
      pdfHidesText(pdf(PAGE, TEXT, String.raw`<< /Title (nested (parens) and \) escaped /Image) >>`)),
    ).toBe(false);
  });

  it("doesn't take metadata for structure", () => {
    for (const title of ["Data stream processing", "Ends with %%EOF", "Linearized /Linearized 1"])
      expect(pdfHidesText(pdf(PAGE, TEXT, `<< /Title (${title}) >>`)), title).toBe(false);
    const xmp = Buffer.from(
      '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?><dc:title>SAT/AP Scores :(</dc:title>',
    );
    expect(pdfHidesText(pdf(PAGE, TEXT, ["<< /Type /Metadata /Subtype /XML >>", xmp]))).toBe(false);
    expect(
      pdfHidesText(
        pdf(PAGE, TEXT, ["<< /Type /Metadata /Subtype /XML /Filter /FlateDecode >>", deflateSync(xmp)]),
      ),
    ).toBe(false);
  });

  it("doesn't lose the streams after a string a writer left unclosed", () => {
    const image = [
      "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /DCTDecode >>",
      Buffer.from([0xff, 0xd8]),
    ] as const;
    expect(pdfHidesText(pdf(String.raw`<< /Author (C:\Users\Registrar\) >>`, PAGE, TEXT, image))).toBe(true);
    expect(
      pdfHidesText(pdf("<< /Title (unclosed >>", PAGE, TEXT, ["<< >>", deflateSync("BT (x) Tj ET")])),
    ).toBe(true);
  });

  it("doesn't lose what comes after a string left open at the end", () => {
    const stray = String.raw`<< /Author (C:\Users\Registrar\) >>`;
    expect(pdfHidesText(pdf(PAGE, TEXT, stray, "<< /Type /Annot /Subtype /Widget /V (DE89) >>"))).toBe(true);
    const packed = deflateSync(`4 0 5 30 << /Author (C:\\x\\) >> << /Subtype /Widget >>`);
    expect(pdfHidesText(pdf(PAGE, TEXT, ["<< /Type /ObjStm /N 2 /Filter /FlateDecode >>", packed]))).toBe(
      true,
    );
  });

  it("flags an incrementally saved PDF, whose older revisions it never read", () => {
    const twice = Buffer.concat([pdf(PAGE, TEXT), Buffer.from("4 0 obj\n<< >>\nendobj\n%%EOF\n")]);
    expect(pdfHidesText(twice)).toBe(true);
    const linearized = Buffer.concat([pdf("<< /Linearized 1 >>", PAGE, TEXT), Buffer.from("%%EOF\n")]);
    expect(pdfHidesText(linearized)).toBe(false);
    const later = Buffer.concat([pdf(PAGE, "<< /Linearized 1 >>", TEXT), Buffer.from("%%EOF\n")]);
    expect(pdfHidesText(later)).toBe(true);
  });

  it("answers on a file of thirty thousand streams after a single header", () => {
    const streams = "<< >>\nstream\nq Q\nendstream\n".repeat(32_000);
    const many = Buffer.from(
      `%PDF-1.7\n1 0 obj\n<< /Type /Page /Contents 1 0 R >>\n${streams}endobj\n%%EOF\n`,
    );
    expect(typeof pdfTextUnseen(many)).toBe("boolean");
    expect(pdfJpegs(many)).toEqual([]);
  });

  it("answers on content lists that never close, and on dictionaries that repeat a key thousands of times", () => {
    const open = Buffer.from(`%PDF-1.7\n1 0 obj\n<< ${"/Contents [ ".repeat(64_000)}>>\nendobj\n%%EOF\n`);
    expect(typeof pdfTextUnseen(open)).toBe("boolean");
    const repeated = "<< /Type /XObject" + " /A 1".repeat(12_000) + " >>";
    const objects = Array.from(
      { length: 100 },
      (_, i) => `${i + 2} 0 obj\n${repeated}\nstream\nq Q\nendstream\nendobj\n`,
    );
    const keys = Buffer.from(
      `%PDF-1.7\n1 0 obj\n<< /Type /Page /Contents 2 0 R >>\nendobj\n${objects.join("")}%%EOF\n`,
    );
    expect(typeof pdfTextUnseen(keys)).toBe("boolean");
  });

  it("answers on a megabyte of object headers that never open a dictionary's close", () => {
    expect(typeof pdfHidesText(Buffer.from(`%PDF-1.7\n${"1 0 obj<<".repeat(110_000)}\n%%EOF\n`))).toBe(
      "boolean",
    );
  });

  it("answers on a page of two hundred thousand BI operators after an inline image", () => {
    const content = `BT (CV) Tj ET q BI /W 1 /H 1 /BPC 8 /CS /G ID x EI Q ${"BI ".repeat(200_000)}`;
    expect(typeof pdfTextUnseen(pdf(PAGE, text(content)))).toBe("boolean");
  });

  it("answers on a stream of objects whose header runs to millions of pairs", () => {
    const pairs = deflateSync("12 34 ".repeat(2_000_000));
    for (const dictionary of [
      "<< /Type /ObjStm /N 1 /First 12000000 /Filter /FlateDecode >>",
      "<< /N 1 /First 12000000 /Filter /FlateDecode >>",
    ])
      expect(typeof pdfTextUnseen(pdf(PAGE, TEXT, [dictionary, pairs]))).toBe("boolean");
  });

  it("answers on a token of ten million characters, in a page and in a name", () => {
    expect(pdfTextUnseen(pdf(PAGE, text(`BT (x) Tj ET ${"A".repeat(10_000_000)}`)))).toBe(false);
    expect(typeof pdfHidesText(pdf(PAGE, TEXT, `<< /${"A".repeat(10_000_000)} 1 >>`))).toBe("boolean");
  });

  it("takes a file of more streams than thousands of pages hold for one built to spend memory", () => {
    const streams = Array.from(
      { length: 10_002 },
      (_, i) => `${i + 2} 0 obj\n<< /Length 3 >>\nstream\nq Q\nendstream\nendobj\n`,
    );
    const many = Buffer.from(
      `%PDF-1.7\n1 0 obj\n<< /Type /Page /Contents 2 0 R >>\nendobj\n${streams.join("")}%%EOF\n`,
    );
    expect(pdfTextUnseen(many)).toBe(true);
  });

  it("takes a file of a quarter of a million strings for one built to spend memory, and says so at once", () => {
    const strings = Buffer.from(`%PDF-1.7\n1 0 obj\n<< ${"() ".repeat(250_000)}>>\nendobj\n%%EOF\n`);
    expect([pdfHidesText(strings), pdfTextUnseen(strings)]).toEqual([true, true]);
    const packed = pdf(PAGE, [
      "<< /Filter /FlateDecode >>",
      deflateSync(Buffer.concat([Buffer.from([0xff]), Buffer.from("() ".repeat(250_000))])),
    ]);
    expect(pdfHidesText(packed)).toBe(true);
  });

  it("judges a long run of comment marks after BI", () => {
    expect(pdfHidesText(pdf(PAGE, text(`q BI${"%".repeat(50_000)}`)))).toBe(false);
  });

  it("stops inflating at a limit, and counts that as hiding text", () => {
    const bomb = deflateSync(Buffer.alloc(17 * 1024 * 1024));
    expect(pdfHidesText(pdf(PAGE, ["<< /Filter /FlateDecode >>", bomb]))).toBe(true);
  });
});

describe("pdfTextUnseen", () => {
  const image = [
    "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /DCTDecode >>",
    Buffer.from([0xff, 0xd8]),
  ] as const;

  const DRAWN = "<< /Type /Page /Contents 2 0 R /Resources << /XObject << /Im1 3 0 R >> >> >>";

  it("passes text a page prints beside a picture, as software writes a CV or a transcript with a crest", () => {
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, ["<< >>", Buffer.from("BT 0 Tr (x) Tj ET")], image))).toBe(false);
    const ascii85 = [
      "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter [/ASCII85Decode /FlateDecode] >>",
      Buffer.from("Gar~>"),
    ] as const;
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, ascii85))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, text("BT (BI analyst, ID verification systems) Tj ET"), image))).toBe(
      false,
    );
    const link =
      "<< /Type /Annot /Subtype /Link /Contents (My portfolio) /A << /URI (https://example.edu) >> >>";
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, link))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, jpx("/JPXDecode")))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, jpx("[/JPXDecode]")))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN.replace("2 0 R", "2 0R"), TEXT, image))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, reportlab("BT /F1 12 Tf (Semester 1 GPA 3.1) Tj ET"), image))).toBe(
      false,
    );
    expect(pdfTextUnseen(pdf(DRAWN, reportlab("BT 3 Tr (x) Tj ET"), image))).toBe(true);
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, "<< /Title (Nadia Karim CV | endstream project) >>"))).toBe(
      false,
    );
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, "<< /Title (PDF work with 12 0 obj headers) >>"))).toBe(
      false,
    );
    const inline = (after: string) =>
      text(`q BI /W 1 /H 1 /BPC 8 /CS /G ID \u0028\u00ff EI Q BT /F1 12 Tf ${after} (CV) Tj ET`);
    expect(pdfTextUnseen(pdf(DRAWN, inline(""), image))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, inline("3 Tr"), image))).toBe(true);
    const powerBi = (after: string) =>
      text(
        `BT (Skills: Power BI, SQL) Tj ET q BI /W 1 /H 1 /BPC 8 /CS /DeviceRGB /F [/A85 /DCT] ID\ns4IA0\nEI(8O~\n>\nEI\nQ BT /F1 12 Tf ${after} (CV) Tj ET`,
      );
    expect(pdfTextUnseen(pdf(DRAWN, powerBi(""), image))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, powerBi("3 Tr"), image))).toBe(true);
    expect(pdfTextUnseen(pdf(DRAWN, text("BT (Built a PDF /Contents array reader) Tj ET"), image))).toBe(
      false,
    );
    const printed = Buffer.from("BT /F1 12 Tf (Kafka endstream consumers) Tj ET");
    expect(pdfTextUnseen(pdf(DRAWN, ["<< >>", printed], image))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, ["<< /Length 4 0 R >>", printed], image, `${printed.length}`))).toBe(
      false,
    );
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, "<< /Subject (PDF obj and stream parsing) >>"))).toBe(false);
    const subject = "<< /Subject (PDF parsing workshop: tracing 12 0 obj and stream offsets) >>";
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, subject))).toBe(false);
    const lookup = "BT /F1 12 Tf (Implemented /Subtype 5 0 R lookup for PDF imports.) Tj ET";
    expect(pdfTextUnseen(pdf(DRAWN, text(lookup), image))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, ["<< >>", Buffer.from(lookup)], image))).toBe(false);
    const xmp = `<?xpacket begin=""?><dc:description>${lookup}; /Contents arrays</dc:description>`;
    const metadata = ["<< /Type /Metadata /Subtype /XML /Filter /FlateDecode >>", deflateSync(xmp)] as const;
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, metadata))).toBe(false);
    const rdf = [
      "<< /Type /Metadata /Subtype /XML >>",
      Buffer.from(`<rdf:RDF>${lookup}; /Contents arrays</rdf:RDF>`),
    ] as const;
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, rdf))).toBe(false);
    const title = deflateSync("9 0 (Nadia Karim CV)");
    expect(
      pdfTextUnseen(
        pdf(DRAWN, TEXT, image, ["<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode >>", title]),
      ),
    ).toBe(false);
    const qdf = deflateSync("9 0\n%% Object stream: object 9, index 0\n(Nadia Karim CV)");
    const qdfStream = ["<< /Type /ObjStm /N 1 /First 40 /Filter /FlateDecode >>", qdf] as const;
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, qdfStream))).toBe(false);
    const sample = Buffer.from(
      "%PDF-1.4\n1 0 obj\n<< /Type /Page /Contents 2 0 R >>\nendobj\n2 0 obj\n<< /Length 17 >>\nstream\nBT 3 Tr (x) Tj ET\nendstream\nendobj\n%%EOF\n",
    );
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, ["<< /Type /EmbeddedFile >>", sample]))).toBe(false);
    const typed = "<< /Subtype /application#2Fpdf /Type /EmbeddedFile >>";
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, [typed, sample]))).toBe(false);
    const spec = "<< /Type /Filespec /F (sample.pdf) /EF << /F 4 0 R >> >>";
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, ["<< >>", sample], spec))).toBe(false);
    const packed = deflateSync("9 0 << /Subject (Audited PDF /Contents references) >>");
    const objects = ["<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode >>", packed] as const;
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, objects))).toBe(false);
    const plain = ["<< >>", Buffer.from("BT /F1 12 Tf (Wrote a parser for 12 0 obj headers) Tj ET")] as const;
    expect(pdfTextUnseen(pdf(DRAWN, plain, image))).toBe(false);
    expect(pdfTextUnseen(pdf(DRAWN, TEXT, image, "<< /Title (My livestream obj viewer) >>"))).toBe(false);
    expect(pdfTextUnseen(Buffer.concat([pdf(DRAWN, TEXT, image), pdf("<< >>", "<< >>", image)]))).toBe(false);
    expect(pdfTextUnseen(pdf(PAGE, TEXT, image))).toBe(true);
    const logo = new Uint8Array(
      readFileSync(join(import.meta.dirname, "../../../fixtures/scans/transcript-logo.pdf")),
    );
    expect([pdfHidesText(logo), pdfTextUnseen(logo)]).toEqual([true, false]);
    expect(
      pdfTextUnseen(pdf(DRAWN, text("BT (render mode 3 Tr is invisible) Tj 2 Tr +0 Tr 6.0 Tr ET"), image)),
    ).toBe(false);
    const headshot = [
      "<< /Type /XObject /Subtype /Image /Width 2400 /Height 2400 /BitsPerComponent 8 /Filter /FlateDecode >>",
      deflateSync(Buffer.alloc(17 * 1024 * 1024)),
    ] as const;
    const page = "<< /Type /Page /Contents 2 0 R /Resources << /XObject << /Im1 3 0 R >> >> >>";
    expect(pdfTextUnseen(pdf(page, TEXT, headshot))).toBe(false);
    expect(pdfTextUnseen(pdf(PAGE, TEXT, headshot))).toBe(true);
    const large = [
      "<< /Type /EmbeddedFile /Filter /FlateDecode >>",
      deflateSync(Buffer.alloc(17 * 1024 * 1024)),
    ] as const;
    expect(pdfTextUnseen(pdf(page, TEXT, image, large))).toBe(false);
  });

  it("flags text a reader never paints: the reading scanning software lays under a page's picture", () => {
    const flagged = [
      pdf(PAGE, text("BT 3 Tr /F1 12 Tf (Semester 1 GPA 3.7) Tj ET"), image),
      pdf(PAGE, ["<< >>", Buffer.from("BT\n3 Tr\n(x) Tj ET")], image),
      pdf(PAGE, text("BT 7 Tr (x) Tj ET"), image),
      pdf(PAGE, text("BT +3 Tr (x) Tj ET"), image),
      pdf(PAGE, text("BT 3.0 Tr (x) Tj ET")),
      pdf(PAGE, text("BT 03 Tr (x) Tj ET")),
      pdf(PAGE, text("BT 1 0 0 1 0 0 Tm 3 Tr (x) Tj ET")),
      pdf(PAGE, text("BT 13 Tr (x) Tj ET")),
      pdf("<< /Type /Page /Contents 2 0 R >>", [
        "<< /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /FlateDecode >>",
        deflateSync("BT 3 Tr (x) Tj ET"),
      ]),
      pdf(
        "<< /Type /Page /Contents 3 0 R >>",
        [
          "<< /Subtype /Form /Resources << /X << /Subtype /Image >> >> /Filter /FlateDecode >>",
          deflateSync("BT 3 Tr (x) Tj ET"),
        ],
        ["<< /Filter /FlateDecode >>", deflateSync("q /Fm1 Do Q")],
      ),
      pdf(PAGE, [
        "<< /Filter /FlateDecode >>",
        deflateSync(`BT 3 Tr (x) Tj ET ${"q Q ".repeat(500)}`).subarray(0, 40),
      ]),
      pdf(
        "<< /Type /Page /Contents 3 0 R >>",
        ["<< /Alt /Subtype /Subtype /Form /Filter /FlateDecode >>", deflateSync("BT 3 Tr (x) Tj ET")],
        ["<< /Filter /FlateDecode >>", deflateSync("q /Fm1 Do Q")],
      ),
      pdf(
        "<< /Type /Page /Contents 3 0 R >>",
        ["<< /Subtype /Image /Subtype /Form /Filter /FlateDecode >>", deflateSync("BT 3 Tr (x) Tj ET")],
        ["<< /Filter /FlateDecode >>", deflateSync("q /Fm1 Do Q")],
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        [
          "<< /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /N 1 /First 4 >>",
          Buffer.from("5 0 << /Type /Page /Contents 4 0 R >>"),
        ],
        ["<< /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 >>", Buffer.from("BT 3 Tr (x) Tj ET")],
      ),
      pdf("<< /Type /Page /Contents [2 0 R 3 0 R] >>", text("BT /F1 12 Tf 3"), text("Tr (x) Tj ET")),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        text("q /Fm1 Do Q"),
        ["<< /Subtype 4 0 R /Length1 9 /Filter /FlateDecode >>", deflateSync("BT 3 Tr (x) Tj ET")],
        "/Form",
      ),
      Buffer.concat([
        pdf("<< /Type /Page /Contents 2 0 R >>", TEXT, [
          "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 >>",
          Buffer.from("BT 3 Tr (x) Tj ET"),
        ]),
        Buffer.from("3 0 obj\n<< /Length 2 >>\nstream\nq Q\nendstream\nendobj\n"),
      ]),
      pdf("<< /Type /Page /Contents 2 0 R >>", TEXT, "<< /Type /Font /Subtype /Type3 >>", [
        "<< /Filter /FlateDecode >>",
        deflateSync("BT 3 Tr (x) Tj ET"),
      ]),
      pdf("<< /Type /Page /Contents 2 0 R >>", text("BT /F1 12 Tf 3Tr 72 700 Td (x) Tj ET")),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        ["<< /Filter [4 0 R] >>", Buffer.from("4254203320547220")],
        "<< >>",
        "/ASCIIHexDecode",
      ),
      pdf("<< /Type /Page /Contents 2 0 R >>", [
        "<< /X << /Filter [/FlateDecode] >> /Filter [/ASCIIHexDecode] >>",
        Buffer.from("4254203320547220"),
      ]),
      pdf("<< /Type /Page /Contents 2 0 R >>", [
        "<< /Filter /FlateDecode /Filter /ASCIIHexDecode >>",
        Buffer.from("4254203320547220"),
      ]),
      Buffer.concat([
        pdf("<< /Type /Page /Contents 2 0 R >>", TEXT, [
          "<< /Type /Metadata /Subtype /XML >>",
          Buffer.from("BT 3 Tr (x) Tj ET"),
        ]),
        Buffer.from("% 9 0 obj << /Type /Page /Contents 3 0 R >> endobj\n"),
      ]),
      pdf("<< /Type /Page /Contents 2 0 R >>", [
        "<< /Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns 4 >> >>",
        deflateSync("BT 3 Tr (x) Tj ET"),
      ]),
      pdf("<< /Type /Page /Contents 2 0 R >>", ["<< /Length 90 >>", Buffer.from("q Q")]),
      pdf("<< /Type /Page /Contents 2 0 R >>", [
        "<< >>",
        Buffer.from("q Q\n5 0 obj << >> stream\nBT 3 Tr (x) Tj ET"),
      ]),
      pdf("<< /Type /Page /Contents 2 0 R >>", TEXT, [
        "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 >>",
        Buffer.from("AB 9 0 obj << >> stream\rBT 3 Tr (x) Tj ET"),
      ]),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        "<< /Title (9 0 obj << >> stream BT 3 Tr (x) Tj ET endstream) >>",
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        ["<< /Type /Metadata /Subtype /XML >>", Buffer.from("BT 3 Tr (x) Tj ET")],
        "<< /Title (9 0 obj << /Type /Page /Contents 3 0 R >> endobj) >>",
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        ["<< /Type /Metadata /Subtype /XML >>", Buffer.from("BT 3 Tr (x) Tj ET")],
        "<< /Title (9 0 obj << /Type /Page /Cont#65nts 3 0 R >> endobj) >>",
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        "<< /Title (9 0obj << >> stream BT 3 Tr (x) Tj ET endstream) >>",
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        ["<< /Type /Metadata /Subtype /XML >>", Buffer.from("BT 3 Tr (x) Tj ET")],
        [
          "<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode >>",
          deflateSync("9 1 (<< /Type /Page /Contents 3 0 R >>)"),
        ],
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        ["<< /Type /Metadata /Subtype /XML >>", Buffer.from("BT 3 Tr (x) Tj ET")],
        ["<< /N 1 /First 4 /Filter /FlateDecode >>", deflateSync("9 1 (<< /Type /Page /Contents 3 0 R >>)")],
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        ["<< /Type /XObject /Subtype /Form /Filter /FlateDecode >>", deflateSync("BT 3 Tr (x) Tj ET")],
        "<< /Type /Filespec /EF << /F 3 0 R >> >>",
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        ["<< /PatternType 1 /PaintType 1 /Filter /FlateDecode >>", deflateSync("BT 3 Tr (x) Tj ET")],
        "<< /Type /Filespec /EF << /F 3 0 R >> >>",
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        ["<< /Type /Metadata /Subtype /XML >>", Buffer.from("BT 3 Tr (x) Tj ET")],
        "<< /Title (50% 9 0 obj << /Type /Page /Contents 3 0 R >> endobj) >>",
      ),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        "<< /Title (9 0 %x\nobj << >> stream BT 3 Tr (x) Tj ET) >>",
      ),
      Buffer.concat([
        pdf("<< /Type /Page /Contents [2 0 R 3 0 R] >>", TEXT, ["<< >>", Buffer.from("q Q")]),
        Buffer.from(
          "3 0 obj\n% 9 0 obj\n<< /Type /Metadata /Subtype /XML >>\nstream\nBT 3 Tr (x) Tj ET\nendstream\nendobj\n",
        ),
      ]),
      pdf(
        "<< /Type /Page /Contents 2 0 R >>",
        TEXT,
        [
          "<< /Type /XRef /Filter /LZWDecode >>",
          Buffer.from("3c3c202f54797065202f50616765202f436f6e74656e74732034203020523e3e>"),
        ],
        ["<< /Type /Metadata /Subtype /XML >>", Buffer.from("BT 3 Tr (x) Tj ET")],
      ),
      pdf("<< /Type /Page /Contents 2 0 R >>", TEXT, [
        "<< /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 >> >> /Subtype /Form >>",
        Buffer.from("BT 3 Tr (x) Tj ET"),
      ]),
      pdf(PAGE, [
        "<< >>",
        Buffer.from("q BI /W 1 /H 1 /BPC 8 /CS /G /X (/F /A85) ID \u0000 EI Q BT 3 Tr (x) Tj ET %~>\n EI"),
      ]),
      pdf(PAGE, ["<< >>", Buffer.from("q BI /W 1 /H 1 /F /AHx /F /AHx ID 00> EI Q BT (x) Tj ET")]),
      pdf(PAGE, [
        "<< >>",
        Buffer.from(
          "q BI /W 1 /H 1 /BPC 8 /CS /G /X (s) /Y /F /A85 /Z ID \u0000 EI Q BT 3 Tr (x) Tj ET %~>\n EI",
        ),
      ]),
      pdf(PAGE, [
        "<< >>",
        Buffer.from("q BI /W 1 /H 1 /BPC 8 /CS /G /F [1 /A85] ID \u0000 EI Q BT 3 Tr (x) Tj ET %~>\n EI"),
      ]),
      pdf(PAGE, [
        "<< >>",
        Buffer.from("q BI /W 1 /H 1 /BPC 8 /CS /G /X /F /A85 1 ID \u0000 EI Q BT 3 Tr (x) Tj ET %~>\n EI"),
      ]),
      pdf(PAGE, ["<< >>", Buffer.from("q BI /W 1 /H 1 /BPC 8 ID ( EI Q BT 3 Tr (x) Tj ET")]),
      pdf("<< /Type /Page /Contents 2 0 R >>", "[3 0 R]", [
        "<< /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /Filter /FlateDecode >>",
        deflateSync("BT 3 Tr (x) Tj ET"),
      ]),
      pdf(
        PAGE,
        ["<< /Filter [/FlateDecode /FlateDecode] >>", deflateSync(text("BT 3 Tr (x) Tj ET")[1])],
        image,
      ),
      pdf(PAGE, ["<< /Filter /ASCII85Decode >>", Buffer.from('87cURD]i,"Ebo80~>')], image),
      pdf(String.raw`<< /Author (C:\Users\Registrar\) >>`, PAGE, TEXT, image),
    ];
    for (const [i, bytes] of flagged.entries()) expect(pdfTextUnseen(bytes), `case ${i}`).toBe(true);
  });
});

describe("pdfHidesText and pdfTextUnseen, on every content of the shapes that once made them crawl", () => {
  const PIECES = [
    "%",
    "BI",
    "BI ",
    "ID",
    "EI",
    " ",
    "\n",
    "\0",
    "(",
    ")",
    "<",
    ">",
    "/",
    "/Subtype",
    "/Image",
    "#61",
    "/W 1 ",
    "q",
    "8",
    "x",
  ];

  it("answers after a drawing operator followed by a long run of any one piece", () => {
    for (const start of ["q BI", "q 8BI", "BT (x) Tj ET", "/Subtype", "q BI /W 1 ID", "q BI ID x EI Q "])
      for (const piece of PIECES) {
        const content = `${start}${piece.repeat(Math.ceil(100_000 / piece.length))}`;
        for (const file of [pdf(PAGE, text(content)), pdf(PAGE, ["<< /Length 1 >>", Buffer.from(content)])]) {
          expect(typeof pdfHidesText(file)).toBe("boolean");
          expect(typeof pdfTextUnseen(file)).toBe("boolean");
        }
      }
  });

  it("finds an inline image wherever it sits among text, and none in text alone (property)", () => {
    const words = fc
      .array(
        fc.constantFrom("BT", "/F1 12 Tf", "72 720 Td", "(Semester 1 GPA 3.1) Tj", "ET", "q", "Q", "\n"),
        {
          maxLength: 30,
        },
      )
      .map((ops) => ops.join(" "));
    fc.assert(
      fc.property(
        words,
        words,
        fc.constantFrom("BI /W 1 /H 1 ID x EI", "BI\n/W 1\nID\nxx\nEI"),
        (before, after, image) => {
          expect(pdfHidesText(pdf(PAGE, text(`${before} ${image} ${after}`)))).toBe(true);
          expect(pdfHidesText(pdf(PAGE, text(`${before} ${after}`)))).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("pdfJpegs", () => {
  it("hands OCR a PDF's JPEGs as they are, and nothing else", () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const image =
      "<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8";
    const found = pdfJpegs(
      pdf(
        PAGE,
        TEXT,
        [`${image} /Filter /DCTDecode >>`, jpeg],
        [`${image} /Filter [/DCTDecode] >>`, jpeg],
        [`${image} /Filter /FlateDecode >>`, deflateSync(Buffer.alloc(4))],
      ),
    );
    expect(found.map((bytes) => [...bytes])).toEqual([[...jpeg], [...jpeg]]);
    // Copies, not views: RPC sends a view's whole buffer, which would be the whole PDF.
    expect(found.map((bytes) => bytes.buffer.byteLength)).toEqual([jpeg.length, jpeg.length]);
    const scans = join(import.meta.dirname, "../../../fixtures/scans");
    expect(
      pdfJpegs(readFileSync(join(scans, "transcript-scan.pdf"))).map((bytes) => [...bytes.subarray(0, 3)]),
    ).toEqual([[0xff, 0xd8, 0xff]]);
    expect(pdfJpegs(readFileSync(join(scans, "transcript-logo.pdf")))).toEqual([]);
  });
});

describe("photoImages", () => {
  const scans = join(import.meta.dirname, "../../../fixtures/scans");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
  const page = ["<< /Type /XObject /Subtype /Image /Filter /DCTDecode >>", jpeg] as const;

  it("hands the agent a photo as itself, and a scanned transcript as its page images", () => {
    const photo = readFileSync(join(scans, "passport-photo.jpg"));
    expect(photoImages("image/jpeg", photo)).toEqual({
      images: [{ data: photo.toString("base64"), mimeType: "image/jpeg" }],
    });
    const scan = readFileSync(join(scans, "transcript-scan.pdf"));
    const shown = photoImages("application/pdf", scan);
    expect(shown).toEqual({
      images: pdfJpegs(scan).map((bytes) => ({
        data: Buffer.from(bytes).toString("base64"),
        mimeType: "image/jpeg",
      })),
    });
    expect("images" in shown && shown.images.length).toBe(1);
  });

  it("refuses a PDF with no page images, and says when a scan has more pages than it hands over", () => {
    expect(photoImages("application/pdf", readFileSync(join(scans, "transcript-logo.pdf")))).toHaveProperty(
      "error",
    );
    const eight = photoImages("application/pdf", pdf(PAGE, ...Array.from({ length: 8 }, () => page)));
    expect(eight).not.toHaveProperty("left");
    const nine = photoImages("application/pdf", pdf(PAGE, ...Array.from({ length: 9 }, () => page)));
    expect("images" in nine && nine.images.length).toBe(8);
    expect(nine).toHaveProperty("left");
  });
});

const lastHeader = (line: string) =>
  chunkNote(note(`${IELTS}\n${"Detail. ".repeat(LONG_BODY / 8)}\n${line}\n\nText.\n`)).at(-1)?.header;

describe("chunkNote", () => {
  it("a short note is one chunk: its fields as written, then its body, under a header", () => {
    const [chunk, ...rest] = chunkNote(note(IELTS));
    expect(rest).toEqual([]);
    expect(chunk).toEqual({
      family: "sensitive",
      header: "[TestScore · IELTS Academic, November 2026]",
      text: "overall 8.0, sections: listening 8.5, writing 7.0, trf number 26GB001234KARN001A\n\n## Notes\n\nTook the computer-delivered test.",
    });
  });

  it("reads H2 headings as CommonMark does, in time linear in the line", () => {
    expect(lastHeader("## Plan ##")).toBe("[TestScore · IELTS Academic, November 2026 › Plan]");
    expect(lastHeader("## C#")).toBe("[TestScore · IELTS Academic, November 2026 › C#]");
    expect(lastHeader(`## ${" ".repeat(50_000)}x`)).toBe("[TestScore · IELTS Academic, November 2026 › x]");
  });

  it("reads a value an alias repeats", () => {
    const raw =
      "---\ntype: TestScore\noverall: &band 8.0\nsections: {writing: *band, listening: 8.5}\nlater: *band\n---\n";
    expect(chunkNote(note(raw))[0]?.text).toBe(
      "overall 8.0, sections: writing 8.0, listening 8.5, later 8.0",
    );
  });

  it("a long note is cut at its H2 headings, but not at one inside a code fence", () => {
    const filler = "Detail. ".repeat(LONG_BODY / 8);
    const raw = `${IELTS}\nEarlier lines.\n\n## Plan\n\n${filler}\n\n\`\`\`\n## not a heading\n\`\`\`\n## Questions\n\nAPS original?\n`;
    expect(chunkNote(note(raw)).map((c) => [c.header, c.text.slice(0, 20)])).toEqual([
      ["[TestScore · IELTS Academic, November 2026]", "overall 8.0, section"],
      ["[TestScore · IELTS Academic, November 2026 › Notes]", "Took the computer-de"],
      ["[TestScore · IELTS Academic, November 2026 › Plan]", "Detail. Detail. Deta"],
      ["[TestScore · IELTS Academic, November 2026 › Questions]", "APS original?"],
    ]);
    expect(chunkNote(note(raw))[2]?.text).toContain("## not a heading");
  });
});

describe("chunkFile", () => {
  it("one chunk per page with text, named by kind and page", () => {
    const pages = splitPages(TO_MARKDOWN_TRANSCRIPT) ?? [];
    expect(chunkFile({ sha256: "ab", kind: "transcript" }, pages).map((c) => [c.header, c.page])).toEqual([
      ["[transcript · page 1]", 1],
      ["[transcript · page 3]", 3],
    ]);
  });
});

describe("quantize", () => {
  it("keeps a unit vector's direction in int8, one byte per component", () => {
    const raw = Array.from({ length: 1024 }, (_, i) => Math.sin(i * 12.9898) * 0.05);
    const norm = Math.hypot(...raw);
    const unit = raw.map((x) => x / norm);
    const q = quantize(unit);
    expect(q.byteLength).toBe(1024);
    const back = Array.from(dequantize(q));
    const cosine = back.reduce((sum, x, i) => sum + x * (unit[i] ?? 0), 0) / Math.hypot(...back);
    expect(cosine).toBeGreaterThan(0.999);
    expect(Math.max(...back.map(Math.abs))).toBe(127);
  });
});
