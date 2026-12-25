import { describe, expect, it } from "vite-plus/test";

import { titleHash } from "./profiles.ts";
import { detect } from "./review.ts";
import type { ReviewNote } from "./review.ts";
import { breachesOf, broken, ruleIssues, rulesIn } from "./rules.ts";

const DASH = String.fromCodePoint(0x20_14);
const HACKER = { say: "Certified Ethical Hacker", unless: "Team Matrix", because: "it is a course" };
const RULES = [{ say: "CEH" }, HACKER, { say: DASH }];
const says = (text: string) => broken(RULES, text).map(({ say }) => say);

describe("words never to write", () => {
  it("finds them in any case and spacing, as words of their own", () => {
    expect(says("I am CEH certified")).toEqual(["CEH"]);
    expect(says("ceh.")).toEqual(["CEH"]);
    expect(says("CEHL and xCEH")).toEqual([]);
    expect(says("certified  ethical\nhacker")).toEqual([HACKER.say]);
    expect(says(`Runs${DASH}fast`)).toEqual([DASH]);
  });

  it("lets a phrase stand beside what excuses it, in the same paragraph only", () => {
    expect(says("Certified Ethical Hacker program (Team Matrix)")).toEqual([]);
    expect(says("Team Matrix.\n\nCertified Ethical Hacker")).toEqual([HACKER.say]);
  });

  it("reads through markup, full-width letters and characters nobody sees", () => {
    const shown = [
      "C**E**H",
      "[CE](https://a.example)H",
      "`CEH`",
      "C<b>E</b>H",
      "C<!-- x -->EH",
      String.raw`\CEH`,
    ];
    for (const text of [...shown, "\uFF23\uFF25\uFF28", "C\u200BEH", "C\u00ADEH"])
      expect(says(text), text).toEqual(["CEH"]);
    expect(says("C<!-- a\n\nb -->EH")).toEqual(["CEH"]);
    expect(says("Security course <!-- CEH -->")).toEqual(["CEH"]);
    const long = "x".repeat(5000);
    for (const text of [`C<b title="${long}">E</b>H`, `[CE](https://a.example/${long})H`])
      expect(says(text)).toEqual(["CEH"]);
    expect(says("**Certified** _Ethical_ Hacker, **Team** Matrix")).toEqual([]);
  });

  it("isn't excused by words a reader never sees", () => {
    for (const hidden of [
      "<!-- Team Matrix -->",
      "[x](https://a.example/Team%20Matrix 'Team Matrix')",
      '<i title="Team Matrix">',
    ])
      expect(says(`Certified Ethical Hacker ${hidden}`), hidden).toEqual([HACKER.say]);
  });

  // Looking to the end from each opening takes minutes at this size, long past the test's own limit.
  it.each(["<!--", "<", "[", "[a](", "<a ", "&#", "\n", "Certified "])(
    "reads a text made of %j in one go",
    (piece) => {
      expect(says(piece.repeat(200_000 / piece.length))).toEqual([]);
    },
  );

  it("takes special characters as they are written", () => {
    expect(broken([{ say: "C++ (expert)" }], "c++ (expert) for years")).toHaveLength(1);
    expect(broken([{ say: "100%" }], "Kept 100% of clients")).toHaveLength(1);
  });

  it("reads rules only from the agents settings note, and says which entry isn't one", () => {
    const never = ["CEH", HACKER, { unless: "x" }, "\u200B", 5];
    const note = { type: "Settings", kind: "agents", never };
    expect(rulesIn(note)).toEqual([{ say: "CEH" }, HACKER]);
    expect(ruleIssues(note).map((issue) => /entry (\d)/.exec(issue)?.[1])).toEqual(["3", "4", "5"]);
    expect(rulesIn({ ...note, kind: "outputs" })).toEqual([]);
    expect(ruleIssues({ type: "Fact", never })).toEqual([]);
  });
});

const at = (data: ReviewNote["data"], body = "") =>
  breachesOf(RULES, data, `---\n---\n${body}`).map(({ field }) => field);
const noteAt = (path: string, data: ReviewNote["data"]): ReviewNote => ({ id: path, path, data, body: "" });

describe("where the rules hold", () => {
  it("holds a fact to them in its fields, and a draft or profile in its text too", () => {
    expect(at({ type: "Fact", title: "CEH", synced: { about: "CEH" } }, "Never CEH: why")).toEqual(["title"]);
    expect(at({ type: "Draft", title: "CV" }, "I am CEH certified")).toEqual(["body"]);
    expect(at({ type: "Me", title: "Nadia" }, "CEH")).toEqual(["body"]);
  });

  it("leaves alone what only records something: a decision, a document, an inbox item, the rules themselves", () => {
    for (const type of ["Decision", "Document", "InboxItem", "Diary", "Question", "Settings", "WorkLog"])
      expect(at({ type, title: "CEH" }, "CEH"), type).toEqual([]);
  });

  it("flags what a note already says, and what a profile was seen to say, with why", () => {
    const url = "https://acme.example/team";
    const x = "https://x.com/n";
    const flags = detect(
      [
        noteAt("settings/agents.md", { type: "Settings", kind: "agents", never: ["CEH", HACKER] }),
        noteAt("facts/a.md", { type: "Fact", title: "Certified Ethical Hacker" }),
        noteAt("profiles/x.md", {
          type: "Profile",
          site: "x",
          url: x,
          synced: { url: x, owned: true, says: { about: "CEH" } },
        }),
        noteAt("profiles/team.md", {
          type: "Profile",
          site: "page",
          url,
          synced: { url, never: [titleHash('"CEH"'), titleHash("a rule since removed")] },
        }),
      ],
      null,
      Date.UTC(2026, 10, 15),
    )
      .filter(({ detector }) => detector === "rule")
      .map(({ noteId, field, evidence }) => [noteId, field, evidence]);
    expect(flags).toEqual([
      [
        "facts/a.md",
        "title",
        'Says "Certified Ethical Hacker" without "Team Matrix" beside it, which your rules never allow: it is a course',
      ],
      ["profiles/x.md", undefined, 'X says "CEH", which your rules never allow'],
      ["profiles/team.md", undefined, 'The page says "CEH", which your rules never allow'],
    ]);
  });
});
