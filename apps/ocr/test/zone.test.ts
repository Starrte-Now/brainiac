import { describe, expect, it } from "vite-plus/test";

import { printedZone } from "../src/zone.ts";
import type { Line } from "../src/zone.ts";

const TOP = "P<UTOKARIM<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<";
const BOTTOM = "XK12345679UTO0103141F3105043<<<<<<<<<<<<<<04";
const OTHER_TOP = "P<UTOOSEI<<KWAME<<<<<<<<<<<<<<<<<<<<<<<<<<<<";
const OTHER_BOTTOM = "ZZ76543210UTO9902285M3409308<<<<<<<<<<<<<<06";

const at = (...texts: Array<string>): Array<Line> =>
  texts.map((text, i) => ({ text, top: i * 40, bottom: i * 40 + 30 }));

const PAGE = at(
  "UTOPIA PASSPORT",
  "Code UTO",
  "Surname KARIM",
  "Given names NADIA",
  "P c UTO KARIN cc NADIA cccc",
  "XK12345679 UTO 0103141 F 3105043 cccc",
);

describe("printedZone", () => {
  it("is the English pass's lines above the MRZ", () => {
    const mrz = [
      { text: TOP, top: 160, bottom: 190 },
      { text: BOTTOM, top: 200, bottom: 230 },
    ];
    expect(printedZone(PAGE, mrz)).toBe("UTOPIA PASSPORT\nCode UTO\nSurname KARIM\nGiven names NADIA");
    const stray = [{ text: "PLACE<OF<BIRTH<LIEU<DE<NAISSANCE<UTOPIA", top: 80, bottom: 110 }, ...mrz];
    expect(printedZone(PAGE, stray)).toBe("UTOPIA PASSPORT\nCode UTO\nSurname KARIM\nGiven names NADIA");
    const below = [
      ...PAGE,
      { text: "This passport remains the property of the Government of Utopia", top: 240, bottom: 270 },
      { text: "Certified true copy of the original document", top: 280, bottom: 310 },
    ];
    expect(printedZone(below, mrz)).toBe("UTOPIA PASSPORT\nCode UTO\nSurname KARIM\nGiven names NADIA");
  });

  it("starts at the first line with a filler pair, however short, from either pass", () => {
    const pieces = [
      { text: "P<UTOKARIN<<", top: 160, bottom: 190 },
      { text: "NADIA<<<<<<<<<<", top: 160, bottom: 190 },
      { text: BOTTOM, top: 200, bottom: 230 },
    ];
    expect(printedZone(PAGE, pieces)).not.toContain("KARIN");
    const echo = at("UTOPIA PASSPORT", "Surname KARIM", "P<UTOKARIN<<NADIA", BOTTOM);
    expect(printedZone(echo, [{ text: BOTTOM, top: 120, bottom: 150 }])).toBe(
      "UTOPIA PASSPORT\nSurname KARIM",
    );
  });

  it("is nothing where there may be two passports, or no MRZ", () => {
    const across = [
      { text: `${TOP} ${OTHER_TOP.slice(0, 20)} ${OTHER_TOP.slice(20)}`, top: 160, bottom: 190 },
      { text: `${OTHER_BOTTOM} ${BOTTOM}`, top: 200, bottom: 230 },
    ];
    expect(printedZone(PAGE, across)).toBe("");
    expect(printedZone(PAGE, at(TOP, BOTTOM, OTHER_TOP, OTHER_BOTTOM))).toBe("");
    const english = at("UTOPIA", "KARIM NADIA", "OSEI KWAME", TOP, OTHER_TOP, BOTTOM, OTHER_BOTTOM);
    const pieces = [
      { text: "P<UTOKARIM<<NADIA<<", top: 120, bottom: 150 },
      { text: "P<UTOOSEI<<KWAME<<", top: 160, bottom: 190 },
      { text: BOTTOM, top: 200, bottom: 230 },
      { text: OTHER_BOTTOM, top: 240, bottom: 270 },
    ];
    expect(printedZone(english, pieces)).toBe("");
    expect(printedZone(PAGE, [])).toBe("");
  });
});
