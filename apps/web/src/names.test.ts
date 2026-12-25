import { describe, expect, it } from "vite-plus/test";

import {
  fieldLabel,
  groupLabel,
  guessKinds,
  nameOf,
  opensToAgents,
  plainLine,
  plainly,
  timeLeft,
  typedKind,
  whoSees,
} from "./names.ts";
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

it("counts whole days to a deadline", () => {
  const now = new Date(2026, 11, 23, 23, 30).getTime();
  expect(timeLeft("2027-05-31", now)).toBe("159 days left");
  expect(timeLeft("2026-12-24", now)).toBe("1 day left");
  expect(timeLeft("2026-12-23", now)).toBe("Due today");
  expect(timeLeft("2026-12-22", now)).toBe("The deadline has passed");
  expect(timeLeft("2027-05", now)).toBeUndefined();
});

it("keeps a typed kind under the name Kipi knows it by", () => {
  expect(["ID card", " identity card", "Résumé", "resume", "Birth certificate"].map(typedKind)).toEqual([
    "national-id",
    "national-id",
    "résumé",
    "cv",
    "birth-certificate",
  ]);
});

it("knows when an answer could let agents read a file, even while it's still being read", () => {
  const pdf = file({ mime: "application/pdf" });
  expect(opensToAgents(pdf, "transcript")).toBe(true);
  expect(opensToAgents({ ...pdf, checks: "unreadable" }, "transcript")).toBe(true);
  expect(opensToAgents(pdf, "passport")).toBe(false);
  expect(opensToAgents({ ...pdf, checks: "found" }, "transcript")).toBe(false);
  expect(opensToAgents({ ...pdf, confirmed: true }, "transcript")).toBe(false);
  expect(opensToAgents(file(), "photo")).toBe(false);
});

it("says stored values the way people do, and leaves names and addresses alone", () => {
  expect(plainLine("ielts-academic · 2026-11-02 · expires 2028-11")).toBe(
    "IELTS Academic · 2 November 2026 · expires November 2028",
  );
  expect(["toefl-ibt", "northvale", "https://campus.tum.de", "2026"].map(plainly)).toEqual([
    "TOEFL iBT",
    "northvale",
    "https://campus.tum.de",
    "2026",
  ]);
});

it("says a line's dates in words, and leaves a file's name as its owner wrote it", () => {
  expect(plainLine("2025-07–2025-09 · expires 2028-11")).toBe(
    "July 2025–September 2025 · expires November 2028",
  );
  expect(plainLine("01_Passport_exp-2027-02.jpg")).toBe("01_Passport_exp-2027-02.jpg");
  expect(plainLine("scan 2027-02.pdf")).toBe("scan 2027-02.pdf");
});

it("calls a kind Kipi doesn't know by its plural, unless it can't be counted", () => {
  expect(
    ["Decision", "MusicGrade", "Hobby", "Branch", "Research", "Skills", "Volunteering"].map(groupLabel),
  ).toEqual(["Decisions", "Music Grades", "Hobbies", "Branches", "Research", "Skills", "Volunteering"]);
});
