import { expect, it } from "vite-plus/test";

import { printedAs } from "./printed.ts";

it.each([
  ["3.9", ["3.9", "3.90", "3,9"]],
  ["7", ["7", "7.0"]],
  ["12000", ["12000", "12,000"]],
  [
    "2019-06-14",
    ["14 June 2019", "June 14, 2019", "14 Jun 2019", "14th June 2019", "06/14/2019", "14.06.2019"],
  ],
  ["2023-08", ["August 2023", "Aug 2023"]],
  [" BA Linguistics ", ["BA Linguistics"]],
])("looks for %s in the ways a page prints it", (value, forms) => {
  expect(printedAs(value)).toEqual(expect.arrayContaining(forms));
});

it("never takes a day for a month, and looks for nothing where nothing is said", () => {
  expect(printedAs("2024-04-03")).not.toContain("04/03/2024");
  expect(printedAs("2024-04-03")).toContain("03/04/2024");
  expect(printedAs("  ")).toEqual([]);
});
