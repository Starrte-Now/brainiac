import { Database } from "bun:sqlite";

import { bunSql } from "../src/bun.ts";
import { cases, runCase } from "./cases.ts";
import { fixtures } from "./fixtures.ts";
import { answers } from "./parity.ts";

for (const name of Object.keys(cases)) {
  const db = new Database(":memory:", { strict: true });
  console.log(JSON.stringify({ name, result: runCase(name, bunSql(db), fixtures) }));
  db.close();
}
const db = new Database(":memory:", { strict: true });
console.log(JSON.stringify({ parity: answers(bunSql(db), fixtures) }));
db.close();
