import { describe, expect, it } from "vite-plus/test";

import { fieldLabel, guessKinds, nameOf, whoSees } from "./names.ts";
import type { FileItem } from "./record.ts";

const file = (change: Partial<FileItem> = {}): FileItem => ({
  sha256: "a".repeat(64),
  class: "unclassified",
  kind: null,
  mime: "image/jpeg",
  bytes: 140_400,
  checks: "clean",
  findings: [],
  confirmed: false,
  path: "unorganized/files/upload.jpg",
  name: "IMG_0042.jpg",
  shared: false,
  ...change,
});
const likely = (name: string, findings: ReadonlyArray<string> = []) =>
  guessKinds({ name, mime: "image/jpeg", findings }).likely;

describe("a file's name", () => {
  it("is what the person called it until they say what it is", () => {
    expect(nameOf("Uploaded document", file())).toBe("IMG_0042.jpg");
    expect(nameOf("Uploaded document", file({ confirmed: true, kind: "passport" }))).toBe("Passport");
    expect(nameOf("My first passport", file())).toBe("My first passport");
  });
});

describe("what a file probably is", () => {
  it.each([
    ["Pass 2024.pdf", "passport"],
    ["パスポート.jpg", "passport"],
    ["ID-kort.png", "national-id"],
    ["residence-card.webp", "national-id"],
    ["foto-35x45-600dpi.jpg", "photo"],
    ["33x48.jpg", "photo"],
    ["final FINAL cv (2).docx", "cv"],
    ["TOEFL score report.pdf", "test-report"],
    ["Examensbevis.pdf", "certificate"],
    ["IMG_0042.heic", undefined],
  ])("%s", (name, kind) => expect(likely(name)).toBe(kind));
  it("trusts the page over the name", () => {
    expect(likely("IMG_20260411_103344.jpg", ["mrz"])).toBe("passport");
    expect(likely("ID-kort.png", ["mrz"])).toBe("national-id");
  });
  it("offers every kind once", () => {
    const { kinds } = guessKinds(file({ name: "passport.jpg" }));
    expect(new Set(kinds).size).toBe(kinds.length);
  });
});

it("says who can see a file without the checks' own words", () => {
  expect(whoSees(file({ class: "vault", findings: ["mrz"] }))).toMatch(/^In your vault\..*passport or ID/);
  expect(whoSees(file())).toBe("Only you can see it until you say what it is.");
});

it("names fields the way people do", () => {
  expect([fieldLabel("cgpa"), fieldLabel("title_short"), fieldLabel("deadline")]).toEqual([
    "CGPA",
    "Title short",
    "Deadline",
  ]);
});
