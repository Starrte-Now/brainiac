import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bunSql } from "@kipi/base/bun";

import { sqlStore } from "../src/index.ts";
import { cases, runCase } from "./cases.ts";
import type { CaseResult } from "./cases.ts";

const dir = mkdtempSync(join(tmpdir(), "kipi-sync-"));
const results: Record<string, CaseResult> = {};
for (const [i, name] of Object.keys(cases).entries()) {
  results[name] = await runCase(name, (device) => {
    const db = new Database(join(dir, `${i}-${device}.db`), { strict: true });
    db.run("PRAGMA journal_mode = WAL");
    return sqlStore(bunSql(db));
  });
}
rmSync(dir, { recursive: true, force: true });
console.log(JSON.stringify(results));
