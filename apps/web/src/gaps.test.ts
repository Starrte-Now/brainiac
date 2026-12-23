import { expect, it } from "vite-plus/test";

import { gapOf } from "./gaps.ts";

const said = (why: string, check: unknown) => gapOf({ why }, { need: "It", check });

it("says what an application still misses in a person's words", () => {
  expect(said("No Document with kind transcript", { type: "Document", kind: "transcript" })).toBe(
    "No transcript in your record yet.",
  );
  expect(
    said("No TestScore with test ielts-academic", {
      type: "TestScore",
      test: "ielts-academic",
      field: "overall",
      gte: 6.5,
    }),
  ).toBe("No IELTS Academic result in your record yet.");
  expect(
    said("No Letter with status received for this application, 2 needed", {
      type: "Letter",
      for: "this",
      status: "received",
      count_gte: 2,
    }),
  ).toBe("No letter received yet. It needs 2.");
});

it("keeps any other reason, with its dates in words", () => {
  const check = { type: "TestScore", field: "overall", gte: 6.5 };
  expect(said("IELTS: expires 2027-03-15, before deadline 2027-05-31", check)).toBe(
    "IELTS: expires 15 March 2027, before deadline 31 May 2027",
  );
});
