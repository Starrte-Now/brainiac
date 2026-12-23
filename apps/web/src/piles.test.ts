import { ulid } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { tab } from "../test/tab.ts";
import { handedFiles, readable } from "./handed.ts";
import { pilesOf } from "./piles.ts";
import type { GatherBy } from "./piles.ts";
import type { FileItem } from "./record.ts";
import { shelfOf } from "./shelf.ts";

const file = (path: string, more: Partial<FileItem> = {}): FileItem => ({
  sha256: path,
  class: "sensitive",
  kind: "letter",
  mime: "application/pdf",
  bytes: 1000,
  checks: "clean",
  findings: [],
  confirmed: true,
  path,
  name: path.split("/").at(-1) ?? path,
  shared: false,
  ...more,
});
const unsorted = (name: string, more: Partial<FileItem> = {}) =>
  file(`unorganized/files/${name}`, { class: "unclassified", kind: null, confirmed: false, ...more });

/** A file's note, made on `day`, in the folder that holds its `files/`. */
const noteOf = ({ path }: FileItem, day: string, fields = "") => {
  const [folder = "", name = ""] = (path ?? "").split("/files/");
  const id = ulid(Date.parse(day));
  return {
    id,
    path: `${folder}/${name.replace(/\.\w+$/, "")}.md`,
    raw: `---\nid: ${id}\ntype: Document\ntitle: ${name}\nfile: files/${name}\n${fields}---\n`,
  };
};
const APPLICATION = {
  id: "01M7PILES0000000000000APPS",
  path: "applications/tum/application.md",
  raw: "---\nid: 01M7PILES0000000000000APPS\ntype: Application\ntitle: TUM Informatics\npacket: [{item: ../../documents/transcript.md, name: T.pdf}]\n---\n",
};

const TRANSCRIPT = file("documents/files/transcript.pdf", { kind: "transcript" });
const LETTER = file("applications/tum/files/letter.pdf");
const OLD = file("documents/files/old.pdf");
const { client } = tab(
  APPLICATION,
  noteOf(TRANSCRIPT, "2026-12-03"),
  noteOf(LETTER, "2026-12-20"),
  noteOf(OLD, "2026-10-01"),
);
const piles = (by: GatherBy, files = [TRANSCRIPT, LETTER, OLD]) =>
  pilesOf(shelfOf(client, files).all, by, client).map(({ label, files: inside }) => [
    label,
    inside.map(({ name }) => name),
  ]);

describe("the piles on the home page", () => {
  it("gathers by what a file is, with the newest page on top", () => {
    expect(piles("kind")).toEqual([
      ["Letters", ["old.pdf", "letter.pdf"]],
      ["Transcripts", ["transcript.pdf"]],
    ]);
  });

  it("gathers by the month a file came in, newest first", () => {
    expect(piles("month").map(([, inside]) => inside)).toEqual([
      ["transcript.pdf", "letter.pdf"],
      ["old.pdf"],
    ]);
  });

  it("gathers by application: what its packet names, and what's in its folder", () => {
    expect(piles("use")).toEqual([
      ["TUM Informatics", ["transcript.pdf", "letter.pdf"]],
      ["Not used yet", ["old.pdf"]],
    ]);
  });

  it("goes by the note's own kind when the person only let an agent read it", () => {
    const read = file("documents/files/lease.pdf", { kind: "document" });
    const labels = (kind: string) => {
      const { client: record } = tab(noteOf(read, "2026-12-03", `kind: ${kind}\n`));
      return pilesOf(shelfOf(record, [read]).all, "kind", record).map(({ label }) => label);
    };
    expect(labels("lease")).toEqual(["Lease"]);
    expect(labels("recommendation letter")).toEqual(["Letters"]);
  });
});

const goes = (one: FileItem) => shelfOf(undefined, [one]).all.some(readable);

describe("what goes to an agent with the rest", () => {
  it("takes documents whose text was read, whatever they're called", () => {
    expect(goes(unsorted("transcript.pdf"))).toBe(true);
    expect(goes(unsorted("Scan0001.pdf"))).toBe(true);
    expect(goes(unsorted("Statement of Purpose, TUM.pdf"))).toBe(true);
    expect(goes(unsorted("cv.pdf", { checks: "unreadable", text: "waiting" }))).toBe(true);
  });

  it("never takes a photo, a scan, or what looks like an ID or a bank statement", () => {
    expect(goes(unsorted("IMG_0042.jpg", { mime: "image/jpeg", checks: "unreadable" }))).toBe(false);
    expect(goes(unsorted("Scan0001.pdf", { checks: "unreadable", pageImages: true }))).toBe(false);
    expect(goes(unsorted("Passport 2026.pdf"))).toBe(false);
    expect(goes(unsorted("bank statement march.pdf"))).toBe(false);
    expect(goes(unsorted("Driving Licence (front).pdf"))).toBe(false);
    expect(goes(unsorted("drivers-license.pdf"))).toBe(false);
    expect(goes(unsorted("nadia_nid.pdf"))).toBe(false);
    expect(goes(unsorted("Statement March reference 1234.pdf"))).toBe(false);
    expect(goes(unsorted("letter.pdf", { checks: "found", findings: ["iban"] }))).toBe(false);
  });

  it("counts a file as put away only once its note has left where uploads land", () => {
    const here = file("unorganized/files/a.pdf");
    const moved = file("documents/files/b.pdf");
    const locked = file("unorganized/files/c.pdf", { class: "vault" });
    const { client: record } = tab(...[here, moved, locked].map((one) => noteOf(one, "2026-12-03")));
    const { waiting, away } = handedFiles(
      shelfOf(record, [here, moved, locked]).all,
      new Set([here, moved, locked].map(({ sha256 }) => sha256)),
    );
    expect(waiting.map(({ name }) => name)).toEqual(["a.pdf"]);
    expect(away.map(({ name }) => name)).toEqual(["b.pdf"]);
  });
});
