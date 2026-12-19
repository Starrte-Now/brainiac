import { describe } from "vite-plus/test";

import { ruleHarness } from "../test/harness.ts";

const rule = ruleHarness("sync-transaction");
const file = "packages/base/src/x.ts";

describe("brainiac/sync-transaction", () => {
  rule.valid("a synchronous callback", `sql.transaction(() => sql.all("SELECT 1"));`, file);
  rule.valid(
    "an await before the transaction",
    `export async function f() { const v = await load(); return sql.transaction(() => put(v)); }`,
    file,
  );
  rule.invalid("an async arrow", `sql.transaction(async () => { put(await load()); });`, file);
  rule.invalid("an async function", `sql.transaction(async function () { put(await load()); });`, file);
  rule.invalid("the DO's own transaction", `storage.transactionSync(async () => 1);`, file);
});
