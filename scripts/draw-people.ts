#!/usr/bin/env node
/**
 * Draws fixtures/people: fictional people and the documents they'd bring, each kept in their own way. Everything is
 * drawn from the shapes below, so no picture is of anyone, and every passport is a specimen of a country that doesn't
 * exist. `node scripts/draw-people.ts` writes them again (macOS: `sips` makes the HEIC and `textutil` the Word files, ImageMagick the WebP).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { chromium } from "playwright";
import type { Browser } from "playwright";

const OUT = join(import.meta.dirname, "../fixtures/people");

interface Person {
  readonly given: string;
  readonly family: string;
  /** The name as the person's own script writes it, for the documents that print both. */
  readonly native?: string;
  readonly sex: "F" | "M" | "X";
  readonly born: string;
  readonly skin: string;
  readonly hair: string;
  readonly look: "long" | "short" | "scarf" | "curly" | "bun";
  readonly glasses?: true;
  readonly top: string;
}

const PEOPLE = {
  aisha: {
    given: "Aisha",
    family: "Rahmani",
    sex: "F",
    born: "2003-04-19",
    skin: "#c98f63",
    hair: "#2f5f62",
    look: "scarf",
    top: "#1f3a4d",
  },
  tomas: {
    given: "Tomas Erik",
    family: "Lindqvist-Aho",
    sex: "M",
    born: "1994-11-02",
    skin: "#edc4a3",
    hair: "#a9743c",
    look: "short",
    glasses: true,
    top: "#37424d",
  },
  kenji: {
    given: "Kenji",
    family: "Morikawa",
    native: "森川 健二",
    sex: "M",
    born: "1999-07-30",
    skin: "#e6b78e",
    hair: "#1c1a1a",
    look: "short",
    top: "#20242c",
  },
  leila: {
    given: "Leila",
    family: "Haddadin",
    native: "ليلى حدّادين",
    sex: "F",
    born: "2001-01-08",
    skin: "#d9a679",
    hair: "#3a2219",
    look: "long",
    top: "#5a2a35",
  },
  grace: {
    given: "Grace Oluwaseun",
    family: "Adebayo-Finch",
    sex: "F",
    born: "1988-09-14",
    skin: "#7a4a2c",
    hair: "#17110e",
    look: "curly",
    top: "#7b5a1e",
  },
} as const satisfies Record<string, Person>;

/** Head-and-shoulders, drawn for a frame `w` by `h` with the head filling `head` of its height, as photo rules ask. */
function portrait(p: Person, w: number, h: number, back: string, head = 0.72): string {
  const s = (h * head) / 150;
  const hair = {
    long: `<path d="M-52-20C-58-84 58-84 52-20L60 96H30V0H-30V96H-60Z" fill="${p.hair}"/>`,
    short: `<path d="M-48-6C-56-86 56-86 48-6L40-24C20-44-20-44-40-24Z" fill="${p.hair}"/>`,
    bun: `<circle cy="-82" r="22" fill="${p.hair}"/><path d="M-48-4C-54-80 54-80 48-4L38-30H-38Z" fill="${p.hair}"/>`,
    curly: [-46, -30, -10, 12, 32, 47]
      .map((x, i) => `<circle cx="${x}" cy="${[-20, -48, -62, -62, -48, -20][i]}" r="24" fill="${p.hair}"/>`)
      .join(""),
    scarf: `<path d="M-62 90C-70-104 70-104 62 90L34 104H-34Z" fill="${p.hair}"/>`,
  }[p.look];
  const face = `<ellipse rx="41" ry="54" fill="${p.skin}"/>`;
  const front = p.look === "short" || p.look === "bun" ? hair : "";
  const eyes = `<g fill="#241a16"><ellipse cx="-16" cy="-4" rx="4.5" ry="3.5"/><ellipse cx="16" cy="-4" rx="4.5" ry="3.5"/></g><g fill="none" stroke="#3b2a22" stroke-width="2.5" stroke-linecap="round"><path d="M-24-15q8-5 15-1M24-15q-8-5-15-1M0-2q-5 15 1 18M-11 28q11 6 22 0"/></g>`;
  const glasses = p.glasses
    ? `<g fill="none" stroke="#1d1d22" stroke-width="3"><circle cx="-17" cy="-4" r="12"/><circle cx="17" cy="-4" r="12"/><path d="M-5-4H5"/></g>`
    : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${back}"/><g transform="translate(${w / 2} ${h * 0.47}) scale(${s})"><path d="M-104 190C-98 104-40 96-20 84V40H20V84C40 96 98 104 104 190Z" fill="${p.top}"/><path d="M-19 40H19V84Q0 98-19 84Z" fill="${p.skin}"/>${front ? "" : hair}${face}${front}${eyes}${glasses}</g></svg>`;
}

