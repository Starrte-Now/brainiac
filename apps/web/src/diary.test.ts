import { ulid } from "@kipi/core";
import { describe, expect, it } from "vite-plus/test";

import { tab } from "../test/tab.ts";
import { dayLabel, dayOf, daysOf, marked, promptForDays, workIn } from "./diary.ts";

const GRE = {
  id: "01M7D1ARY000000000000000GR",
  path: "facts/tests/gre.md",
  raw: "---\nid: 01M7D1ARY000000000000000GR\ntype: TestScore\ntitle: GRE General\n---\n",
};
const day = (date: string, body: string, fields = "", made = `${date}T09:00:00Z`) => {
  const id = ulid(Date.parse(made));
  return {
    id,
    path: `diary/${date}-${id.slice(-4).toLowerCase()}.md`,
    raw: `---\nid: ${id}\ntype: Diary\ntitle: A day\ndate: ${date}\n${fields}---\n${body}`,
  };
};

const take = (line: string) => ({ line, said: "", note: undefined });

describe("the diary", () => {
  it("lists the newest day first, each in the order it was written", () => {
    const { client } = tab(
      day("2026-12-21", "One.\n\nTwo.\nStill two.\n"),
      day("2026-12-22", "Later.\n", "", "2026-12-22T20:00:00Z"),
      day("2026-12-22", "Earlier.\n", "took: []\n", "2026-12-22T08:00:00Z"),
    );
    expect(
      daysOf(client).map(({ date, stretches }) => [
        date,
        stretches.map(({ read, entries }) => [read, entries.map(({ text }) => text)]),
      ]),
    ).toEqual([
      [
        "2026-12-22",
        [
          [true, ["Earlier."]],
          [false, ["Later."]],
        ],
      ],
      ["2026-12-21", [[false, ["One.", "Two.\nStill two."]]]],
    ]);
  });

  it("puts what an agent took beside the words it came from, and keeps what names no words", () => {
    const took = `took: [{line: "GRE for 16 January", note: ../facts/tests/gre.md, said: test date}, {line: gone, said: a note}]\n`;
    const { client } = tab(GRE, day("2026-12-21", "Booked the GRE for 16 January.\n\nSlept.\n", took));
    const entries = daysOf(client)[0]?.stretches[0]?.entries ?? [];
    expect(entries.map((entry) => entry.took.map(({ said, note }) => [said, note?.title]))).toEqual([
      [["test date", "GRE General"]],
      [["a note", undefined]],
    ]);
    const [first] = entries;
    expect(first && marked(first).map(({ text, taken }) => [text, taken])).toEqual([
      ["Booked the ", false],
      ["GRE for 16 January", true],
      [".", false],
    ]);
  });

  it("marks words two things were taken from once, and never repeats any", () => {
    const text = "Paid the fee for TUM today.";
    const parts = marked({ text, took: [take("fee for TUM"), take("the fee"), take("TUM today")] });
    expect(parts.map((part) => part.text).join("")).toBe(text);
    expect(parts.filter(({ taken }) => taken).map((part) => part.text)).toEqual(["the fee", "TUM today"]);
  });

  it("shows this month's project work, a few lines each", () => {
    const id = "01M7D1ARY00000000000000W0R";
    const { client } = tab({
      id,
      path: "facts/projects/log/buskoi.md",
      raw: `---\nid: ${id}\ntype: WorkLog\ntitle: BusKoi\n---\nA live bus map.\n\n## 2026-12, told by agents\n\n- Finished the map\n- Tested it\n\n## 2026-11\n\n- Started\n`,
    });
    expect(workIn(client, "2026-12")).toEqual([
      { noteId: id, title: "BusKoi", lines: ["Finished the map", "Tested it"] },
    ]);
    expect(workIn(client, "2026-10")).toEqual([]);
  });

  it("names days as people do, by the clock where they are", () => {
    const now = new Date(2026, 11, 23, 0, 30);
    expect(dayOf(now)).toBe("2026-12-23");
    expect(
      ["2026-12-23", "2026-12-22", "2026-12-21", "2025-12-21"].map((date) => dayLabel(date, now)),
    ).toEqual(["Today", "Yesterday", "Monday 21 December", "21 December 2025"]);
  });

  it("asks for the days that wait, first to last", () => {
    expect(promptForDays(["2026-12-23"])).toContain("for 2026-12-23");
    expect(promptForDays(["2026-12-23", "2026-12-20"])).toContain("from 2026-12-20 to 2026-12-23");
  });
});
