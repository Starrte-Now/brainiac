// `brainiac scan` and `brainiac import` on the fixture student's files, sent to the fixture record through the real
// `import` tool: what each file becomes, and what importing it does to the record. packages/core covers the mapping
// and packages/base the record's side; this is the CLI between them.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { callTool, connect, listNotes, migrate, mutate } from "@brainiac/base";
import { nodeSql } from "@brainiac/base/node";
import JSZip from "jszip";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { importSources, readSource, scanReport } from "../src/imports.ts";
import type { Source } from "../src/imports.ts";

const FIXTURES = join(import.meta.dirname, "../../../fixtures");
const EXPORT = join(FIXTURES, "imports/linkedin-export");
const CV = join(FIXTURES, "imports/cv.pdf");
const NADIA = join(FIXTURES, "nadia");

// Read once, while the file loads: the first PDF a process reads loads pdf.js, which takes 6 to 10+ s on CI's
// Windows runner. Loading a file has no time limit; a `beforeAll` has Vitest's 10 s one.
const cv: Source = await readSource(CV);

const scratch = mkdtempSync(join(tmpdir(), "brainiac-import-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The export as LinkedIn sends it: a zip of its CSVs. */
async function zipped(): Promise<string> {
  const zip = new JSZip();
  for (const name of readdirSync(EXPORT)) zip.file(name, readFileSync(join(EXPORT, name)));
  const path = join(scratch, "linkedin-export.zip");
  writeFileSync(path, await zip.generateAsync({ type: "uint8array" }));
  return path;
}

/** The fixture record with its manifest, as the person made it, and a CLI connection's `import` calls. */
function record() {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  migrate(sql);
  sql.all(
    "INSERT INTO schema (version, manifest) VALUES (1, ?)",
    readFileSync(join(NADIA, "okf-base.yaml"), "utf8"),
  );
  for (const path of ["facts/roles/acme-intern-2025.md", "facts/education/bsc-northvale.md"]) {
    const raw = readFileSync(join(NADIA, path), "utf8");
    mutate(sql, { op: "create", path, raw, class: "normal" }, { actor: "human", now: Date.UTC(2026, 10, 1) });
  }
  const connection = connect(sql, { kind: "cli" }, Date.UTC(2026, 10, 1));
  const call = async (args: unknown) => {
    const answer = callTool(sql, "import", args, {
      actor: `connection:${connection.id}`,
      connection,
      now: Date.UTC(2026, 11, 1),
    });
    if (!answer.ok) throw new Error(answer.error);
    return answer.value;
  };
  return { sql, call };
}

describe("brainiac scan", () => {
  it("reads the export as a zip or a folder alike, and the CV's text from its PDF", async () => {
    const zip = await readSource(await zipped());
    const folder = await readSource(EXPORT);
    expect(zip.plan).toEqual(folder.plan);
    expect(cv.as).toBe("a CV");
    expect(cv.plan.inbox[0]?.text).toContain(
      "Experience\nTeaching Assistant, Compilers, Northvale University, Sep 2025 to present\n",
    );
    expect(scanReport(zip).slice(0, 4)).toEqual([
      `${join(scratch, "linkedin-export.zip")}: a LinkedIn export`,
      "  Education  BSc Computer Science, Northvale University  facts/education/bsc-computer-science-northvale-university.md (sensitive)",
      "  Role       Teaching Assistant, Northvale University    facts/roles/teaching-assistant-northvale-university-2025.md",
      "  Role       Software Engineering Intern, Acme Robotics  facts/roles/software-engineering-intern-acme-robotics-2025.md",
    ]);
  });

  it("refuses the folder this computer syncs, and files it can't read", async () => {
    await expect(readSource(NADIA, NADIA)).rejects.toThrow(/in your record already/);
    const docx = join(scratch, "cv.docx");
    writeFileSync(docx, "");
    await expect(readSource(docx)).rejects.toThrow(/a CV \(\.pdf, \.txt or \.md\)/);
  });
});

describe("brainiac import", () => {
  it("proposes the export's new role, leaves out what the record has, and puts the CV in the inbox; again, it does nothing", async () => {
    const { sql, call } = record();
    const sources = [await readSource(await zipped()), cv];
    // The school holds grades, which this connection (no sensitive scope) can't import, and it is told how to.
    expect((await importSources(sources, call)).lines).toEqual([
      "Proposed 1 note: each waits for you to accept or reject it.",
      'Added 3 inbox items: say "file my inbox" to your Claude, or run brainiac filing now.',
      "Already in your record: 1 item.",
      "  facts/roles/software-engineering-intern-acme-robotics-2025.md, as facts/roles/acme-intern-2025.md",
      "Not imported: 1 note.",
      "  facts/education/bsc-computer-science-northvale-university.md: This connection can't see sensitive notes, so it can't import one. Grant it the sensitive scope on the account page, then import again.",
    ]);
    const [proposal] = sql.all<{ patch: string }>("SELECT patch FROM proposals WHERE status = 'open'");
    expect(JSON.parse(proposal?.patch ?? "[]")[0].path).toBe(
      "facts/roles/teaching-assistant-northvale-university-2025.md",
    );
    expect(listNotes(sql, { type: "InboxItem" }).length).toBe(3);

    const again = await importSources(sources, call);
    expect(again.lines[0]).toBe("Already in your record: 5 items.");
    expect(listNotes(sql, { type: "InboxItem" }).length).toBe(3);
  });
});

/** A new account's record, with no types of its own yet, and its own Claude's connection: write, sensitive scope. */
function newRecord() {
  const sql = nodeSql(new DatabaseSync(":memory:"));
  migrate(sql);
  const made = connect(sql, { kind: "cli" }, Date.UTC(2026, 10, 1));
  sql.all("UPDATE connections SET level = 'write', sensitive = 1 WHERE id = ?", made.id);
  const connection = { ...made, level: "write" as const, sensitive: true };
  const call = async (args: unknown) => {
    const answer = callTool(sql, "import", args, {
      actor: `connection:${connection.id}`,
      connection,
      now: Date.UTC(2026, 11, 1),
    });
    if (!answer.ok) throw new Error(answer.error);
    return answer.value;
  };
  return { sql, call };
}

/** What a source leaves out, as `what: why` lines in a fixed order: a folder lists its files in the OS's. */
const left = (source: Source) => source.plan.left.map(({ what, why }) => `${what}: ${why}`).toSorted();

// fixtures/vaults: the fixture student's record as different people keep theirs (fixtures/README.md). Every
// expectation here was a defect found by importing them into separate accounts on a stage.
describe("brainiac import, on vaults people really have", () => {
  const VAULTS = join(FIXTURES, "vaults");
  const importing = async (vault: string) => {
    const source = await readSource(join(VAULTS, vault));
    const { sql, call } = newRecord();
    const first = await importSources([source], call);
    const again = await importSources([source], call);
    return { source, first, again, sql };
  };

  it("takes an hq-shaped vault's own types as they are, and says which of its notes don't fit a type Brainiac has", async () => {
    const { source, first, again } = await importing("hq-shaped");
    // Its Decision, Signal, Place and Guide notes have no schema here yet and come in as they are. Its roles say
    // `company` where a Role says `org`, and its Profile is the person, not a profile on a site.
    expect(first.lines).toEqual([
      "Proposed 26 notes: each waits for you to accept or reject it.",
      "Not imported: 4 notes.",
      "  facts/profile.md: site is required. Example: site: linkedin url is required. Example: url: https://www.linkedin.com/in/nadia-karim",
      "  facts/roles/acme-intern-2025.md: org is required. Example: org: Acme Robotics",
      "  facts/roles/fleetwise-engineer-2027.md: org is required. Example: org: Acme Robotics",
      "  facts/roles/northvale-ta-2024.md: org is required. Example: org: Acme Robotics",
    ]);
    expect(left(source)).toEqual([
      "1 other file: not notes, so left on disk: upload files on the site",
      "dashboard.md: it has no type",
    ]);
    expect(again.lines[0]).toBe("Already in your record: 26 items.");
  });

  it("keeps ID and money notes on the laptop, each for its own reason, and refuses a role with only a year", async () => {
    const { source, first } = await importing("jobseeker");
    expect(first.lines).toEqual([
      "Proposed 9 notes: each waits for you to accept or reject it.",
      "Not imported: 1 note.",
      "  facts/roles/library-volunteer.md: start must be a date like 2026-11-02 (was a number). Example: start: 2026-11-02",
    ]);
    expect(left(source)).toEqual([
      expect.stringMatching(/^facts\/roles\/payroll-note\.md: it prints an ID or account number/),
      expect.stringMatching(/^finance\/salary-history\.md: it's in identity\/ or finance\//),
      expect.stringMatching(/^identity\/passport\.md: it prints an ID or account number/),
    ]);
  });

  it("gets through a messy vault: a Windows-saved note comes in, two copies that disagree are named, and again changes nothing", async () => {
    const { source, first, again, sql } = await importing("messy");
    expect(first.lines[0]).toBe("Proposed 10 notes: each waits for you to accept or reject it.");
    // A role with its dates in words and an empty template don't meet the Role every record has.
    expect(first.lines.slice(-3)).toEqual([
      "Not imported: 2 notes.",
      expect.stringMatching(
        /^ {2}Rôles\/Stage d'été 2024\.md: start must be a date like 2026-11-02 \(was "June 2024"\)/,
      ),
      expect.stringMatching(/^ {2}templates\/role-template\.md: org is required/),
    ]);
    // Saved with a byte-order mark and CRLF line endings.
    expect(source.plan.notes.map((note) => note.path)).toContain("facts/roles/windows-saved.md");
    // Whichever copy the folder lists first is proposed; the other is left out, and the person hears they differ.
    const twins = first.lines.filter((line) => line.includes("They disagree on"));
    expect(twins.map((line) => line.replace(/^.*They disagree on /, "")).toSorted()).toEqual([
      "cgpa: check which is right",
      "position: check which is right",
    ]);
    expect(left(source)).toEqual([
      "2 other files: not notes, so left on disk: upload files on the site",
      "Education.md: it has no type",
      "cv notes.md: its front-matter isn't valid YAML",
      "empty.md: it has no type",
      "tabs.md: its front-matter isn't valid YAML",
    ]);
    const proposed = () => sql.all("SELECT id FROM proposals WHERE status = 'open'").length;
    expect(proposed()).toBe(10);
    expect(again.lines[0]).toBe("Already in your record: 12 items.");
    expect(proposed()).toBe(10);
  });
});
