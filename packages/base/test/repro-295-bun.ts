// Runs the #295 repro on bun:sqlite and prints one JSON line (repro-295.test.ts runs it with the pinned Bun).
import { Database } from "bun:sqlite";

import { bunSql } from "../src/bun.ts";
import { runRepro295 } from "./repro-295-cases.ts";

const db = new Database(":memory:", { strict: true });
// oxlint-disable-next-line no-console -- the one JSON line the test reads
console.log(JSON.stringify(runRepro295(bunSql(db))));
db.close();
