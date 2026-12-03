// Approvals through the real Base DO in workerd. The Worker hands the record proof that the person's session
// checked a passkey just now (auth/identity.ts); the record ties it to one plan or review session. An approval lets
// exactly its plan through, once, and a review session opens once, for whoever started it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { MutationResult, NeedsApproval } from "@brainiac/base";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import type { TestBase } from "./harness.ts";

const IELTS = "facts/tests/ielts-2026-11.md";
const raw = readFileSync(join(import.meta.dirname, "../../../fixtures/nadia", IELTS), "utf8");
const human = { actor: "human" };
const agent = { actor: "connection:agent" };

let mf: Miniflare;
beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: await bundleWorker(join(import.meta.dirname, "harness.ts")),
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
    queueProducers: { JOBS: { queueName: "jobs" } },
  });
});
afterAll(() => mf.dispose());

async function record(name: string) {
  const namespace = await mf.getDurableObjectNamespace("BASE");
  // The stub's RPC methods are the DO's own; Miniflare's types describe only fetch.
  return namespace.get(namespace.idFromName(name)) as unknown as DurableObjectStub<TestBase>;
}

/** What the Worker hands the record once the person's session checked a passkey just now (`proofOf`). */
const proof = (session = "session-1") => ({ credentialId: session, counter: 0, assertion: "{}" });

const create = { op: "create", path: IELTS, raw, class: "sensitive" } as const;

/** The verified IELTS note's creation, held for approval. */
async function held(base: DurableObjectStub<TestBase>): Promise<NeedsApproval> {
  // As the DO types it: the stub's RPC types drop a result whose fields hold `unknown` values.
  const result = (await base.mutate(create, human)) as MutationResult;
  if (result.status !== "needsApproval") throw new Error(JSON.stringify(result));
  return result;
}

describe("approvals", () => {
  it("a passkey check for the plan lets exactly that change through, once", async () => {
    const base = await record("good");
    const plan = await held(base);
    const approved = await base.approve(plan.items, proof());
    if (!("approvalId" in approved)) throw new Error(approved.error);

    const created = await base.mutate(create, { ...human, approvalId: approved.approvalId });
    expect(created.status).toBe("applied");
    if (created.status !== "applied") return;
    // Spent: the next change to a verified value needs a new approval.
    const edit = {
      op: "patch",
      noteId: created.noteId,
      baseRev: 1,
      ops: [{ op: "set", path: ["overall"], value: 9 }],
    } as const;
    expect(await base.mutate(edit, { ...agent, approvalId: approved.approvalId })).toMatchObject({
      status: "needsApproval",
    });
    expect(await base.rev(created.noteId)).toBe(1);
  });

  it("approving an unused plan again gives the same approval back, and an applied one is never approved again", async () => {
    const base = await record("again");
    const plan = await held(base);
    const first = await base.approve(plan.items, proof());
    // An answer lost on the way to the site doesn't strand the change, whichever session asks again.
    expect(await base.approve(plan.items, proof("session-2"))).toEqual(first);
    if (!("approvalId" in first)) throw new Error(first.error);
    expect(await base.mutate(create, { ...human, approvalId: first.approvalId })).toMatchObject({
      status: "applied",
    });
    expect(await base.approve(plan.items, proof())).toEqual({ error: "This plan was already applied." });
  });

  it("an approval of other items doesn't let the change through", async () => {
    const base = await record("other-items");
    const plan = await held(base);
    // The record hashes the items it is given: these make another plan, whatever change the page meant.
    const other = plan.items.map((item) => ({ ...item, path: "facts/tests/other.md" }));
    const approved = await base.approve(other, proof());
    if (!("approvalId" in approved)) throw new Error(approved.error);
    expect(await base.mutate(create, { ...human, approvalId: approved.approvalId })).toMatchObject({
      status: "needsApproval",
      planHash: plan.planHash,
    });
  });

  it("opens a review session once, only for whoever started it", async () => {
    const base = await record("review");
    const nonce = await base.startReview(["01M6ADBH80DEGPEVAAVR2625V1"], human);
    // A session the person started is never opened as anyone else's.
    expect(await base.openReview(nonce, proof(), agent)).toHaveProperty("error");
    expect(await base.openReview("not-a-nonce", proof(), human)).toHaveProperty("error");
    expect(await base.openReview(nonce, proof(), human)).toEqual({ review: nonce });
    expect(await base.openReview(nonce, proof(), human)).toHaveProperty("error");
    // A session over a note doesn't cover creating it: a review covers notes that already exist.
    expect(await base.mutate(create, { ...human, review: nonce })).toMatchObject({ status: "needsApproval" });
  });
});