const WEIGHTS = [7, 3, 1];
const mrzValue = (c: string) => (c === "<" ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55);
const digit = (text: string) =>
  String([...text].reduce((sum, c, i) => sum + mrzValue(c) * (WEIGHTS[i % 3] ?? 1), 0) % 10);
const mrz = (text: string, length: number) =>
  text
    .toUpperCase()
    .replaceAll(/[^A-Z0-9<]/g, "<")
    .padEnd(length, "<")
    .slice(0, length);
const yymmdd = (iso: string) => iso.replaceAll("-", "").slice(2);

interface Papers {
  readonly number: string;
  readonly state: string;
  readonly issued: string;
  readonly expires: string;
}

/** The two or three lines a machine reads, with real check digits (ICAO 9303). */
function machineLines(p: Person, { number, state, expires }: Papers, size: "book" | "card"): Array<string> {
  const name = `${p.family.replaceAll(/[- ]/g, "<")}<<${p.given.replaceAll(" ", "<")}`;
  const no = mrz(number, 9);
  const [born, until] = [yymmdd(p.born), yymmdd(expires)];
  if (size === "card") {
    const first = mrz(`I<${state}${no}${digit(no)}`, 30);
    const second = mrz(`${born}${digit(born)}${p.sex}${until}${digit(until)}${state}`, 29);
    return [
      first,
      second + digit(first.slice(5) + second.slice(0, 7) + second.slice(8, 15) + second.slice(18)),
      mrz(name, 30),
    ];
  }
  const rest = "<".repeat(14);
  const core = `${no}${digit(no)}${state}${born}${digit(born)}${p.sex}${until}${digit(until)}${rest}0`;
  return [
    mrz(`P<${state}${name}`, 44),
    core + digit(core.slice(0, 10) + core.slice(13, 20) + core.slice(21)),
  ];
}

