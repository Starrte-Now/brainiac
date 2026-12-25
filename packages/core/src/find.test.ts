import { describe, expect, it } from "vite-plus/test";

import { foldText, placesIn } from "./find.ts";

const finds = (page: string, query: string, whole?: boolean) => placesIn(foldText(page), query, whole).length;

describe("finding what's typed in what's printed", () => {
  it.each([
    ["another case", "Cumulative GPA", "cumulative gpa"],
    ["an accent nobody types", "Université de Montréal", "montreal"],
    ["an accent written apart", "Jose\u0301", "josé"],
    ["a ligature", "Certi\uFB01cate", "certificate"],
    ["a curly quote", "Dean\u2019s list", "dean's list"],
    ["a line end between words", "Field\nMethods", "field methods"],
    ["spaces that line up a column", "Phonology        A", "phonology a"],
    ["a word broken over two lines", "trans-\ncript", "transcript"],
    ["a Chinese word broken over two lines", "成績\n証明書", "成績証明書"],
    ["wide digits", "\uFF11\uFF12\uFF13", "123"],
  ])("finds %s", (_, page, query) => expect(finds(page, query)).toBe(1));

  it.each([
    ["a power as a digit", "10\u00B2", "102"],
    ["nothing", "Anything", "  "],
    ["what isn't there", "Phonology", "syntax"],
  ])("doesn't find %s", (_, page, query) => expect(finds(page, query)).toBe(0));

  it("takes a value whole, never part of a longer number or word", () => {
    const page = "Total 13.825, Overall 8.0\nCGPA 3.82 / 4.00, 3.82.";
    expect(finds(page, "3.82", true)).toBe(2);
    expect(finds(page, "3.82")).toBe(3);
    expect(finds(page, "8.0", true)).toBe(1);
    expect(finds("ABA Linguistics", "BA", true)).toBe(0);
  });

  it("says where in the source each place begins", () => {
    const page = "Trans-\ncript  of\nRecords";
    const folded = foldText(page);
    const [at] = placesIn(folded, "of records");
    expect(page.slice(folded.from[at ?? -1])).toBe("of\nRecords");
  });
});
