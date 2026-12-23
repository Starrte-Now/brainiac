import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import { createCompany } from "../src/companies.ts";
import { routeCompanies } from "../src/company-routes.ts";
import type { TestBase } from "./harness.ts";
import { testPostgres } from "./postgres.ts";

const human = { actor: "human" };
const PROJECT = "01KD5QA1ZK8M3V5X6Y7Z8A9BCD";

const db = testPostgres();
let mf: Miniflare;
let BASE: DurableObjectNamespace<TestBase>;
beforeAll(async () => {
  // No queue consumer: nothing is told of a change but by the request a test makes.
  mf = new Miniflare({
    modules: true,
    script: await bundleWorker(join(import.meta.dirname, "harness.ts")),
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
    queueProducers: { JOBS: { queueName: "jobs" } },
  });
  ({ BASE } = await mf.getBindings<{ BASE: DurableObjectNamespace<TestBase> }>());
});
afterAll(() => mf.dispose());

async function records(name: string) {
  const [own, company] = [BASE.idFromName(`${name}-own`), BASE.idFromName(`${name}-company`)];
  await BASE.get(company).startCompany("Acme Robotics");
  return {
    ownId: own.toString(),
    companyId: company.toString(),
    own: BASE.get(own),
    company: BASE.get(company),
  };
}

describe("a company's project in a person's own record", () => {
  it("is kept for the person alone, and never in a company's record", async () => {
    const { own, company } = await records("callers");
    const line = { title: "Gripper v2" };
    const kept = { company: { id: "acme", name: "Acme Robotics" }, project: PROJECT, rev: 1, line };
    const { id: connectionId } = await own.addConnection({ kind: "cli" });
    const owner = { actor: "member", member: { userId: "priya", role: "owner", rev: 1 } } as const;
    const refused = [
      [own, { ...human, connectionId }],
      [company, human],
      [company, owner],
    ] as const;
    for (const [base, caller] of refused) {
      expect(await base.keeping("acme", PROJECT, caller)).toMatchObject({ status: "forbidden" });
      expect(await base.keepProject(kept, {}, caller)).toMatchObject({ status: "forbidden" });
      expect(await base.proposals()).toEqual([]);
    }
    expect(await own.keepProject(kept, {}, human)).toEqual({ state: "waiting" });
    expect(await own.keeping("acme", PROJECT, human)).toEqual({ state: "waiting" });
  });

  it.each([
    ["it turns owners-only", "hide"],
    ["they are removed", "unseat"],
  ] as const)("is taken back when %s while a member adds it", async (_, then) => {
    const { ownId, companyId, own, company } = await records(then);
    const made = await company.addNote("Project", "Gripper v2", { status: "active" }, human);
    if (made.status !== "applied") throw new Error(JSON.stringify(made));
    await createCompany(db, { id: then, baseId: companyId, name: "Acme Robotics", userId: "nadia" });
    await db.query(`update "company_members" set "role" = 'viewer'`);
    await company.onceRead(then);
    const url = `https://kipi.test/api/companies/${then}/projects/${made.noteId}`;
    const answer = await routeCompanies(
      new Request(url, { method: "POST", headers: { origin: "https://kipi.test" }, body: "{}" }),
      { BASE },
      {
        db,
        person: {
          userId: "nadia",
          baseId: ownId,
          checked: async () => ({ passkey: false }),
          approval: async () => undefined,
          usage: { add: async () => {}, set: async () => {}, state: async () => ({ on: false, events: 0 }) },
        },
        emailsOf: async () => new Map(),
        mail: undefined,
        now: Date.UTC(2026, 11, 23),
      },
    );
    expect(await answer.json()).toEqual({ state: "no" });
    expect(await own.proposals()).toEqual([]);
  });
});
