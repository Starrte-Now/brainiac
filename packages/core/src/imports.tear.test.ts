/* oxlint-disable vitest/no-standalone-expect -- propTest is the test block, which the rule does not know. */
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vite-plus/test";

import { fromVault } from "./imports.ts";
import { parseNote } from "./note.ts";

const NAMES = ["org", "company", "employer", "organization", "organisation"] as const;
const ENDS = ["present", "Current", "2025", "2025-09", "soon"] as const;
const read = (raw: string) => fromVault(new Map([["facts/roles/a.md", raw]])).notes[0]?.raw ?? "";

propTest(
  "a job keeps its employer under any name, and importing it again changes nothing",
  property(
    gen.int({ min: 0, max: 4 }),
    gen.int({ min: 0, max: 4 }),
    gen.int({ min: 1, max: 9999 }),
    (n, e, org) => {
      const end = ENDS[e] ?? "";
      const once = read(
        `---\ntype: Role\n${NAMES[n]}: "Org ${org}"\nstart: 2024\nend: "${end}"\n---\nText.\n`,
      );
      const data = parseNote(once).data;
      expect(data["org"]).toBe(`Org ${org}`);
      expect(data["current"] === true).toBe(data["end"] === undefined);
      expect(read(once)).toBe(once);
    },
  ),
);
