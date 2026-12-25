import { expect, it } from "vite-plus/test";

import { foldersOf, inOrder, matching, namedPaths, openFolders } from "./tree.ts";

it("lays notes out by folder under their own names, and never loses one to another", () => {
  const paths = namedPaths([
    { id: "a", path: "facts/education/bsc.md", name: "BSc Physics / Maths" },
    { id: "b", path: "facts/education/bsc-2.md", name: "BSc Physics / Maths" },
    { id: "c", path: "applications/tum-msc-2027/application.md", name: "TUM MSc" },
    { id: "d", path: "facts/education.md", name: "Education" },
    { id: "e", path: "applications/eth/application.md", name: "ETH MSc" },
    { id: "f", path: "applications/eth/letter.md", name: "Letter" },
    { id: "g", path: "loose.md", name: "" },
  ]);
  expect(Object.fromEntries(paths)).toEqual({
    "Facts/Education/BSc Physics ∕ Maths": "a",
    "Facts/Education/BSc Physics ∕ Maths (2)": "b",
    "Applications/TUM MSc": "c",
    "Facts/Education (2)": "d",
    "Applications/Eth/ETH MSc": "e",
    "Applications/Eth/Letter": "f",
    "loose.md": "g",
  });
});

const RECORD = ["Decisions/Germany first", "Facts/Education/BSc Physics", "Facts/Tests/IELTS"];

it("opens the top folders and the way to the note being read, unless the person chose otherwise", () => {
  const folders = foldersOf(RECORD);
  expect(folders).toEqual(["Decisions", "Facts", "Facts/Education", "Facts/Tests"]);
  expect(openFolders(folders, 3, new Map(), undefined)).toEqual(folders);
  expect(openFolders(folders, 200, new Map(), undefined)).toEqual(["Decisions", "Facts"]);
  expect(openFolders(folders, 200, new Map(), "Facts/Tests/IELTS")).toEqual([
    "Decisions",
    "Facts",
    "Facts/Tests",
  ]);
  const chosen = new Map([
    ["Decisions", false],
    ["Facts/Education", true],
  ]);
  expect(openFolders(folders, 200, chosen, undefined)).toEqual(["Facts", "Facts/Education"]);
});

it("finds a note by its own name or its folder's, and counts in order", () => {
  expect(matching(RECORD, " ielts ")).toEqual(["Facts/Tests/IELTS"]);
  expect(matching(RECORD, "facts phys")).toEqual(["Facts/Education/BSc Physics"]);
  expect(matching(RECORD, "")).toEqual(RECORD);
  expect(inOrder(["Week 10", "week 9", "Week 1"])).toEqual(["Week 1", "week 9", "Week 10"]);
});
