import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  csvRows,
  fromCv,
  fromLinkedIn,
  fromVault,
  IMPORT_CHARS,
  isLinkedIn,
  linkedInDate,
} from "./imports.ts";
import { parseNote, str } from "./note.ts";

const EXPORT = join(import.meta.dirname, "../../../fixtures/imports/linkedin-export");
const exported = new Map(readdirSync(EXPORT).map((name) => [name, readFileSync(join(EXPORT, name), "utf8")]));

describe("reading a LinkedIn export", () => {
  it("reads quoted cells with commas, quotes and line breaks, and a byte-order mark", () => {
    expect(csvRows('﻿Name,Note\r\n"Acme, Inc.","said ""hi""\nthen left"\r\n\r\nSolo,\n')).toEqual([
      { Name: "Acme, Inc.", Note: 'said "hi"\nthen left' },
      { Name: "Solo", Note: "" },
    ]);
  });

  it("keeps a month a month and a year a year, and never makes up a day", () => {
    expect(linkedInDate("Jul 2025")).toBe("2025-07");
    expect(linkedInDate("2025-03-14")).toBe("2025-03-14");
    expect(linkedInDate("2021")).toBe("2021");
    expect(linkedInDate("")).toBeUndefined();
  });

  it("makes each position a Role and each school an Education, and sends the rest about the person to the inbox", () => {
    expect(isLinkedIn(exported)).toBe(true);
    const plan = fromLinkedIn(exported);
    expect(plan.notes.map((note) => [note.path, parseNote(note.raw).data])).toEqual([
      [
        "facts/education/bsc-computer-science-northvale-university.md",
        {
          type: "Education",
          title: "BSc Computer Science, Northvale University",
          institution: "Northvale University",
          degree: "BSc Computer Science",
          start: "2021",
          end: "2025",
        },
      ],
      [
        "facts/roles/teaching-assistant-northvale-university-2025.md",
        {
          type: "Role",
          title: "Teaching Assistant, Northvale University",
          org: "Northvale University",
          start: "2025-09",
          current: true,
        },
      ],
      [
        "facts/roles/software-engineering-intern-acme-robotics-2025.md",
        {
          type: "Role",
          title: "Software Engineering Intern, Acme Robotics",
          org: "Acme Robotics",
          start: "2025-07",
          end: "2025-09",
        },
      ],
    ]);
    expect(plan.notes[0]?.raw).toMatch(
      /---\nThesis on low-resource named entity recognition\.\n\nProgramming club$/,
    );
    expect(plan.notes[1]?.raw).toMatch(/---\nRuns the weekly Compilers labs, for 120 students\.$/);
    expect(plan.inbox.map((item) => item.label)).toEqual(["Certifications.csv, 1 row", "Skills.csv, 4 rows"]);
    expect(plan.inbox[1]?.text).toContain("- Name: Python\n- Name: TypeScript\n");
    expect(JSON.stringify(plan)).not.toContain("Okafor");
    expect(plan.left).toEqual([
      { what: "1 other file", why: "about other people or LinkedIn itself, not your record" },
    ]);
  });

  it("keeps out a file or a position that prints an ID number, and a position it can't name", () => {
    const plan = fromLinkedIn(
      new Map([
        [
          "Positions.csv",
          "Company Name,Title,Started On,Description\n,Volunteer,Jan 2024,\nExample Travel,Guide,Mar 2023,Passport No. XK1234567 on file\n",
        ],
        ["Certifications.csv", "Name,License Number\nDriving,Driver's license number: DL 12345678\n"],
      ]),
    );
    expect(plan.notes).toEqual([]);
    expect(plan.inbox).toEqual([]);
    expect(plan.left.map((left) => left.what)).toEqual([
      "Positions.csv: Volunteer",
      "Certifications.csv, 1 row",
      "facts/roles/guide-example-travel-2023.md",
    ]);
  });
});

describe("a LinkedIn role with only a year, or no start at all", () => {
  it("keeps the year, and asks through the inbox only for a start LinkedIn doesn't give", () => {
    const plan = fromLinkedIn(
      new Map([
        [
          "Positions.csv",
          "Company Name,Title,Started On,Finished On\nNorthvale City Library,Coding Club Volunteer,2019,2020\nAcme Robotics,Intern,,Aug 2025\n",
        ],
      ]),
    );
    expect(plan.notes.map((note) => parseNote(note.raw).data)).toMatchObject([
      { org: "Northvale City Library", start: "2019", end: "2020" },
    ]);
    expect(plan.inbox).toMatchObject([
      { label: "Positions.csv, 1 role without a start date", text: expect.stringContaining("Acme Robotics") },
    ]);
  });
});

