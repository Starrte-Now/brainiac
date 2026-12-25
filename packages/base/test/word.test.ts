import { readFileSync } from "node:fs";
import { join } from "node:path";

import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { readWord } from "../src/word.ts";
import { docx, links, part, p, r, zip } from "./docx.ts";

const repeated = (xml: string, times: number) => xml.repeat(times);
/** A font's header and the names of its first tables, scrambled where Word scrambles them. */
const FONT = "?".repeat(44) + ["cmap", "glyf", "head"].map((name) => name.padEnd(16, "?")).join("");
const noted = (times: number, text: string) =>
  part(
    "footnotes",
    Array.from({ length: times }, (_, i) => `<w:footnote w:id="${i}">${text}</w:footnote>`).join(""),
  );
const wrapped = (inside: string) => `<w:p>${r("Seen")}${inside}</w:p>`;
const asked = (type: string) => ({
  "word/_rels/fontTable.xml.rels": links([["f", type, "fonts/font1.ttf"]]),
});
const photo = (megabytes: number) => {
  const bytes = new Uint8Array(megabytes * 1024 * 1024);
  bytes.set([0xff, 0xd8, 0xff]);
  return bytes;
};
const symbol = (font: string, char: string) =>
  docx(wrapped(`<w:r><w:sym w:font="${font}" w:char="${char}"/></w:r>`));
