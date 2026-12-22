import { expect, it } from "vite-plus/test";

import { callTool } from "../../packages/base/src/index.ts";
import { connection, fixtureRecord, PERSON } from "./world.ts";

it("gives agents a record whose search holds every note, as a real one does", () => {
  const { sql } = fixtureRecord();
  const { connection: reader } = connection(sql, "read", true);
  const ctx = { actor: `connection:${reader.id}`, connection: reader, now: PERSON.now };
  const answer = callTool(sql, "search", { text: "Acme Robotics" }, ctx);
  expect(answer).toMatchObject({ ok: true });
  expect(JSON.stringify(answer)).not.toMatch(/unindexed|being indexed/);
});