const readVault = (fields: string) => {
  const [note] = fromVault(new Map([["facts/a.md", `---\n${fields}---\nBody.\n`]])).notes;
  expect(note?.raw.endsWith("---\nBody.\n")).toBe(true);
  return parseNote(note?.raw ?? "").data;
};

describe("reading an OKF vault", () => {
  const NADIA = join(import.meta.dirname, "../../../fixtures/nadia");
  const vault = new Map<string, string | undefined>(
    readdirSync(NADIA, { recursive: true, encoding: "utf8" })
      .filter((path) => path.includes("."))
      .map((path) => [path, readFileSync(join(NADIA, path), "utf8")]),
  );

  it("keeps each typed note as it is, at its path, sensitive in a sensitive area, without a verified mark", () => {
    const plan = fromVault(vault);
    expect(plan.notes.length).toBe([...vault.keys()].filter((path) => path.endsWith(".md")).length);
    for (const note of plan.notes) {
      const raw = vault.get(note.path) ?? "";
      expect(note.raw).toBe(raw.replace(/^verified: .*\n/m, ""));
      expect(note.sensitive ?? false).toBe(
        /^(facts\/tests|people|facts\/education)\/|^documents\/transcript/.test(note.path),
      );
    }
    expect(plan.left).toEqual([]);
  });

  it("reads a job, a degree and a profile written in another vault's terms, and keeps what they said", () => {
    expect(readVault("type: Role\ntitle: Engineer\ncompany: Acme\nstart: 2025-06\nend: present\n")).toEqual({
      type: "Role",
      title: "Engineer",
      company: "Acme",
      start: "2025-06",
      org: "Acme",
      current: true,
    });
    expect(
      readVault('type: Education\nuniversity: Northvale\ndegree: BSc\ncgpa: "3.90/4.00"\n'),
    ).toMatchObject({
      institution: "Northvale",
      cgpa: 3.9,
      scale: 4,
    });
    expect(readVault('type: Education\ninstitution: A\nschool: B\ncgpa: "3.7"\nscale: 5\n')).toMatchObject({
      institution: "A",
      cgpa: 3.7,
      scale: 5,
    });
    expect(readVault("type: Profile\nname: Nadia Karim\nheadline: Engineer\n")).toMatchObject({ type: "Me" });
  });

  it("leaves alone what is already in Kipi's terms, and what could be read two ways", () => {
    for (const fields of [
      "type: Role\norg: Acme\ncompany: Acme Ltd\nstart: 2025-06\nend: 2025-09\n",
      'type: Education\ninstitution: Northvale\ncgpa: "First class"\nend: "soon"\n',
      "type: Profile\nsite: linkedin\nurl: https://www.linkedin.com/in/nadia\n",
      "type: Project\ncompany: Acme\nend: present\n",
    ]) {
      const raw = `---\n${fields}---\n`;
      expect(fromVault(new Map([["facts/a.md", raw]])).notes[0]?.raw).toBe(raw);
    }
  });

  it("leaves out untyped notes, ID and finance notes and files, and never changes what it read", () => {
    const files = new Map<string, string | undefined>([
      ["journal/monday.md", "# Monday\n\nNo front-matter here.\n"],
      ["identity/passport.md", "---\ntype: IdDocument\nkind: passport\n---\n"],
      ["documents/files/transcript.pdf", undefined],
      ["broken.md", "---\ntype: [Role\n---\n"],
    ]);
    const before = JSON.stringify([...files]);
    expect(fromVault(files)).toEqual({
      notes: [],
      inbox: [],
      left: [
        { what: "journal/monday.md", why: "it has no type" },
        { what: "identity/passport.md", why: expect.stringMatching(/vault/) },
        { what: "broken.md", why: "its front-matter isn't valid YAML" },
        { what: "1 other file", why: "not notes, so left on disk: upload files on the site" },
      ],
    });
    expect(JSON.stringify([...files])).toBe(before);
  });

  it("says a finance note is left out for where it is, not for a number it doesn't print", () => {
    const [left] = fromVault(
      new Map([["finance/salary.md", "---\ntype: Fact\ntitle: Salary\n---\n61,000\n"]]),
    ).left;
    expect(left?.why).toMatch(/identity\/ or finance\//);
    expect(left?.why).not.toMatch(/prints/);
  });

  it("leaves out a note too long for the record, and still imports the rest", () => {
    const long = `---\ntype: Fact\ntitle: Pasted\n---\n${"x".repeat(IMPORT_CHARS)}`;
    const plan = fromVault(
      new Map([
        ["big.md", long],
        ["facts/roles/ta.md", "---\ntype: Role\ntitle: Teaching Assistant\n---\n"],
      ]),
    );
    expect(plan.notes.map((note) => note.path)).toEqual(["facts/roles/ta.md"]);
    expect(plan.left).toEqual([
      { what: "big.md", why: expect.stringMatching(/longer than one note can be/) },
    ]);
    expect(fromCv("cv.txt", "y".repeat(IMPORT_CHARS)).inbox).toEqual([]);
    expect(fromCv("cv.txt", "y".repeat(IMPORT_CHARS - 100)).inbox).toHaveLength(1);
  });
});

describe("reading a CV", () => {
  it("sends its text to the inbox, and never one that prints an ID number", () => {
    expect(fromCv("cv.pdf", "  Nadia Karim\nBSc Computer Science\n").inbox).toEqual([
      {
        label: "cv.pdf",
        text: "A CV the person sent with kipi import.\n\nNadia Karim\nBSc Computer Science\n",
      },
    ]);
    const secret = fromCv("cv.pdf", "Nadia Karim\nPassport No. XK1234567\n");
    expect(secret.inbox).toEqual([]);
    expect(secret.left[0]?.why).toMatch(/vault/);
    expect(fromCv("scan.pdf", "  \n").left).toEqual([{ what: "scan.pdf", why: "it has no text to read" }]);
  });
});

const fileKind = fc.constantFrom(
  "typed",
  "verified",
  "marked",
  "untyped",
  "broken",
  "secret",
  "long",
  "atLimit",
  "attachment",
  "manifest",
);
const folder = fc.constantFrom(
  "",
  "facts/roles/",
  "facts/tests/",
  "people/",
  "identity/",
  "finance/",
  "deep/a/b/",
);
const factNote = (extra: string, body = "Body\n") => `---\ntype: Fact\ntitle: A fact\n${extra}---\n${body}`;
const textOf = (kind: string): string | undefined => {
  switch (kind) {
    case "typed":
      return factNote("");
    case "verified":
      return factNote("verified: {by: human, fields: [title]}\n");
    case "marked":
      return `\ufeff${factNote("").replaceAll("\n", "\r\n")}`;
    case "untyped":
      return "# A page\n";
    case "broken":
      return "---\ntype: [Role\n---\n";
    case "secret":
      return factNote("", "Pay to GB29NWBK60161331926819 by Friday\n");
    case "long":
      return factNote("", "x".repeat(IMPORT_CHARS));
    case "atLimit": {
      const head = factNote("", "");
      return head + "x".repeat(IMPORT_CHARS - head.length);
    }
    case "manifest":
      return "schema_version: 1\ntypes: {}\n";
    default:
      return undefined;
  }
};

describe("reading a folder (property)", () => {
  it("puts every file in exactly one place, sends nothing the record would refuse, and changes no byte it sends", () => {
    const vault = fc.uniqueArray(fc.tuple(folder, fileKind, fc.integer({ min: 0, max: 99 })), {
      selector: ([dir, , n]) => `${dir}${n}`,
      maxLength: 12,
    });
    fc.assert(
      fc.property(vault, (entries) => {
        const files = new Map<string, string | undefined>(
          entries.map(([dir, kind, n]) => [
            kind === "manifest" ? "okf-base.yaml" : `${dir}${n}.${kind === "attachment" ? "pdf" : "md"}`,
            textOf(kind),
          ]),
        );
        const before = JSON.stringify([...files]);
        const plan = fromVault(files);
        expect(JSON.stringify([...files])).toBe(before);

        const sent = plan.notes.map((note) => note.path);
        const named = plan.left.map((item) => item.what).filter((what) => files.has(what));
        const others = plan.left.find((item) => / other files?$/.test(item.what));
        const attachments = [...files.keys()].filter((path) => path.endsWith(".pdf")).length;
        expect([...sent, ...named].toSorted()).toEqual(
          [...files.keys()].filter((path) => path.endsWith(".md")).toSorted(),
        );
        expect(new Set([...sent, ...named]).size).toBe(sent.length + named.length);
        expect(others?.what ?? "0 other files").toBe(
          `${attachments} other file${attachments === 1 ? "" : "s"}`,
        );
        expect(plan.inbox).toEqual([]);

        for (const note of plan.notes) {
          const raw = files.get(note.path) ?? "";
          expect(note.raw).toBe(raw.replace(/^verified: .*\r?\n/m, ""));
          expect(note.raw.length).toBeLessThanOrEqual(IMPORT_CHARS);
          expect(note.path).not.toMatch(/^(identity|finance)\//);
          expect(note.raw).not.toContain("GB29NWBK60161331926819");
          expect(note.sensitive ?? false).toBe(
            /^(facts\/tests|people|facts\/education)\/|^documents\/transcript/.test(note.path),
          );
        }
      }),
      { numRuns: 300 },
    );
  });
});

const cell = (values: ReadonlyArray<string>) => fc.constantFrom(...values);

describe("reading a LinkedIn export (property)", () => {
  it("accounts for every position once: a Role, a question for the inbox, or left out with its reason", () => {
    const row = fc.record({
      org: cell(["Acme Robotics", "Northvale University", ""]),
      title: cell(["Intern", "Teaching Assistant", ""]),
      description: cell(["", "Built things.", "Paid to GB29NWBK60161331926819"]),
      started: cell(["Jun 2025", "2025-06-01", "2019", "", "last spring"]),
      finished: cell(["Aug 2025", "", "2020"]),
    });
    fc.assert(
      fc.property(fc.array(row, { maxLength: 8 }), (rows) => {
        const csv = `Company Name,Title,Description,Location,Started On,Finished On\n${rows
          .map((r) => `${r.org},${r.title},${r.description},Northvale,${r.started},${r.finished}\n`)
          .join("")}`;
        const plan = fromLinkedIn(new Map([["Positions.csv", csv]]));
        const asked = [...plan.inbox.map((item) => item.label), ...plan.left.map((item) => item.what)]
          .map((label) => /^Positions\.csv, (\d+) roles? without a start date$/.exec(label)?.[1])
          .find((count) => count !== undefined);
        const leftOut = plan.left.filter((item) => !item.what.endsWith("without a start date")).length;
        expect(plan.notes.length + Number(asked ?? 0) + leftOut).toBe(rows.length);
        for (const note of plan.notes) {
          const { data } = parseNote(note.raw);
          expect(data).toMatchObject({ type: "Role", org: expect.any(String), title: expect.any(String) });
          expect(str(data["start"])).toMatch(/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/);
          expect(note.raw).not.toContain("GB29NWBK60161331926819");
        }
        for (const item of plan.inbox) expect(item.text).not.toContain("GB29NWBK60161331926819");
      }),
      { numRuns: 500 },
    );
  });
});

describe("naming a note's file (property)", () => {
  it("makes a short, plain name from any title and company, however long or strange, and always comes back", () => {
    const name = fc.oneof(
      fc.constantFrom(
        "Intern",
        "Société Générique",
        "Ünïcödé Größe",
        "নর্থভেল",
        "R&D / Platform",
        "C++ Engineer",
      ),
      fc
        .tuple(
          fc.constantFrom("-", "\u2013", " ", "_", ".", "/", "é", "A", "9", "- "),
          fc.integer({ min: 1, max: 50_000 }),
        )
        .map(([unit, n]) => unit.repeat(n)),
      fc
        .tuple(
          fc.constantFrom("Acme", "é", "Z"),
          fc.constantFrom("-", " - ", "--"),
          fc.integer({ min: 1, max: 20_000 }),
        )
        .map(([word, mark, n]) => `${word}${mark.repeat(n)}${word}`),
    );
    fc.assert(
      fc.property(name, name, (org, title) => {
        const csv = `Company Name,Title,Description,Location,Started On,Finished On\n${org},${title},,Northvale,Jun 2025,Aug 2025\n`;
        const { notes, left } = fromLinkedIn(new Map([["Positions.csv", csv]]));
        const empty = org.trim() === "" || title.trim() === "";
        const [, file] = /^facts\/roles\/(.*)\.md$/.exec(notes[0]?.path ?? "") ?? [];
        const checked = empty
          ? { kind: "empty" as const, counts: [notes.length, left.length] }
          : notes.length === 0
            ? {
                kind: "long" as const,
                tooLong: left.length === 1 && /longer than one note can be/.test(left[0]?.why ?? ""),
                bigInput: org.length + title.length > IMPORT_CHARS / 4,
              }
            : {
                kind: "note" as const,
                count: notes.length,
                validName: file !== undefined && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(file) && file.length <= 60,
                hasYearWhenShort: file !== undefined && (file.length >= 59 || /(^|-)2025$/.test(file)),
              };
        expect(checked).toEqual(
          empty
            ? { kind: "empty", counts: [0, 1] }
            : notes.length === 0
              ? { kind: "long", tooLong: true, bigInput: true }
              : { kind: "note", count: 1, validName: true, hasYearWhenShort: true },
        );
      }),
      { numRuns: 300 },
    );
  });
});