const DATES = {
  words: (iso: string) =>
    new Date(iso)
      .toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
      .toUpperCase(),
  dots: (iso: string) => iso.split("-").toReversed().join("."),
  slashes: (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8)}/${iso.slice(0, 4)}`,
  iso: (iso: string) => iso,
};

interface Design {
  readonly country: string;
  readonly second?: string;
  readonly ink: string;
  readonly ground: string;
  readonly date: keyof typeof DATES;
  readonly labels: readonly [string, string, string, string, string, string];
  readonly right?: true;
  readonly photoSide: "left" | "right";
}
const ENGLISH = [
  "Surname",
  "Given names",
  "Passport No.",
  "Date of birth",
  "Date of issue",
  "Date of expiry",
] as const;
const DESIGNS = {
  utopia: {
    country: "Utopia",
    ink: "#4e2c63",
    ground: "#ece6f1",
    date: "words",
    labels: ENGLISH,
    photoSide: "left",
  },
  norrland: {
    country: "Norrmark",
    second: "Konungariket",
    ink: "#7b1f2b",
    ground: "#f3e8e4",
    date: "dots",
    labels: [
      "Efternamn / Surname",
      "Förnamn / Given names",
      "Passnr / Passport No.",
      "Födelsedatum / Date of birth",
      "Utfärdat / Issued",
      "Giltigt t.o.m. / Expires",
    ],
    photoSide: "left",
  },
  higashi: {
    country: "Higashima",
    second: "東嶋国",
    ink: "#8d2635",
    ground: "#eef0ea",
    date: "words",
    labels: [
      "姓 / Surname",
      "名 / Given name",
      "旅券番号 / Passport No.",
      "生年月日 / Date of birth",
      "発行年月日 / Date of issue",
      "有効期間満了日 / Date of expiry",
    ],
    photoSide: "left",
  },
  sahel: {
    country: "Qasreyn",
    second: "جمهورية قصرين",
    ink: "#1f5b3b",
    ground: "#eaf1ea",
    date: "iso",
    labels: [
      "اللقب / Surname",
      "الاسم / Given names",
      "رقم الجواز / Passport No.",
      "تاريخ الميلاد / Date of birth",
      "تاريخ الإصدار / Date of issue",
      "تاريخ الانتهاء / Date of expiry",
    ],
    right: true,
    photoSide: "right",
  },
  columbia: {
    country: "Federal Columbia",
    ink: "#1c3a6b",
    ground: "#e8eef6",
    date: "slashes",
    labels: ENGLISH,
    photoSide: "left",
  },
} as const satisfies Record<string, Design>;

const waves = (ink: string) =>
  `<svg class="w" viewBox="0 0 400 280" preserveAspectRatio="none">${Array.from({ length: 26 }, (_, i) => `<path d="M0 ${i * 12}C100 ${i * 12 - 40} 200 ${i * 12 + 50} 400 ${i * 12 - 10}" fill="none" stroke="${ink}" stroke-width=".5" opacity=".28"/>`).join("")}</svg>`;

/** A passport's data page (125 by 88 mm) or an identity card (85.6 by 54 mm), in millimetres. */
function identity(p: Person, papers: Papers, d: Design, size: "book" | "card"): string {
  const [w, h] = size === "book" ? [125, 88] : [85.6, 54];
  const k = size === "book" ? 1 : 0.62;
  const date = DATES[d.date];
  const values = [
    p.family.toUpperCase(),
    p.given.toUpperCase(),
    papers.number,
    date(p.born),
    date(papers.issued),
    date(papers.expires),
  ];
  const photo = portrait(p, 35, 45, "#dfe5ea");
  const fields = d.labels
    .map(
      (label, i) =>
        `<p><i>${label}</i><b>${i < 2 && p.native && d.second ? `${values[i]}` : values[i]}</b></p>`,
    )
    .join("");
  return `<style>*{margin:0;box-sizing:border-box}body{width:${w}mm;height:${h}mm;background:${d.ground};color:#17161a;font:${2.9 * k}mm "Helvetica Neue",Arial,sans-serif;position:relative;overflow:hidden}.w{position:absolute;inset:0;width:100%;height:100%}main{position:relative;padding:${5 * k}mm;display:grid;grid-template-columns:${d.photoSide === "left" ? "auto 1fr" : "1fr auto"};gap:${3 * k}mm ${5 * k}mm}header{grid-column:1/-1;display:flex;justify-content:space-between;color:${d.ink};font-weight:700;font-size:${4 * k}mm;border-bottom:.3mm solid ${d.ink};padding-bottom:1mm}.ph{order:${d.photoSide === "left" ? 0 : 1};width:${35 * k}mm;height:${45 * k}mm}.ph svg{width:100%;height:100%;display:block}.f{display:grid;grid-template-columns:1fr 1fr;gap:${1.6 * k}mm;align-content:start;${d.right ? "text-align:right" : ""}}.f p:nth-child(-n+2){grid-column:1/-1}.f i{display:block;font-style:normal;font-size:${2 * k}mm;color:${d.ink}}.f b{font-size:${3.4 * k}mm}.n{color:${d.ink};font-size:${3.6 * k}mm}pre{position:absolute;left:${4 * k}mm;bottom:${3 * k}mm;font:${size === "book" ? 4.05 : 2.75}mm/1.25 "Courier New",monospace;letter-spacing:.02em}.sp{position:absolute;right:${6 * k}mm;bottom:${(size === "book" ? 17 : 13.5) * k + (size === "card" ? 4 : 0)}mm;font-size:${3 * k}mm;color:${d.ink};opacity:.75;letter-spacing:.12em}</style>${waves(d.ink)}<main><header><span>${d.country}</span><span>${d.second ?? ""}</span><span>${size === "book" ? "PASSPORT" : "IDENTITY CARD"}</span></header><div class="ph">${photo}</div><div class="f">${fields}${p.native ? `<p class="n">${p.native}</p>` : ""}</div></main><span class="sp">SPECIMEN</span><pre>${machineLines(p, papers, size).join("\n").replaceAll("<", "&lt;")}</pre>`;
}

