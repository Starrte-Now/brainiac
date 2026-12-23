import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

// The shared database's history is forward only: every deploy applies new files in order, so an applied file
// never changes and a change goes in a new file that sorts after the others. Each applied file is pinned here
// by the start of its SHA-256; a new migration adds its line.
const APPLIED: Record<string, string> = {
  "0001_auth.sql": "0c101addfea77a4a",
  "0002_oauth.sql": "48a66cf4b4c33d95",
  "0003_bases.sql": "60235f5dd1b9e9fb",
  "0004_github.sql": "fb3932787f38902b",
  "0005_vault_key.sql": "995fc7f092c02a7a",
  "0006_github_organizations.sql": "b8106be7ea05a56f",
  "0007_clerk_owner.sql": "b5590381f5f2c503",
  "0008_passkey_waits.sql": "4b3979c6eb1942a4",
  "0009_approval_passkeys.sql": "25f861ee9e67c2ed",
  "0010_no_passkey_wait.sql": "e75294abdf79e376",
  "0011_passkey_approvals.sql": "4f5a8f16321cc510",
  "0012_passkey_ceremonies.sql": "27cde3e6ff0da32e",
  "0013_search_samples.sql": "9ff013edfa25f296",
  "0014_usage_events.sql": "6cf02104b546673e",
  "0015_drop_better_auth.sql": "2091ea4a032c55f0",
  "0016_companies.sql": "f537f0967cbada2b",
  "0017_company_revs.sql": "eac38eee10a8489a",
};

const FOLDER = join(import.meta.dirname, "..", "infra", "migrations");
const files = readdirSync(FOLDER).filter((name) => name.endsWith(".sql"));
const hash = (name: string) =>
  createHash("sha256")
    .update(readFileSync(join(FOLDER, name)))
    .digest("hex")
    .slice(0, 16);

describe("infra/migrations", () => {
  it("never edits or removes an applied file", () => {
    const changed = Object.entries(APPLIED)
      .filter(([name, pinned]) => !files.includes(name) || hash(name) !== pinned)
      .map(([name]) => `${name}: applied files never change; put the change in a new file`);
    expect(changed).toEqual([]);
  });

  it("numbers the files in the order they apply, one apart", () => {
    const numbers = files.map((name) => Number(/^(\d{4})_[a-z0-9_]+\.sql$/.exec(name)?.[1]));
    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
  });

  it("pins every file once it is merged", () => {
    const unpinned = files.filter((name) => !(name in APPLIED)).map((name) => `"${name}": "${hash(name)}",`);
    expect(unpinned, "add these lines to APPLIED").toEqual([]);
  });
});