const row = (...cells: ReadonlyArray<string>) => `<w:tr>${cells.join("")}</w:tr>`;
const cell = (inside: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr>${inside}</w:tc>`;

const pagesOf = (...args: Parameters<typeof docx>) => readWord(docx(...args))?.pages;

describe("what a Word file prints", () => {
  it("reads the sample CV", () => {
    const cv = join(import.meta.dirname, "../../../fixtures/people/aisha/final FINAL cv (2).docx");
    const word = readWord(readFileSync(cv));
    expect(word?.pages).toEqual([
      [
        "Aisha Rahmani",
        "aisha@example.org",
        "Education",
        "MBBS, Meridian Medical College, 2022 to now",
        "Volunteering",
        "Community clinic, two evenings a week since 2023",
      ].join("\n\n"),
    ]);
    expect(word).toMatchObject({ more: false, pictures: [] });
  });

  it("keeps a table's rows whole, its merged cells in place, and what a cell holds in it", () => {
    const table = `<w:tbl>${[
      row(cell(p("Course")), cell(p("Grade")), cell(p("Credits"))),
      row(cell(p("Linear") + p("algebra")), cell(p("A|B")), cell(p("4"))),
      row(cell(p("Total"), '<w:gridSpan w:val="2"/>'), cell(p("4"))),
      row(cell(p("Honours"), '<w:vMerge w:val="restart"/>'), cell(p("Yes")), cell(p(""))),
      row(cell(p(""), "<w:vMerge/>"), cell(p("2024")), cell(p(""))),
    ].join("")}</w:tbl>`;
    expect(pagesOf(p("Transcript") + table)).toEqual([
      [
        "Transcript",
        "",
        "| Course | Grade | Credits |",
        "| --- | --- | --- |",
        String.raw`| Linear<br>algebra | A\|B | 4 |`,
        "| Total |  | 4 |",
        "| Honours | Yes |  |",
        "|  | 2024 |  |",
      ].join("\n"),
    ]);
    // A CV's two columns are a table to Word, and prose to everyone else.
    const columns = `<w:tbl>${row(
      cell(
        p("Skills") +
          "abcde"
            .split("")
            .map((c) => p(c))
            .join(""),
      ),
      cell(p("Work")),
    )}</w:tbl>`;
    expect(pagesOf(columns)).toEqual(["Skills\n\na\n\nb\n\nc\n\nd\n\ne\n\nWork"]);
  });

  it("tells headings, lists, links, notes and powers as markdown does", () => {
    const styles = part(
      "styles",
      `<w:style w:styleId="H"><w:name w:val="heading 2"/></w:style>
       <w:style w:styleId="Mine"><w:name w:val="Mine"/><w:basedOn w:val="H"/></w:style>`,
    );
    const notes = part(
      "footnotes",
      `<w:footnote w:id="0">${p("")}</w:footnote><w:footnote w:id="2">${p("By rank.")}</w:footnote>`,
    );
    const body = [
      p("Work", '<w:pStyle w:val="Mine"/>'),
      p("First", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="3"/></w:numPr>'),
      p("Inner", '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr>'),
      `<w:p><w:hyperlink r:id="site">${r("My site")}</w:hyperlink>${r(", ")}<w:hyperlink r:id="mail">${r("nadia.karim@example.edu")}</w:hyperlink></w:p>`,
      `<w:p>${r("Top of 10")}${r("3", '<w:vertAlign w:val="superscript"/>')}<w:r><w:footnoteReference w:id="2"/></w:r></w:p>`,
      `<w:p><m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath></w:p>`,
    ].join("");
    const word = readWord(
      docx(body, { "word/styles.xml": styles, "word/footnotes.xml": notes }, [
        ["site", "hyperlink", "https://example.org/me", "external"],
        ["mail", "hyperlink", "mailto:nadia.karim@example.edu", "external"],
      ]),
    );
    expect(word?.pages).toEqual([
      [
        "## Work",
        "- First",
        "  - Inner",
        "[My site](https://example.org/me), nadia.karim@example.edu",
        "Top of 10^3[^2]",
        "1/2",
        "[^2]: By rank.",
      ].join("\n\n"),
    ]);
    expect(word?.more).toBe(false);
  });

  it("turns a page where Word did, and never inside a table", () => {
    const broken = "<w:r><w:lastRenderedPageBreak/></w:r>";
    const body = [
      p("One"),
      `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`,
      `<w:p>${broken}${r("Two")}</w:p>`,
      `<w:tbl>${row(cell(p("a")), cell(p("b")))}${row(cell(`<w:p>${broken}${r("c")}</w:p>`), cell(`<w:p>${broken}${r("d")}</w:p>`))}${row(cell(`<w:p>${broken}${r("e")}</w:p>`), cell(p("f")))}</w:tbl>`,
      p("Three"),
    ].join("");
    expect(pagesOf(body)).toEqual([
      "One",
      "Two\n\n| a | b |\n| --- | --- |\n| c | d |\n| e | f |",
      "",
      "Three",
    ]);
  });

  it("tells a header and a footer once, and a text box after its paragraph", () => {
    const box = `<w:txbxContent>${p("In a box")}</w:txbxContent>`;
    const body = [
      `<w:p>${r("Body")}<w:r><mc:AlternateContent><mc:Choice>${box}</mc:Choice><mc:Fallback>${box}</mc:Fallback></mc:AlternateContent></w:r></w:p>`,
      '<w:sectPr><w:headerReference r:id="h"/><w:headerReference r:id="h2"/><w:footerReference r:id="f"/></w:sectPr>',
    ].join("");
    const word = readWord(
      docx(
        body,
        {
          "word/header1.xml": part("hdr", p("Nadia Karim, +44 20 7946 0000")),
          "word/header2.xml": part("hdr", p("Nadia Karim, +44 20 7946 0000")),
          "word/footer1.xml": part("ftr", p("Page 1")),
        },
        [
          ["h", "header", "header1.xml"],
          ["h2", "header", "header2.xml"],
          ["f", "footer", "footer1.xml"],
        ],
      ),
    );
    expect(word).toMatchObject({
      pages: ["Nadia Karim, +44 20 7946 0000\n\nBody\n\nIn a box\n\nPage 1"],
      more: false,
    });
  });
});

describe("what a Word file holds beyond what it prints", () => {
  const IBAN = "DE89 3704 0044 0532 0130 00";
  const styles = part(
    "styles",
    '<w:style w:styleId="Gone"><w:rPr><w:vanish/></w:rPr></w:style><w:style w:styleId="Child"><w:basedOn w:val="Gone"/></w:style>',
  );
  it.each<[string, Buffer]>([
    [
      "a comment",
      docx(p("Seen"), {
        "word/comments.xml": part("comments", `<w:comment w:id="1">${p(IBAN)}</w:comment>`),
      }),
    ],
    ["deleted text", docx(wrapped(`<w:del><w:r><w:delText>${IBAN}</w:delText></w:r></w:del>`))],
    ["text moved away", docx(wrapped(`<w:moveFrom>${r(IBAN)}</w:moveFrom>`))],
    ["hidden text", docx(wrapped(r(IBAN, "<w:vanish/>")))],
    [
      "text a style hides",
      docx(wrapped(r(IBAN, '<w:rStyle w:val="Child"/>')), { "word/styles.xml": styles }),
    ],
    [
      "a paragraph a style hides",
      docx(p("Seen") + p(IBAN, '<w:pStyle w:val="Gone"/>'), { "word/styles.xml": styles }),
    ],
    [
      "a note nothing refers to",
      docx(p("Seen"), {
        "word/footnotes.xml": part("footnotes", `<w:footnote w:id="1">${p(IBAN)}</w:footnote>`),
      }),
    ],
    ["a second document", docx(p("Seen"), { "word/document2.xml": part("document", p(IBAN)) })],
    ["a header no page uses", docx(p("Seen"), { "word/header9.xml": part("hdr", p(IBAN)) })],
    ["a cell under a merged one", docx(`${p("Seen")}<w:tbl>${row(cell(p(IBAN), "<w:vMerge/>"))}</w:tbl>`)],
  ])("%s reaches the checks and no page", (_, file) => {
    const word = readWord(file);
    expect(word).toMatchObject({ pages: ["Seen"], more: true });
    expect(word?.all).toContain(IBAN);
  });

  it.each<[string, Buffer]>([
    ["a field's code", docx(wrapped(`<w:r><w:instrText>${IBAN}</w:instrText></w:r>`))],
    [
      "a property",
      docx(p("Seen"), {
        "docProps/custom.xml": `<Properties><property name="a">${IBAN}</property></Properties>`,
      }),
    ],
    ["a picture's description", docx(wrapped(`<w:r><wp:docPr descr="${IBAN}"/></w:r>`))],
    ["a remark in its XML", docx(`${p("Seen")}<!--${IBAN}-->`)],
    [
      "the older telling of a shape",
      docx(
        wrapped(
          `<w:r><mc:AlternateContent><mc:Choice/><mc:Fallback>${r(IBAN)}</mc:Fallback></mc:AlternateContent></w:r>`,
        ),
      ),
    ],
  ])("%s reaches the checks, and hides nothing", (_, file) => {
    const word = readWord(file);
    expect(word).toMatchObject({ pages: ["Seen"], more: false });
    expect(word?.all).toContain(IBAN);
  });

  it("counts anything it can't read as more, and hands its photos over", () => {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 1, 2, 3);
    expect(readWord(docx(p("Seen"), { "word/media/image1.jpeg": jpeg }))).toMatchObject({
      more: true,
      pictures: [jpeg],
    });
    const chart = '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>';
    for (const file of [
      docx(p("Seen"), { "word/vbaProject.bin": "macro" }),
      docx(p("Seen"), { "word/embeddings/book.xlsx": "PK" }),
      docx(p("Seen"), { "word/charts/chart1.xml": chart }),
      docx(p("Seen"), {}, [["i", "image", "https://example.org/a.png", "external"]]),
      docx(p("Seen"), {}, [], "between two parts"),
      docx(`${p("Seen")}<w:altChunk r:id="x"/>`),
    ])
      expect(readWord(file)).toMatchObject({ pages: ["Seen"], more: true, pictures: [] });
  });

  it("takes a part for a font only when it is one, and is used as one", () => {
    for (const file of [
      docx(p("Seen"), { "word/fonts/font1.ttf": FONT }),
      docx(p("Seen"), { ...asked("image"), "word/fonts/font1.ttf": FONT }),
      docx(p("Seen"), { ...asked("font"), "word/fonts/font1.ttf": "DE89 3704 0044 0532 0130 00".repeat(9) }),
    ])
      expect(readWord(file)).toMatchObject({ more: true });
    expect(readWord(docx(p("Seen"), { ...asked("font"), "word/fonts/font1.ttf": FONT }))).toMatchObject({
      more: false,
    });
  });

  it("holds its photos to 20 MB together", () => {
    const word = readWord(docx(p("Seen"), { "a.jpg": photo(12), "b.jpg": photo(12), "c.jpg": photo(1) }));
    expect(word?.pictures.map(({ length }) => length / 1024 / 1024)).toEqual([12, 1]);
  });

  it("knows a tick from an empty box, and says so when it can't tell a symbol", () => {
    expect(readWord(symbol("Wingdings", "F0FE"))).toMatchObject({ pages: ["Seen\u2611"], more: false });
    expect(readWord(symbol("Wingdings", "F0A8"))).toMatchObject({ pages: ["Seen\u25FB"], more: false });
    expect(readWord(symbol("Symbol", "F033"))).toMatchObject({ pages: ["Seen\uFFFD"], more: true });
  });

  it("isn't put off by what every Word file has", () => {
    const theme = '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office"/>';
    const file = docx(
      wrapped(r(" too", '<w:vanish w:val="0"/>')) + p("", "<w:rPr><w:vanish/></w:rPr>"),
      {
        "word/theme/theme1.xml": theme,
        "word/comments.xml": part("comments", ""),
        "word/_rels/fontTable.xml.rels": links([["f", "font", "fonts/font1.odttf"]]),
        "word/fonts/font1.odttf": FONT,
        "docProps/app.xml": "<Properties><Pages>1</Pages></Properties>",
      },
      [["t", "attachedTemplate", "file:///C:/Normal.dotm", "external"]],
    );
    expect(readWord(file)).toMatchObject({ pages: ["Seen too"], more: false });
  });
});

describe("a Word file that isn't whole", () => {
  const whole = docx(p("Seen"));
  it.each<[string, Uint8Array]>([
    ["nothing", new Uint8Array()],
    ["another kind of file", Buffer.from("%PDF-1.7\nletter")],
    [
      "a protected one, which isn't a zip",
      Uint8Array.of(0xd0, 0xcf, 0x11, 0xe0, ...Array.from({ length: 64 }, () => 0)),
    ],
    ["one cut short", whole.subarray(0, whole.length - 30)],
    ["a zip with no document", zip({ "a.xml": "<a/>" })],
    ["broken XML", docx("<w:p>")],
    ["an entity of its own", docx(p("Seen"), { "x.xml": '<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>' })],
    ["another encoding", docx(p("Seen"), { "x.xml": '<?xml version="1.0" encoding="UTF-7"?><a/>' })],
    ["two parts by one name", docx(p("Seen"), { "WORD/document.xml": part("document", "") })],
    ["a bomb", docx(p("Seen"), { "x.xml": `<a>${" ".repeat(17 * 1024 * 1024)}</a>` })],
    ["too much text", docx(p("a".repeat(3 * 1024 * 1024)))],
    ["elements in elements", docx("<w:sdt>".repeat(300) + "</w:sdt>".repeat(300))],
  ])("%s is unread", (_, bytes) => {
    expect(readWord(bytes)).toBeUndefined();
  });

  const chain = Array.from(
    { length: 20_000 },
    (_, i) => `<w:style w:styleId="${i}"><w:basedOn w:val="${i + 1}"/></w:style>`,
  ).join("");
  const site = `https://example.org/${"b".repeat(2000)}`;
  // Read the slow way, any of these takes minutes, which the runner stops.
  it.each<[string, number, Parameters<typeof docx>]>([
    ["millions of spaces", 0, [p(" ".repeat(4_000_000))]],
    [
      "one long note, referred to everywhere",
      140_006,
      [
        repeated('<w:p><w:r><w:footnoteReference w:id="0"/></w:r></w:p>', 20_000),
        { "word/footnotes.xml": noted(1, p("n".repeat(20_000))) },
      ],
    ],
    ["a note after another", 1, [p("a"), { "word/footnotes.xml": noted(20_000, "") }]],
    ["a style after another", 1, [p("a"), { "word/styles.xml": part("styles", chain) }]],
    [
      "a table as wide as it is long",
      1,
      [`<w:tbl>${row(repeated(cell(""), 10_000))}${repeated(row(""), 10_000)}${row(cell(p("a")))}</w:tbl>`],
    ],
    [
      "a paragraph of links",
      54_408,
      [
        `<w:p>${repeated(`<w:hyperlink r:id="a">${r("a")}</w:hyperlink>`, 20_000)}</w:p>`,
        {},
        [["a", "hyperlink", site, "external"]],
      ],
    ],
    ["empty paragraphs", 0, [repeated("<w:p/>", 300_000)]],
  ])("reads %s as fast as anything its size", (_, length, args) => {
    expect(readWord(docx(...args))?.pages.join("").length).toBe(length);
  });

  it("reads every word of any paragraph, and never throws on a changed byte", () => {
    const words = fc.string({ unit: fc.constantFrom("a", "é", "7", " ", "漢", "-") });
    fc.assert(
      fc.property(fc.array(words, { minLength: 1, maxLength: 6 }), (runs) => {
        const said = runs.join("").trim();
        const word = readWord(docx(`<w:p>${runs.map((text) => r(text)).join("")}</w:p>`));
        expect(word?.pages).toEqual([said]);
        expect(word?.all).toContain(said);
      }),
    );
    fc.assert(
      fc.property(fc.nat(whole.length - 1), fc.integer({ min: 0, max: 255 }), (at, byte) => {
        const changed = Uint8Array.from(whole);
        changed[at] = byte;
        readWord(changed);
      }),
    );
  });
});