const sheet = (title: string, sub: string, body: string, font = "Georgia,serif") =>
  `<meta charset="utf-8"><style>@page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0;padding:22mm 20mm;font:11.500pt/1.55 ${font};color:#1d1b18}h1{font-size:21pt;margin:0}h2{font-size:12.500pt;margin:8mm 0 2mm;border-bottom:.3mm solid #1d1b18}.s{color:#6b655a;margin:1mm 0 7mm}table{width:100%;border-collapse:collapse}td,th{border-bottom:.2mm solid #cfcabd;padding:1.7mm 0;text-align:left}td:last-child,th:last-child{text-align:right}.t td{font-size:14pt;font-weight:700;border-top:.5mm solid;border-bottom:0}</style><h1>${title}</h1><p class="s">${sub}</p>${body}`;
const table = (rows: ReadonlyArray<ReadonlyArray<string>>, total?: ReadonlyArray<string>) =>
  `<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}${total ? `<tr class="t">${total.map((c) => `<td>${c}</td>`).join("")}</tr>` : ""}</table>`;

const CLASSES = (names: ReadonlyArray<string>, grades: ReadonlyArray<string>) =>
  names.map((n, i) => [n, grades[i % grades.length] ?? ""]);
const cv = (p: Person, lines: string) =>
  sheet(
    `${p.given} ${p.family}`,
    `${p.given.split(" ")[0]?.toLowerCase()}@example.org`,
    lines,
    "Helvetica,Arial,sans-serif",
  );

type Draw = (browser: Browser, path: string) => Promise<void>;
const PX = 300 / 25.4;

/** A picture of `html`, `mm` large, printed at 300 dots an inch, then turned or converted as phones and scanners do. */
const picture =
  (html: string, mm: readonly [number, number], change: ReadonlyArray<string> = [], quality = 82): Draw =>
  async (browser, path) => {
    const css = 96 / 25.4;
    const page = await browser.newPage({
      viewport: { width: Math.round(mm[0] * css), height: Math.round(mm[1] * css) },
      deviceScaleFactor: PX / css,
    });
    await page.setContent(html);
    const jpeg = !path.endsWith(".png");
    const drawn = /\.(png|jpe?g)$/i.test(path) ? path : `${path}.jpg`;
    writeFileSync(drawn, await page.screenshot(jpeg ? { type: "jpeg", quality } : { type: "png" }));
    await page.close();
    if (change.length > 0) execFileSync("sips", [...change, drawn], { stdio: "ignore" });
    if (drawn === path) return;
    if (path.endsWith(".heic"))
      execFileSync("sips", ["-s", "format", "heic", drawn, "--out", path], { stdio: "ignore" });
    else execFileSync("magick", [drawn, path]);
    rmSync(drawn);
  };
const photo = (
  p: Person,
  mm: readonly [number, number],
  back = "#ffffff",
  head?: number,
  change?: ReadonlyArray<string>,
) =>
  picture(
    `<style>body{margin:0}svg{display:block;width:100vw;height:100vh}</style>${portrait(p, mm[0], mm[1], back, head)}`,
    mm,
    change,
  );
/** A phone's picture of a document: on a table, a little crooked, with a shadow. */
const snapped = (html: string, mm: readonly [number, number], table_ = "#6d5641", turn = -3): Draw =>
  picture(
    `<style>html{background:linear-gradient(135deg,${table_},#2c231b)}iframe{position:absolute;left:50%;top:50%;width:${mm[0]}mm;height:${mm[1]}mm;border:0;translate:-50% -50%;rotate:${turn}deg;box-shadow:0 4mm 10mm rgb(0 0 0/.55)}</style><iframe srcdoc="${html.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}"></iframe>`,
    [mm[0] * 1.3, mm[1] * 1.35],
    [],
    72,
  );
/** Several copies on one 6 by 4 inch print, as photo shops sell them. */
const prints = (p: Person, mm: readonly [number, number], across: number, down: number): Draw =>
  picture(
    `<style>body{margin:0;width:152mm;height:102mm;display:grid;place-content:center;grid-template-columns:repeat(${across},${mm[0]}mm);gap:2mm}svg{width:${mm[0]}mm;height:${mm[1]}mm;display:block;outline:.1mm solid #bbb}</style>${portrait(p, mm[0], mm[1], "#f4f6f8").repeat(across * down)}`,
    [152, 102],
  );
