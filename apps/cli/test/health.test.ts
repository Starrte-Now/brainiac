import { expect, it } from "vite-plus/test";

import { isDue, labelOf } from "../src/health.ts";
import type { Health } from "../src/health.ts";

const health = (over: Partial<Health> = {}): Health => ({
  platform: "linux",
  keepsSensitive: false,
  filesOn: true,
  paused: "no",
  notes: 40,
  copies: 0,
  pending: 0,
  late: 0,
  held: {},
  ...over,
});

it("sends a label for a reason, never the note or file it names", () => {
  expect(
    [
      "Another note has this file here, so the record's note 01M6A is not written to it.",
      "Symlinks and folders named like notes aren't synced.",
      "it's larger than the 25 MB a file can be",
      "passport scan.pdf couldn't be uploaded: Kipi answered 500. Kipi tries again.",
      "gpa must be a finite number.",
      "Nadia's own words, in a reason nobody has listed yet",
    ].map(labelOf),
  ).toEqual(["name-taken", "symlink", "too-large", "upload-failed", "broken-yaml", "other"]);
});

it("reports once a day while nothing is wrong or nothing changed, and within minutes when something is", () => {
  const minute = 60_000;
  const last = { at: 0, trouble: JSON.stringify(["no", []]) };
  expect(isDue(undefined, health(), 0)).toBe(true);
  expect(isDue(last, health({ notes: 90, pending: 3 }), 60 * minute)).toBe(false);
  expect(isDue(last, health(), 24 * 60 * minute)).toBe(true);
  const stuck = health({ held: { "broken-yaml": 1 } });
  expect(isDue(last, stuck, 5 * minute)).toBe(false);
  expect(isDue(last, stuck, 15 * minute)).toBe(true);
});
