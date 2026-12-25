import type { Fields } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { askReport } from "../src/ask.ts";
import { tell } from "../src/tell.ts";

const BSC = {
  id: "01M6A6FT00TTWJ9B75727G2EWN",
  path: "facts/education/bsc-northvale.md",
  type: "Education",
  title: "BSc Computer Science, Northvale University",
  rev: 1,
  values: { title: "BSc Computer Science, Northvale University", cgpa: 3.82, scale: 4, tags: ["bsc", "cs"] },
  unverified: ["title", "cgpa"],
  passages: [{ section: "Courses worth mentioning", text: "- Compilers (A)\n- Machine Learning (A-)" }],
};
const TUTOR = {
  id: "01M6AGSCW0VCVQ4638KZVD05RK",
  path: "facts/roles/tutor.md",
  type: "Role",
  title: "Tutor",
};

describe("kipi ask", () => {
  it("prints each note's values and words, marks what nobody checked, and names where else it is said", () => {
    const answer = {
      notes: [BSC],
      pages: [{ file: "ab", page: 2, cite: "file:ab#p2", text: "CGPA 3.82" }],
      alsoMentionedIn: [{ ...TUTOR, rev: 1, line: "Tutored for the BSc." }],
    };
    expect(askReport(answer, "record")).toEqual([
      "BSc Computer Science, Northvale University  (facts/education/bsc-northvale.md)",
      "  cgpa: 3.82 *",
      "  scale: 4",
      "  tags: bsc, cs",
      "  Courses worth mentioning",
      "  - Compilers (A)",
      "  - Machine Learning (A-)",
      "",
      "file:ab#p2",
      "  CGPA 3.82",
      "",
      "Also in:",
      "  Tutor  (facts/roles/tutor.md): Tutored for the BSc.",
      "",
      "* You haven't checked this value.",
    ]);
  });

  it("lists the rest of a kind the question names, and says how many it left out", () => {
    const every = [
      { kind: "Role", notes: 60, rest: [{ ...TUTOR, values: { org: "Library" } }], notListed: 9 },
    ];
    expect(askReport({ notes: [], every }, "record")).toEqual([
      "Tutor  (facts/roles/tutor.md)",
      "  org: Library",
      "",
      "9 more of kind Role aren't listed here.",
    ]);
  });

  it("says when nothing answers, when search is behind, and when the answer is this computer's copy", () => {
    expect(
      askReport({ notes: [], unindexed: { failed: [], pending: 1 }, scope: { sensitive: false } }, "copy"),
    ).toEqual([
      "Nothing in your record that this computer may see answers that.",
      "",
      "1 note is still being indexed.",
      "Sensitive notes (grades, scores, IDs, health, money) weren't searched: this computer can't see them.",
      "Your record can't be reached, so this is from this computer's copy, by keyword only.",
    ]);
  });

  it("never lets a note's words drive the terminal, and leaves Bangla spelled as it was", () => {
    const text = "\u001b[2Jgone\u202E\nর\u200D্যাব";
    const values = { "org\u001b[1A\n": "Lib\u001brary" };
    const told = askReport(
      { notes: [{ ...TUTOR, title: "a\u0007b", values, passages: [{ text }] }] },
      "record",
    );
    expect(told).toEqual([
      "a?b  (facts/roles/tutor.md)",
      "  org?[1A?: Lib?rary",
      "  ?[2Jgone?",
      "  র\u200D্যাব",
      "",
    ]);
  });
});

const refusing = (answer: Fields) => tell("x", { sensitive: false }, async () => answer);

describe("kipi tell", () => {
  it("puts the text in the inbox, sensitive only when asked", async () => {
    const sent: Array<object> = [];
    const add = async (args: object) => {
      sent.push(args);
      return { status: "applied", id: "x", rev: 1, run: "r", path: "inbox/x.md" };
    };
    expect(await tell("  I start at Acme on Monday\n", { sensitive: false }, add)).toBe(
      "In your inbox, for your Claude to file: inbox/x.md",
    );
    await tell("IELTS 8.0", { sensitive: true }, add);
    expect(sent).toEqual([{ text: "I start at Acme on Monday\n" }, { text: "IELTS 8.0\n", sensitive: true }]);
  });

  it("fails with the record's own reason when it refuses", async () => {
    await expect(
      refusing({ status: "forbidden", message: "This connection can only read." }),
    ).rejects.toThrow("Not added. This connection can only read.");
    await expect(
      refusing({ status: "invalid", issues: [{ field: "body", message: "This looks like a password." }] }),
    ).rejects.toThrow("This looks like a password.");
  });
});
