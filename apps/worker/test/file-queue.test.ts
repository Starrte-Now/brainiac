import { join } from "node:path";

import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import { recordStub } from "./record.ts";

let mf: Miniflare;
beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: await bundleWorker(join(import.meta.dirname, "harness.ts")),
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
    r2Buckets: ["BLOBS"],
    secretsStoreSecrets: { VAULT_KEY: { store_id: "test", secret_name: "vault_key" } },
    queueProducers: { JOBS: { queueName: "jobs" }, FILE_JOBS: { queueName: "file-jobs" } },
    // Nothing reads the files' line: the longest a scan could ever take.
    queueConsumers: { jobs: { maxBatchTimeout: 0 } },
  });
  await (await mf.getSecretsStoreSecretAPI("VAULT_KEY"))().create("the stage's vault key");
});
afterAll(() => mf.dispose());

it("makes a new note searchable while files are still waiting to be read", async () => {
  const base = (await recordStub(mf))("piles");
  const human = { actor: "human" };
  for (let i = 0; i < 3; i++) {
    const saved = await base.upload(
      new TextEncoder().encode(`%PDF-1.7\nscan ${i}`),
      { mime: "application/pdf" },
      human,
    );
    expect(saved).toHaveProperty("file");
  }
  const id = "01M7F11EQ0EVE0000000000001";
  const raw = `---\nid: ${id}\ntype: Fact\ntitle: Grade 8 piano\n---\nWith distinction.\n`;
  const made = await base.mutate({ op: "create", path: "facts/piano.md", raw, class: "normal" }, human);
  expect(made.status).toBe("applied");
  await base.dispatch();
  expect(await base.waitForIndex(id, 1)).toBe("indexed");
  const waiting = (await base.jobs()).filter((job) => job.kind === "file");
  expect(waiting.map((job) => job.status)).toEqual(["dispatched", "dispatched", "dispatched"]);
});

it("indexes a note saved while the files' line is down, and then leaves that line alone for a while", async () => {
  const base = (await recordStub(mf))("down");
  const human = { actor: "human" };
  await base.upload(new TextEncoder().encode("%PDF-1.7\nscan"), { mime: "application/pdf" }, human);
  await base.holdSlowSend();
  const sending = base.dispatch();
  await base.slowSendHeld();

  const saved = base.nextAlarm();
  const made = await base.addNote("Fact", "Robotics internship", {}, human);
  if (made.status !== "applied") throw new Error(JSON.stringify(made));
  await saved;
  const again = base.nextAlarm();
  await base.failSlowSend();
  await sending;
  await again;

  await base.dispatch();
  expect(await base.waitForIndex(made.noteId, made.rev)).toBe("indexed");
  expect((await base.jobs()).map((job) => [job.kind, job.status])).toEqual([["file", "pending"]]);
  // Nothing new came, so this time it waits.
  await base.dispatch();
  expect(await base.alarmAt()).toBeGreaterThan(Date.now() + 30_000);
});
