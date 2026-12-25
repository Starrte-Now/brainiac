import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { MIGRATIONS } from "../src/schema.ts";

// A record migrates on the first request after a deploy, and the previous Worker still runs on a migrated record,
// so a migration that shipped never changes: a change is a new one appended to MIGRATIONS. Each shipped one is
// pinned by the start of its SHA-256 (a backfill function by its source, whitespace aside); a new one adds its line.
const SHIPPED: ReadonlyArray<string> = [
  "ee4fc7d157c10cdb",
  "ad5a400960b6f05b",
  "6e5b2da6be6c31cf",
  "0442bccd078cc595",
  "3a3dc399657b7f30",
  "0a1ffc6808416c9b",
  "7215ecdd9180df4e",
  "b471579cba5ae1ed",
  "3b231a93b0a5149f",
  "4f6dfcd9d8a221d2",
  "e8e7765ecc923dbf",
  "8a3481d9f3ef4f01",
  "506cb42628048dae",
  "7ac7a189e39a23a4",
  "b3c621d4e231169b",
  "0186b60dad78151b",
  "82d47b96d10e0c4d",
  "68c20c8f591bf401",
  "af0e98abf531a5fb",
  "d7e73a541f0d567d",
  "9a4280d2f13f8d14",
  "fca8d9d52013cb56",
  "5fd66557f8c85529",
  "b24e239872d2922e",
  "f5312a9a7af16a30",
  "9d690dc5ece821d2",
  "3936e1a0f8be322a",
  "1f661d913470282a",
  "c1d4c3eee5b9d1f0",
  "07a8dee466f23f02",
  "9cc8f5b8453b7430",
  "fbfe74fdfe6dec64",
  "8ae1a96920cff3f3",
  "5ea545c40416d47e",
  "77931c700bee4a23",
  "d1e9dda5f2d1796d",
  "b5afc5722b705c06",
  "1fcb74cfc6da8ece",
  "ff5914ac614c23e4",
  "75bc026e31efc717",
  "5a37753e438708f0",
  "2a3b830230682971",
  "8bb2cc3f4169ad8d",
  "c745ecd64142ec75",
  "ff57c6fce3adcbb6",
  "0e5062300f58be00",
];

const hash = (steps: ReadonlyArray<unknown>) =>
  createHash("sha256")
    .update(
      JSON.stringify(steps, (_key, value: unknown) =>
        typeof value === "function" ? String(value).replaceAll(/\s+/g, "") : value,
      ),
    )
    .digest("hex")
    .slice(0, 16);

describe("record migrations", () => {
  it("never change once shipped", () => {
    const changed = SHIPPED.flatMap((pinned, index) =>
      MIGRATIONS[index] && hash(MIGRATIONS[index]) === pinned
        ? []
        : [`migration ${index + 1}: shipped migrations never change; append a new one`],
    );
    expect(changed).toEqual([]);
  });

  it("are all pinned", () => {
    const unpinned = MIGRATIONS.slice(SHIPPED.length).map((steps) => `"${hash(steps)}",`);
    expect(unpinned, "add these lines to SHIPPED").toEqual([]);
  });

  // Questions and checks are computed from the notes, and edges read from front-matter, so nothing fills or
  // reads these. A purge still empties them, as it does every table.
  it("leave the tables nothing uses alone", () => {
    const SRC = join(import.meta.dirname, "../src");
    const uses = readdirSync(SRC).filter((name) =>
      /\b(?:INTO|UPDATE|JOIN|SELECT[^`"]*FROM)\s+(?:questions|checks|edges)\b/.test(
        readFileSync(join(SRC, name), "utf8"),
      ),
    );
    expect(uses, "compute it from the notes instead").toEqual([]);
  });
});
