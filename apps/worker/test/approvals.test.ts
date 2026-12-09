// Approvals through the real Base DO in workerd. The Worker hands the record proof that the person's session
// checked a passkey for one change (auth/approval-passkeys.ts `approvalOf`), with the plan hash that check was for;
// the record refuses any other plan. An approval lets exactly its plan through, once, and a review session opens
// once, for whoever started it.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { planHash } from "@brainiac/base";
import type { MutationResult, NeedsApproval } from "@brainiac/base";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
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

/** What the Worker hands the record once the person's session checked a passkey for one change (`approvalOf`). */
const proof = (session = "session-1") => ({ credentialId: session, counter: 0, assertion: "{}" });
/** The check for the change `hash` names (a plan's hash or a review's nonce), as site.ts passes it to the record. */
const signed = (hash: string, session?: string) => ({ challenge: hash, signature: proof(session) });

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
    const approved = await base.approve(plan.items, signed(plan.planHash));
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
    const first = await base.approve(plan.items, signed(plan.planHash));
    // An answer lost on the way to the site doesn't strand the change, whichever session asks again.
    expect(await base.approve(plan.items, signed(plan.planHash, "session-2"))).toEqual(first);
    if (!("approvalId" in first)) throw new Error(first.error);
    expect(await base.mutate(create, { ...human, approvalId: first.approvalId })).toMatchObject({
      status: "applied",
    });
    expect(await base.approve(plan.items, signed(plan.planHash))).toEqual({
      error: "This plan was already applied.",
    });
  });

  it("a check made for one plan approves no other, and an approval of other items doesn't let the change through", async () => {
    const base = await record("other-items");
    const plan = await held(base);
    // The record hashes the items it is given: these make another plan, whatever change the page meant.
    const other = plan.items.map((item) => ({ ...item, path: "facts/tests/other.md" }));
    // A passkey check for this plan can't approve the other items, nor a check for them this plan.
    expect(await base.approve(other, signed(plan.planHash))).toHaveProperty("error");
    const otherHash = planHash(other);
    expect(await base.approve(plan.items, signed(otherHash))).toHaveProperty("error");
    const approved = await base.approve(other, signed(otherHash));
    if (!("approvalId" in approved)) throw new Error(approved.error);
    expect(await base.mutate(create, { ...human, approvalId: approved.approvalId })).toMatchObject({
      status: "needsApproval",
      planHash: plan.planHash,
    });
  });

  it("never approves a plan whose note moved on while the person was asked", async () => {
    const base = await record("moved-on");
    const [id = ""] = await base.seed([{ path: IELTS, raw, class: "normal" }]);
    const edit = (path: string, value: string | number, baseRev: number) =>
      base.mutate({ op: "patch", noteId: id, baseRev, ops: [{ op: "set", path: [path], value }] }, human);
    const asked = (await edit("overall", 9, 1)) as MutationResult;
    if (asked.status !== "needsApproval") throw new Error(JSON.stringify(asked));
    // While her passkey prompt is open, another tab changes a field she never verified.
    expect(await edit("expires", "2028-12-01", 1)).toMatchObject({ status: "applied", rev: 2 });
    expect(await base.approve(asked.items, signed(asked.planHash))).toEqual({
      error: "Something in this changed since you were asked. Ask for it again.",
    });
  });

  it("opens a review session once, only for whoever started it", async () => {
    const base = await record("review");
    const nonce = await base.startReview(["01M6ADBH80DEGPEVAAVR2625V1"], human);
    // A session the person started is never opened as anyone else's.
    expect(await base.openReview(nonce, signed(nonce), agent)).toHaveProperty("error");
    expect(await base.openReview("not-a-nonce", signed("not-a-nonce"), human)).toHaveProperty("error");
    // A check made for another review, or for a plan, opens nothing.
    const other = await base.startReview(["01M6ADBH80DEGPEVAAVR2625V1"], human);
    expect(await base.openReview(nonce, signed(other), human)).toHaveProperty("error");
    expect(await base.openReview(nonce, signed(nonce), human)).toEqual({ review: nonce });
    expect(await base.openReview(nonce, signed(nonce), human)).toHaveProperty("error");
    // A session over a note doesn't cover creating it: a review covers notes that already exist.
    expect(await base.mutate(create, { ...human, review: nonce })).toMatchObject({ status: "needsApproval" });
  });
});
