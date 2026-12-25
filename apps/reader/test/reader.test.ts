import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { Miniflare } from "../../../scripts/miniflare.ts";
import { readerWorker } from "../../../scripts/reader-worker.ts";

// A caller in workerd, as the main Worker calls it (apps/typst/test/typst.test.ts says why).
const CALLER = `export default {
  async fetch(request, env) {
    const pages = await env.READER.pages(new Uint8Array(await request.arrayBuffer()));
    return pages ? new Response(pages.join("\\n")) : new Response(null, { status: 204 });
  },
};`;
const FIXTURES = join(import.meta.dirname, "../../../fixtures");

/** A PDF of `count` pages, each drawn by `content`, packed small. */
function pdfOf(content: string, count: number): Uint8Array {
  const stream = Array.from(deflateSync(content), (byte) => String.fromCharCode(byte)).join("");
  const kids = Array.from({ length: count }, (_, i) => `${i + 5} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /MediaBox [0 0 600 800] /Kids [${kids.join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n${stream}\nendstream`,
    ...kids.map(
      () => "<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Resources << /Font << /F1 3 0 R >> >> >>",
    ),
  ];
  const body = objects.map((object, i) => `${i + 1} 0 obj\n${object}\nendobj\n`).join("");
  return Uint8Array.from(`%PDF-1.4\n${body}trailer\n<< /Root 1 0 R >>\n%%EOF`, (byte) => byte.charCodeAt(0));
}
const ROW = (y: number) => `BT /F1 10 Tf 40 ${y} Td (Course ${y}) Tj 400 0 Td (A-) Tj ET\n`;
const PAGE = Array.from({ length: 50 }, (_, i) => ROW(760 - i * 14)).join("");

let mf: Miniflare;
const rowsOf = async (pdf: Uint8Array) => {
  const response = await mf.dispatchFetch("https://caller/", { method: "POST", body: pdf });
  if (response.status === 204) return undefined;
  const rows = (await response.text()).split("\n");
  return rows.map((row) => row.trim().replaceAll(/ {2,}/g, " | "));
};
const fixture = (path: string) => readFile(join(FIXTURES, path));

beforeAll(async () => {
  mf = new Miniflare({
    workers: [
      {
        name: "caller",
        modules: true,
        script: CALLER,
        compatibilityDate: "2026-07-30",
        serviceBindings: { READER: "reader" },
      },
      await readerWorker(),
    ],
  });
});
afterAll(() => mf.dispose());

describe("the PDF reader", () => {
  it("keeps every score beside what it's for", async () => {
    const rows = await rowsOf(await fixture("people/kenji/shared/TOEFL score report.pdf"));
    for (const row of [
      "Reading | 28",
      "Listening | 27",
      "Speaking | 23",
      "Writing | 26",
      "Total score | 104 / 120",
    ])
      expect(rows).toContain(row);
    const transcript = await rowsOf(await fixture("people/leila/education/transcript-ba-linguistics.pdf"));
    expect(transcript).toContain("Phonology | A");
    expect(transcript).toContain("Cumulative GPA | 3.91 / 4.00");
  });

  it("reads Arabic, and a PDF that brings no fonts of its own", async () => {
    expect((await rowsOf(await fixture("people/leila/education/diploma-arabic.pdf")))?.join(" ")).toContain(
      "البكالوريوس",
    );
    expect(await rowsOf(await fixture("imports/cv.pdf"))).toContain("Nadia Karim");
  });

  it("finds no text in a scan, and gives up on what isn't a PDF without breaking the next one", async () => {
    expect((await rowsOf(await fixture("scans/transcript-scan.pdf")))?.join("")).toBe("");
    expect(await rowsOf(new TextEncoder().encode("%PDF-1.7\nnothing here"))).toBeUndefined();
    expect(await rowsOf(await fixture("imports/cv.pdf"))).toContain("Nadia Karim");
  });

  it("reads a document of 300 pages, and gives up on a small file made to say far more than one holds", async () => {
    const rows = await rowsOf(pdfOf(PAGE, 300));
    expect(rows?.filter((row) => row === "Course 760 | A-")).toHaveLength(300);
    const bomb = pdfOf(PAGE, 6000);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(await rowsOf(bomb)).toBeUndefined();
    const onePage = pdfOf(PAGE.repeat(4000), 1);
    expect(onePage.length).toBeLessThan(2 * 1024 * 1024);
    expect(await rowsOf(onePage)).toBeUndefined();
    expect(await rowsOf(await fixture("imports/cv.pdf"))).toContain("Nadia Karim");
  });
});
