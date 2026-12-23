import { expect, it } from "vite-plus/test";

import { namedPaths } from "./tree.ts";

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