const pdf =
  (...pages: ReadonlyArray<string>): Draw =>
  async (browser, path) => {
    const page = await browser.newPage();
    await page.setContent(
      pages.map((html, i) => `<section style="${i ? "break-before:page" : ""}">${html}</section>`).join(""),
    );
    await page.pdf({ path, format: "A4", printBackground: true });
    await page.close();
  };
/** A scanner's PDF: a picture of the page and no text. */
const scan =
  (html: string, mm: readonly [number, number] = [210, 297]): Draw =>
  async (browser, path) => {
    const page = await browser.newPage({
      viewport: { width: Math.round(mm[0] * 3.78), height: Math.round(mm[1] * 3.78) },
      deviceScaleFactor: 1.6,
    });
    await page.setContent(html);
    const picture64 = (await page.screenshot({ type: "jpeg", quality: 60 })).toString("base64");
    await page.setContent(
      `<style>@page{size:${mm[0]}mm ${mm[1]}mm;margin:0}body{margin:0}img{display:block;width:${mm[0]}mm;filter:grayscale(1) contrast(1.1);rotate:.4deg}</style><img src="data:image/jpeg;base64,${picture64}">`,
    );
    await page.pdf({
      path,
      width: `${mm[0]}mm`,
      height: `${mm[1]}mm`,
      printBackground: true,
      pageRanges: "1",
    });
    await page.close();
  };
const text =
  (content: string): Draw =>
  async (_browser, path) =>
    writeFileSync(path, content);
const word =
  (html: string): Draw =>
  async (_browser, path) => {
    writeFileSync(`${path}.html`, html);
    execFileSync("textutil", ["-convert", "docx", "-output", path, `${path}.html`]);
    rmSync(`${path}.html`);
  };

