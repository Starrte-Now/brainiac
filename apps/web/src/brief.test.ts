import { overview } from "@kipi/core";
import type { Fields, QuestionNote } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { aiName, briefOf } from "./brief.ts";
import type { Used } from "./brief.ts";

const NOW = Date.UTC(2026, 11, 26, 9);
let made = 0;
const note = (type: string, data: Fields): QuestionNote => {
  const id = `01M6AF${String(++made).padStart(20, "0")}`;
  return { id, path: `facts/${type}-${made}.md`, rev: 1, class: "normal", data: { id, type, ...data } };
};
const brief = (notes: ReadonlyArray<QuestionNote>, used?: Used) =>
  briefOf(overview(notes, null, NOW).items, notes, used, NOW);
const read = (notes: ReadonlyArray<QuestionNote>, used?: Used) =>
  brief(notes, used).map((parts) =>
    parts.map((part) => (typeof part === "string" ? part : part.text)).join(""),
  );
const project = (title: string) => note("Project", { title });

describe("the brief", () => {
  it("says what someone makes, where they work and what they wrote, with no school in it", () => {
    const notes = [
      ...["Harbour", "Tidepool", "Moss", "Kettle"].map(project),
      note("Role", { title: "Engineer", org: "Brightwork", start: "2025-01", current: true }),
      note("Role", { title: "Engineer", org: "Osprey", start: "2023-01", end: "2024-12" }),
      note("Paper", { title: "Small tools" }),
      note("Paper", { title: "Long horizons" }),
    ];
    expect(read(notes)).toEqual([
      "Your projects include Kettle, Moss and 2\u00a0more.",
      "You work at Brightwork.",
      "You've written 2\u00a0papers.",
    ]);
  });

  it("leads with what is due and what runs out", () => {
    const notes = [
      project("BusKoi"),
      note("Application", {
        title: "TUM",
        status: "preparing",
        deadline: "2027-05-31",
        requirements: [{ need: "A letter", check: "manual" }],
      }),
      note("Document", { title: "Passport", kind: "passport", expires: "2027-03-01" }),
      note("Document", { title: "Library card", expires: "2029-03-01" }),
    ];
    expect(read(notes)).toEqual([
      "TUM is due on 31 May 2027, with 1 thing still missing.",
      "Passport runs out on 1 March 2027.",
      "You have a project, BusKoi.",
    ]);
  });

  it("puts the project an AI keeps using first, and names what else it used", () => {
    const [harbour, moss] = [project("Harbour"), project("Moss")];
    const replies = note("Fact", { title: "Prefers short replies" });
    const used = {
      by: ["claude.ai"],
      notes: [
        { id: harbour.id, times: 9 },
        { id: replies.id, times: 14 },
        { id: "01M6AFG0NE", times: 3 },
      ],
    };
    expect(read([harbour, moss, replies], used)).toEqual([
      "Your projects include Harbour and Moss.",
      "Claude also used Prefers short replies this week.",
    ]);
  });

  it("says the newest decision, and still says something of a kind it has no words for", () => {
    const decisions = [
      note("Decision", { title: "SQLite over Postgres", decided: "2026-12-25" }),
      note("Decision", { title: "Rust", decided: "2024-01-01" }),
    ];
    expect(read(decisions)).toEqual(["You decided: SQLite over Postgres."]);
    expect(read([note("Fact", { title: "Uses Fish" }), note("Plant", { title: "Fern" })])).toEqual([
      "The last thing you kept is Fern.",
    ]);
    expect(read([])).toEqual([]);
  });

  it("stays short: five sentences, and a long title cut between words", () => {
    const long = "A lightweight attention-guided network for early detection of leaf disease";
    const [sentence] = read([note("Paper", { title: long })]);
    expect(sentence).toBe("You wrote A lightweight attention-guided network for…");
    const everything = [
      note("Application", { title: "TUM", status: "preparing", deadline: "2027-05-31" }),
      note("Document", { title: "Passport", expires: "2027-03-01" }),
      note("Decision", { title: "Germany" }),
      project("BusKoi"),
      note("Role", { title: "Tutor", org: "Library", current: true }),
      note("Education", { title: "BSc", degree: "BSc", institution: "Northvale" }),
      note("Paper", { title: "Buses" }),
    ];
    const tutor = everything[4]?.id ?? "";
    const said = read(everything, { by: ["claude.ai"], notes: [{ id: tutor, times: 1 }] });
    expect(said).toHaveLength(5);
    // The job's own sentence had no room, so the last one names it.
    expect(said.at(-1)).toBe("Claude also used Tutor this week.");
  });

  it("points a kind's words at every one of it", () => {
    const notes = ["A", "B", "C", "D"].map(project);
    const all = brief(notes)
      .flat()
      .find((part) => typeof part !== "string" && part.all !== undefined);
    expect(all).toMatchObject({ text: "2\u00a0more", all: "Project" });
    expect(typeof all === "object" && all.ids).toHaveLength(4);
  });
});

it("names one AI it knows, and no app by the name it gave itself", () => {
  expect(aiName(["claude.ai"])).toBe("Claude");
  expect(aiName(["evil.example"])).toBe("Your AI");
  expect(aiName(["claude.ai", "chatgpt.com"])).toBe("Your AI");
});
