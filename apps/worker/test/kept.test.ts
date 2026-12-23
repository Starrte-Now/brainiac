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

/** A viewer at a company with one project, and their press on "keep" for it. */
async function viewer(id: string) {
  const { ownId, companyId, own, company } = await records(id);
  const made = await company.addNote("Project", "Gripper v2", { status: "active" }, human);
  if (made.status !== "applied") throw new Error(JSON.stringify(made));
  await createCompany(db, { id, baseId: companyId, name: "Acme Robotics", userId: "nadia" });
  await db.query(`update "company_members" set "role" = 'viewer' where "companyId" = $1`, [id]);
  const press = async () => {
    const url = `https://kipi.test/api/companies/${id}/projects/${made.noteId}`;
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
          usage: {
            add: async () => {},
            set: async () => {},
            state: async () => ({ on: false, events: 0 }),
          },
        },
        emailsOf: async () => new Map(),
        mail: undefined,
        now: Date.UTC(2026, 11, 23),
      },
    );
    return answer.json();
  };
  const hear = (rev: number, title: string) =>
    own.hearProject({ company: { id, name: "Acme Robotics" }, project: made.noteId, rev, line: { title } });
  return { own, company, press, hear, rev: made.rev };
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
      expect(await base.unkeep("acme", PROJECT, caller)).toMatchObject({ status: "forbidden" });
      expect(await base.proposals()).toEqual([]);
    }
    expect(await own.keepProject(kept, {}, human)).toEqual({ state: "waiting" });
    expect(await own.keeping("acme", PROJECT, human)).toEqual({ state: "waiting" });
  });

  it.each([
    ["it turns owners-only", "hide"],
    ["they are removed", "unseat"],
    ["their role changes", "role"],
  ] as const)("is taken back when %s while a member adds it", async (_, then) => {
    const { own, company, press, hear, rev } = await viewer(then);
    await company.onceRead(then);
    expect(await press()).toEqual({ state: "no" });
    expect(await own.proposals()).toEqual([]);
    // Nothing is left of it to come back with a later change.
    await hear(rev + 2, "Gripper v3");
    expect(await own.proposals()).toEqual([]);
  });

  it("stays, with its waiting change, when their role changes as they press again", async () => {
    const { own, company, press, hear, rev } = await viewer("again");
    expect(await press()).toEqual({ state: "waiting" });
    const accept = async () => {
      const [waiting = "", ...more] = await own.proposals();
      expect(more).toEqual([]);
      const decided = await own.decide(waiting, "accept", human);
      if (!("noteId" in decided)) throw new Error(JSON.stringify(decided));
      return own.noteRaw(decided.noteId);
    };
    expect(await accept()).toContain("Gripper v2");
    await hear(rev + 1, "Gripper v3");
    await company.onceRead("role");
    expect(await press()).toMatchObject({ state: "kept" });
    expect(await own.proposals()).toHaveLength(1);
    await hear(rev + 2, "Gripper v4");
    expect(await accept()).toContain("Gripper v4");
  });
});