const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const OOXML = "http://schemas.openxmlformats.org";
/** The smallest workbook Excel opens: one sheet, its text written in the cells. */
const workbook =
  (name: string, rows: ReadonlyArray<ReadonlyArray<string | number>>): Draw =>
  async (_browser, path) => {
    const cells = rows
      .map(
        (row, r) =>
          `<row r="${r + 1}">${row
            .map((v, c) => {
              const at = `${String.fromCharCode(65 + c)}${r + 1}`;
              return typeof v === "number"
                ? `<c r="${at}"><v>${v}</v></c>`
                : `<c r="${at}" t="inlineStr"><is><t>${v}</t></is></c>`;
            })
            .join("")}</row>`,
      )
      .join("");
    const dir = `${path}.parts`;
    const parts = {
      "[Content_Types].xml": `${XML}<Types xmlns="${OOXML}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
      "_rels/.rels": `${XML}<Relationships xmlns="${OOXML}/package/2006/relationships"><Relationship Id="rId1" Type="${OOXML}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `${XML}<workbook xmlns="${OOXML}/spreadsheetml/2006/main" xmlns:r="${OOXML}/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${OOXML}/package/2006/relationships"><Relationship Id="rId1" Type="${OOXML}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${OOXML}/spreadsheetml/2006/main"><sheetData>${cells}</sheetData></worksheet>`,
    };
    for (const [file, content] of Object.entries(parts)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    rmSync(path, { force: true });
    execFileSync("zip", ["-qXr", path, "."], { cwd: dir });
    rmSync(dir, { recursive: true });
  };

const { aisha, tomas, kenji, leila, grace } = PEOPLE;
const BOOK = [125, 88] as const;
const CARD = [85.6, 54] as const;
const papers = (number: string, state: string, issued: string, expires: string): Papers => ({
  number,
  state,
  issued,
  expires,
});
const id = (n: number) => `01M7SAMP${String(n).padStart(18, "0")}`;
const note = (n: number, type: string, fields: string, body = "") =>
  text(`---\nid: ${id(n)}\ntype: ${type}\n${fields}\n---\n${body}${body ? "\n" : ""}`);

const FILES: Record<string, Draw> = {
  // Aisha: a phone's camera roll and downloads, never sorted.
  "aisha/IMG_20260411_103344.jpg": snapped(
    identity(aisha, papers("UB4417290", "UTO", "2024-02-11", "2034-02-10"), DESIGNS.utopia, "book"),
    BOOK,
  ),
  "aisha/WhatsApp Image 2026-04-11 at 10.35.02.jpeg": photo(aisha, [35, 45], "#ffffff", 0.74),
  "aisha/IMG_0042.heic": photo(aisha, [50, 70], "#e9eef2", 0.5),
  "aisha/photo white bg (1).png": photo(aisha, [51, 51], "#ffffff", 0.6),
  "aisha/Scan0001.pdf": scan(
    sheet(
      "Higher Secondary Certificate",
      "Meridian Board of Education, 2021",
      table(CLASSES(["Biology", "Chemistry", "Physics", "Mathematics", "English"], ["A+", "A", "A+"]), [
        "Grade point average",
        "5.00 / 5.00",
      ]),
    ),
  ),
  "aisha/final FINAL cv (2).docx": word(
    cv(
      aisha,
      `<h2>Education</h2><p>MBBS, Meridian Medical College, 2022 to now</p><h2>Volunteering</h2><p>Community clinic, two evenings a week since 2023</p>`,
    ),
  ),
  "aisha/notes.txt": text(
    "fee due 30 June!!\nphoto = 35x45 white background\nask Dr Siddiq about the letter\n",
  ),
  // Tomas: tidy folders by year, a spreadsheet for everything, his own notes in Swedish order.
  "tomas/2019/Examensbevis.pdf": pdf(
    sheet(
      "Degree Certificate",
      "Norrmark Institute of Technology",
      `<p>Tomas Erik Lindqvist-Aho has been awarded the degree of <b>Master of Science in Mechanical Engineering</b> on 14 June 2019.</p>${table([["Credits", "300 ECTS"]], ["Weighted average", "4.41 / 5"])}`,
    ),
  ),
  "tomas/2023/Arbetsintyg Bruksverk AB.pdf": pdf(
    sheet(
      "Certificate of Employment",
      "Bruksverk AB, 31 August 2023",
      "<p>Tomas Lindqvist-Aho worked here as a Design Engineer from 2 September 2019 to 31 August 2023.</p>",
    ),
  ),
  "tomas/2024/Pass 2024.pdf": scan(
    identity(tomas, papers("99015482", "NRM", "2024-05-06", "2029-05-06"), DESIGNS.norrland, "book"),
    BOOK,
  ),
  "tomas/2024/ID-kort.png": picture(
    identity(tomas, papers("K5520917", "NRM", "2024-05-06", "2029-05-06"), DESIGNS.norrland, "card"),
    CARD,
  ),
  "tomas/2024/foto-35x45-600dpi.jpg": photo(tomas, [35, 45], "#d9dde1", 0.75),
  "tomas/2025/CV_Lindqvist-Aho_EN.pdf": pdf(
    cv(
      tomas,
      "<h2>Experience</h2><p><b>Senior Engineer</b>, Fjordlast, 2023 to now</p><p><b>Design Engineer</b>, Bruksverk AB, 2019 to 2023</p><h2>Education</h2><p>MSc Mechanical Engineering, 4.41 / 5</p>",
    ),
    sheet("Projects", "Page 2", "<p>Cut the mass of a crane arm by 18 per cent.</p>"),
  ),
  "tomas/2025/applications.xlsx": workbook("Applications", [
    ["Company", "Role", "Sent", "Status", "Salary"],
    ["Fjordlast", "Senior Engineer", "2023-06-01", "Hired", 52_000],
    ["Kranbolaget", "Lead Engineer", "2025-02-11", "Interview", 61_000],
    ["Nordvind", "Principal", "2025-03-02", "Rejected", 66_000],
  ]),
  "tomas/2025/lön.csv": text(
    "Månad;Brutto;Netto\n2025-01;52000;38240\n2025-02;52000;38240\n2025-03;54500;39910\n",
  ),
  "tomas/notes/msc-mechanical.md": note(
    101,
    "Education",
    "title: MSc Mechanical Engineering, Norrmark Institute of Technology\ninstitution: Norrmark Institute of Technology\ndegree: MSc Mechanical Engineering\nstart: 2014-08\nend: 2019-06-14\ncgpa: 4.41\nscale: 5",
  ),
  "tomas/notes/senior-engineer-fjordlast.md": note(
    102,
    "Role",
    "title: Senior Engineer, Fjordlast\norg: Fjordlast\nstart: 2023-09-01",
    "Leads a team of four.",
  ),
  "tomas/notes/design-engineer-bruksverk.md": note(
    103,
    "Role",
    "title: Design Engineer, Bruksverk AB\norg: Bruksverk AB\nstart: 2019-09-02\nend: 2023-08-31",
  ),
  // Kenji: one folder per country he applies to, each with the photo that country asks for.
  "kenji/Canada/photo 50x70.jpg": photo(kenji, [50, 70], "#ffffff", 0.49),
  "kenji/Germany/Passfoto 35x45.jpg": photo(kenji, [35, 45], "#c9d0d6", 0.78),
  "kenji/USA/photo 2x2 inch.jpg": photo(kenji, [51, 51], "#ffffff", 0.62),
  "kenji/China/33x48.jpg": photo(kenji, [33, 48], "#ffffff", 0.66),
  "kenji/shared/証明写真 L判.jpg": prints(kenji, [35, 45], 4, 2),
  "kenji/shared/パスポート.jpg": snapped(
    identity(kenji, papers("TR8830415", "HGS", "2021-10-01", "2031-10-01"), DESIGNS.higashi, "book"),
    BOOK,
    "#8f8a80",
    2,
  ),
  "kenji/shared/passport sideways.jpg": picture(
    identity(kenji, papers("TR8830415", "HGS", "2021-10-01", "2031-10-01"), DESIGNS.higashi, "book"),
    BOOK,
    ["-r", "90"],
  ),
  "kenji/shared/TOEFL score report.pdf": pdf(
    sheet(
      "Score Report",
      "TOEFL iBT, test date 18 January 2026",
      table(
        [
          ["Reading", "28"],
          ["Listening", "27"],
          ["Speaking", "23"],
          ["Writing", "26"],
        ],
        ["Total score", "104 / 120"],
      ),
    ),
  ),
  "kenji/notes/toefl.md": note(
    201,
    "TestScore",
    "title: TOEFL iBT, January 2026\ntest: toefl-ibt\noverall: 104\nsections: {reading: 28, listening: 27, speaking: 23, writing: 26}\ndate: 2026-01-18\nexpires: 2028-01-18",
  ),
  "kenji/notes/msc-toronto.md": note(
    202,
    "Application",
    "title: MSc Robotics, Lakeshore University\nkind: university\ndeadline: 2027-01-15\nstatus: preparing\nrequirements:\n  - {need: TOEFL 100 or higher, check: {type: TestScore, test: toefl-ibt, field: overall, gte: 100, valid_on: deadline}}\n  - {need: Two photos 50 by 70 mm, check: manual}",
  ),
  // Leila: filed by an agent that writes kebab-case names, a note for each file and an index. Two passports.
  "leila/index.json": text(
    `${JSON.stringify({ generated_by: "filing-agent", files: 5, people: ["Leila Haddadin"] }, null, 2)}\n`,
  ),
  "leila/identity/passport-qasreyn-2023.jpg": picture(
    identity(leila, papers("Q7741056", "QSR", "2023-03-20", "2028-03-19"), DESIGNS.sahel, "book"),
    BOOK,
  ),
  "leila/identity/passport-columbia-2025.jpg": picture(
    identity(leila, papers("548820193", "FCL", "2025-08-01", "2035-07-31"), DESIGNS.columbia, "book"),
    BOOK,
  ),
  "leila/identity/residence-card.webp": picture(
    identity(leila, papers("RC5528104", "FCL", "2025-08-01", "2030-07-31"), DESIGNS.columbia, "card"),
    CARD,
  ),
  "leila/education/transcript-ba-linguistics.pdf": pdf(
    sheet(
      "Transcript of Records",
      "Qasreyn National University<br>BA Linguistics, 2019 to 2023",
      table(CLASSES(["Phonology", "Syntax", "Semitic Languages", "Field Methods"], ["A", "A-", "A"]), [
        "Cumulative GPA",
        "3.91 / 4.00",
      ]),
    ),
  ),
  "leila/education/diploma-arabic.pdf": pdf(
    sheet(
      '<span dir="rtl">شهادة البكالوريوس في اللسانيات</span>',
      "Qasreyn National University",
      '<p dir="rtl">تشهد الجامعة بأن ليلى حدّادين قد أتمّت متطلبات درجة البكالوريوس في اللسانيات بتقدير ممتاز.</p>',
    ),
  ),
  "leila/notes/ba-linguistics.md": note(
    301,
    "Education",
    'title: "BA Linguistics, Qasreyn National University"\ninstitution: Qasreyn National University\ndegree: BA Linguistics\nstart: 2019-09-01\nend: 2023-06-15\ncgpa: 3.91\nscale: 4',
    "Filed from the transcript.",
  ),
  "leila/notes/passport-columbia.md": note(
    302,
    "IdDocument",
    'title: "Passport, Federal Columbia"\nkind: passport\ncountry: Federal Columbia\nissued: 2025-08-01\nexpires: 2035-07-31',
  ),
  "leila/notes/passport-qasreyn.md": note(
    303,
    "IdDocument",
    'title: "Passport, Qasreyn"\nkind: passport\ncountry: Qasreyn\nissued: 2023-03-20\nexpires: 2028-03-19',
  ),
  // Grace: another agent's numbered folders, long names, and a career's worth of certificates.
  "grace/01_Identity/01_Passport_Utopia_exp-2027-02.jpg": picture(
    identity(grace, papers("UA0093377", "UTO", "2017-02-14", "2027-02-13"), DESIGNS.utopia, "book"),
    BOOK,
  ),
  "grace/01_Identity/02_Photo_600x600px.jpg": photo(grace, [51, 51], "#ffffff", 0.58),
  "grace/01_Identity/03_Photo_45x45mm_blue.png": photo(grace, [45, 45], "#8fb4d9", 0.62),
  "grace/02_Licences/01_Registered_Nurse_Licence_and_Certificate_of_Good_Standing_Issued_by_the_Council.pdf":
    pdf(
      sheet(
        "Certificate of Good Standing",
        "Nursing and Midwifery Council of Utopia",
        "<p>Grace Oluwaseun Adebayo-Finch is a Registered Nurse in good standing. Valid until 30 April 2027.</p>",
      ),
    ),
  "grace/02_Licences/02_BLS.svg": text(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 270"><rect width="420" height="270" rx="16" fill="#b3262b"/><text x="28" y="60" fill="#fff" font-family="Helvetica" font-size="30" font-weight="700">Basic Life Support</text><text x="28" y="150" fill="#fff" font-family="Helvetica" font-size="22">Grace Adebayo-Finch</text><text x="28" y="230" fill="#fff" font-family="Helvetica" font-size="18">Expires 09/2027</text></svg>`,
  ),
  "grace/03_Experience/01_References.html": text(
    `<!doctype html><title>References</title><h1>References</h1><p>Sister Maud Ellery, St Brannock's Hospital</p><script>document.body.textContent = "A script ran";</script>`,
  ),
  "grace/notes/ward-manager.md": note(
    401,
    "Role",
    "title: Ward Manager, St Brannock's Hospital\norg: St Brannock's Hospital\nstart: 2019-04",
    "Runs a 28-bed surgical ward.",
  ),
  "grace/notes/staff-nurse.md": note(
    402,
    "Role",
    "title: Staff Nurse, Harbour General\norg: Harbour General\nstart: 2010-10\nend: 2019-03",
  ),
  "grace/notes/nursing-licence.md": note(
    403,
    "Certificate",
    "title: Registered Nurse\nissuer: Nursing and Midwifery Council of Utopia\nissued: 2010-09-01\nexpires: 2027-04-30",
  ),
};

const browser = await chromium.launch();
rmSync(OUT, { recursive: true, force: true });
await Promise.all(
  Object.entries(FILES).map(async ([path, draw]) => {
    const to = join(OUT, path);
    mkdirSync(dirname(to), { recursive: true });
    await draw(browser, to);
  }),
);
await browser.close();
console.log(`Drew ${Object.keys(FILES).length} files in ${OUT}`);
