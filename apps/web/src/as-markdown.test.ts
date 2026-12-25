import { expect, it } from "vite-plus/test";

import { asMarkdown } from "./as-markdown.ts";

it("makes a table of lines that stand in the same columns, and leaves the rest as paragraphs", () => {
  const page = [
    "Transcript of Records",
    "",
    "Phonology                 A",
    "Syntax                    A-",
    "Cumulative GPA   3.91 / 4.00",
    "Issued by the registrar",
    "Dean            Dr. Siddiq",
  ].join("\n");
  expect(asMarkdown(page)).toBe(
    [
      "Transcript of Records",
      "|  |  |\n| --- | --- |\n| Phonology | A |\n| Syntax | A- |\n| Cumulative GPA | 3.91 / 4.00 |",
      "Issued by the registrar",
      "Dean  Dr. Siddiq",
    ].join("\n\n"),
  );
});

it("keeps what the page prints from being read as markdown", () => {
  expect(asMarkdown("*** CONFIDENTIAL ***\n# of credits: 5 <b>")).toBe(
    String.raw`\*\*\* CONFIDENTIAL \*\*\*` + "\n\n" + String.raw`\# of credits: 5 \<b\>`,
  );
});
