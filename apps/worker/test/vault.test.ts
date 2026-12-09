// The vault through the real Base DO in workerd, with a real R2 bucket and Secrets Store: what lands in R2 is
// sealed, agents get summaries, and loosening a confirmed kind takes the person's passkey check for that change.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  EMBED_MODEL,
  grantHash,
  TOMBSTONE_MS,
  unseal,
  type Classified,
  type Forbidden,
  type GrantPlan,
  type Results,
  type Uploaded,
} from "@brainiac/base";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import type { TestBase } from "./harness.ts";

const FIXTURES = join(import.meta.dirname, "../../../fixtures/nadia");
const human = { actor: "human" };

/** What a search found: note ids, and `<sha256>#p<page>` for a file's page. */
const found = (results: Results | Forbidden) =>
  "hits" in results
    ? results.hits.map((hit) => ("noteId" in hit ? hit.noteId : `${hit.fileSha}#p${hit.page}`))
    : results;
/** The file pages among the hits: with the stand-in's embeddings every note comes up by meaning, sidecars too. */
const pages = (results: Results | Forbidden) => {
  const hits = found(results);
  return Array.isArray(hits) ? hits.filter((hit) => hit.includes("#p")) : hits;
};
// The fixture student's passport, issued by ICAO's specimen state Utopia (UTO): nobody real.
const PASSPORT = new TextEncoder().encode(
  "P<UTOKARIM<<NADIA<<<<<<<<<<<<<<<<<<<<<<<<<<<\nXK12345679UTO0103141F3105043<<<<<<<<<<<<<<04\n",
);
const TRANSCRIPT = new TextEncoder().encode("Northvale University\nCGPA 3.82 on a scale of 4\n");
/**
 * A page with a font, a picture beside it, and its words drawn in text render `mode`: 0 painted, 3 invisible, as
 * scanning software sets its OCR under a scan's picture. The harness's toMarkdown reads either as "Northvale
 * University transcript".
 */
const CONTENT = (mode: number) =>
  `q /Im1 Do Q BT ${mode} Tr /F1 12 Tf (Northvale University transcript) Tj ET`;
const pdfDrawing = (mode: number) =>
  new TextEncoder().encode(
    [
      "%PDF-1.7",
      "1 0 obj\n<< /Type /Page /Contents 2 0 R /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 4 0 R >> >> >>\nendobj",
      `2 0 obj\n<< /Length ${CONTENT(mode).length} >>\nstream\n${CONTENT(mode)}\nendstream\nendobj`,
      "3 0 obj\n<< /Type /Font /Subtype /Type1 >>\nendobj",
      "4 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /Length 2 >>\nstream\nAB\nendstream\nendobj",
      "%%EOF\n",
    ].join("\n"),
  );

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
    queueProducers: { JOBS: { queueName: "jobs" } },
    queueConsumers: { jobs: { maxBatchTimeout: 0 } },
  });
  const vaultKey = await mf.getSecretsStoreSecretAPI("VAULT_KEY");
  await vaultKey().create("a stage's vault key");
});
afterAll(() => mf.dispose());

async function record(name: string) {
  const namespace = await mf.getDurableObjectNamespace("BASE");
  // The stub's RPC methods are the DO's own; Miniflare's types describe only fetch.
  const base = namespace.get(namespace.idFromName(name)) as unknown as DurableObjectStub<TestBase>;
  await base.setManifest(readFileSync(join(FIXTURES, "okf-base.yaml"), "utf8"));
  return base;
}

/** What the Worker hands the record once the person checked a passkey for one change (`approvalOf`). */
const proof = { credentialId: "session-1", counter: 0, assertion: "{}" };

const fileOf = (result: Uploaded | Classified) => {
  if (!("file" in result) || !result.file) throw new Error(JSON.stringify(result));
  return result.file;
};

describe("vault", () => {
  it("seals what it puts in R2, and only the record's data key opens it", async () => {
    const base = await record("sealed");
    const { sha256 } = fileOf(await base.upload(PASSPORT, { mime: "text/plain" }, human));
    const bucket = await mf.getR2Bucket("BLOBS");
    const listed = await bucket.list();
    expect(listed.objects.map((object) => object.key)).toEqual([
      `blobs/${(await mf.getDurableObjectNamespace("BASE")).idFromName("sealed").toString()}/${sha256}`,
    ]);
    const stored = new Uint8Array(await (await bucket.get(listed.objects[0]?.key ?? ""))!.arrayBuffer());
    expect(Buffer.from(stored).toString("latin1")).not.toContain("KARIM");
    expect(Buffer.from(unseal(await base.key(), stored, `file:${sha256}`))).toEqual(Buffer.from(PASSPORT));
    // The number sits sealed in the vault, and the record's notes name it only by reference.
    expect(await base.secretValue(`passport.uto.${sha256.slice(0, 12)}`)).toBe("XK1234567");
    expect(JSON.stringify(await base.notes(human))).not.toContain("XK1234567");
  });

  it("gives an agent a summary of a vault document, never more, even with every scope", async () => {
    const base = await record("summary");
    const agent = await base.addConnection({ kind: "cli" });
    const plan: GrantPlan = { ...agent, connectionId: agent.id, level: "write", sensitive: true };
    await base.grant(plan, { challenge: grantHash(plan), signature: proof });
    const caller = { actor: "agent", connectionId: agent.id };
    const uploaded = await base.upload(PASSPORT, { mime: "text/plain", kind: "certificate" }, caller);
    const file = fileOf(uploaded);
    expect(file).toEqual({
      sha256: file.sha256,
      class: "vault",
      summary: "Vault document: only you can open it.",
      kind: "certificate",
      noteId: expect.any(String),
    });
    expect(await base.file(file.sha256, caller)).toEqual(file);
    // The agent's kind didn't confirm anything, and it can't confirm one either.
    expect(await base.classifyFile(file.sha256, "certificate", caller)).toMatchObject({
      status: "forbidden",
    });
  });

  it("reads a PDF through the queue, and once the checks clear it, its pages are searched", async () => {
    const base = await record("ingest");
    // A text-layer PDF as the harness's stand-in for toMarkdown reads it: pages split by form feeds.
    const pdf = new TextEncoder().encode("%PDF-Northvale University transcript\fThesis on transit apps\n");
    const { sha256 } = fileOf(await base.upload(pdf, { mime: "application/pdf", kind: "transcript" }, human));
    expect(await base.file(sha256, human)).toMatchObject({ class: "unclassified", checks: "unreadable" });
    expect(found(await base.search("transit", human))).toEqual([]);

    const installed = base.nextInstall();
    await base.dispatch();
    expect(await installed).toBe("installed");
    expect(await base.file(sha256, human)).toMatchObject({ class: "sensitive", checks: "clean" });
    expect(pages(await base.search("transit", human))).toEqual([`${sha256}#p2`, `${sha256}#p1`]);
    // Its two pages, and its sidecar note.
    expect(await base.vectorModels()).toEqual(Array(3).fill(EMBED_MODEL));
    // A cleared file is sensitive: a connection without the scope finds nothing.
    const agent = await base.addConnection({ kind: "cli" });
    expect(found(await base.search("transit", { actor: "agent", connectionId: agent.id }))).toEqual([]);
  });

  it("searches a PDF's printed text beside its picture, and never text drawn invisibly under one", async () => {
    const base = await record("text-beside-picture");
    const shas: Array<string> = [];
    for (const mode of [0, 3]) {
      const { sha256 } = fileOf(
        await base.upload(pdfDrawing(mode), { mime: "application/pdf", kind: "transcript" }, human),
      );
      const installed = base.nextInstall();
      await base.dispatch();
      expect(await installed).toBe("installed");
      // Neither clears: nothing reads the picture.
      expect(await base.file(sha256, human)).toMatchObject({ class: "unclassified", checks: "unreadable" });
      shas.push(sha256);
    }
    expect(pages(await base.search("Northvale", human))).toEqual([`${shas[0]}#p1`]);
  });

  it("a PDF the person names after it was read is indexed by a job the confirmation dispatches", async () => {
    const base = await record("named-later");
    const pdf = new TextEncoder().encode("%PDF-Northvale University transcript\fThesis on transit apps\n");
    const { sha256 } = fileOf(await base.upload(pdf, { mime: "application/pdf" }, human));
    const read = base.nextInstall();
    await base.dispatch();
    expect(await read).toBe("installed");
    expect(await base.file(sha256, human)).toMatchObject({ class: "unclassified", checks: "clean" });
    // The confirmation arms the alarm for the job it enqueued.
    const armed = base.nextAlarm();
    expect(fileOf(await base.classifyFile(sha256, "transcript", human)).class).toBe("sensitive");
    await armed;
    const indexed = base.nextInstall();
    await base.dispatch();
    expect(await indexed).toBe("installed");
    expect(pages(await base.search("transit", human))).toEqual([`${sha256}#p2`, `${sha256}#p1`]);
  });

  it("stores nothing for an upload it refuses", async () => {
    const base = await record("refused");
    const reader = await base.addConnection({ kind: "cli" });
    await base.restrict(reader.id, { level: "read" });
    const caller = { actor: "agent", connectionId: reader.id };
    expect(await base.upload(PASSPORT, { mime: "text/plain" }, caller)).toMatchObject({
      status: "forbidden",
    });
    expect(await base.upload(PASSPORT, { mime: "text/plain", kind: "Not A Kind" }, human)).toHaveProperty(
      "error",
    );
    const id = (await mf.getDurableObjectNamespace("BASE")).idFromName("refused").toString();
    const bucket = await mf.getR2Bucket("BLOBS");
    expect((await bucket.list({ prefix: `blobs/${id}/` })).objects).toEqual([]);
  });

  it("deletes a purged file's blob once nothing can restore it, again after R2 fails, and never a re-upload's", async () => {
    const base = await record("purged");
    const id = (await mf.getDurableObjectNamespace("BASE")).idFromName("purged").toString();
    const bucket = await mf.getR2Bucket("BLOBS");
    const keys = async () => (await bucket.list({ prefix: `blobs/${id}/` })).objects.map((o) => o.key);
    const remove = async () => {
      const uploaded = await base.upload(TRANSCRIPT, { mime: "text/plain" }, human);
      const sidecar = "sidecar" in uploaded ? uploaded.sidecar : undefined;
      if (typeof sidecar !== "string") throw new Error(JSON.stringify(uploaded));
      expect(await base.mutate({ op: "delete", noteId: sidecar, baseRev: 1 }, human)).toMatchObject({
        status: "applied",
      });
      return fileOf(uploaded).sha256;
    };
    const sha256 = await remove();
    const blob = `blobs/${id}/${sha256}`;
    // Inside the 30 days the blob stays for a restore.
    await base.dispatch();
    expect(await keys()).toEqual([blob]);

    // R2 fails the first delete: the row is gone, the blob waits, and the alarm is armed for the retry.
    await base.age(TOMBSTONE_MS);
    await base.failBlobDeletes(1);
    await base.dispatch();
    expect(await base.file(sha256, human)).toBeUndefined();
    expect(await keys()).toEqual([blob]);
    expect(await base.alarmAt()).not.toBeNull();
    await base.age(60_000);
    await base.dispatch();
    expect(await keys()).toEqual([]);

    // The same bytes again, deleted and purged, then uploaded once more before the alarm: the new upload keeps
    // the blob it shares with the purged one.
    expect(await remove()).toBe(sha256);
    await base.age(TOMBSTONE_MS);
    await base.failBlobDeletes(1);
    await base.dispatch();
    expect(await keys()).toEqual([blob]);
    expect(fileOf(await base.upload(TRANSCRIPT, { mime: "text/plain" }, human)).sha256).toBe(sha256);
    await base.age(60_000);
    await base.dispatch();
    expect(await keys()).toEqual([blob]);

    // A re-upload that arrives while the delete is on its way to R2 waits for it, then puts its blob back.
    await base.dispatch();
    expect(await remove()).toBe(sha256);
    await base.age(TOMBSTONE_MS);
    await base.holdBlobDeletes();
    const purging = base.dispatch();
    await base.blobDeleteHeld();
    const again = base.upload(TRANSCRIPT, { mime: "text/plain" }, human);
    // Calls on one stub arrive in order: this one runs once the upload awaits R2 (or the delete it waits for).
    await base.alarmAt();
    await base.releaseBlobDelete();
    await purging;
    expect(fileOf(await again).sha256).toBe(sha256);
    expect(await keys()).toEqual([blob]);
  });

  it("loosens a kind the person confirmed only with their passkey check for that change", async () => {
    const base = await record("relabel");
    const { sha256 } = fileOf(await base.upload(TRANSCRIPT, { mime: "text/plain", kind: "passport" }, human));
    const asked = await base.classifyFile(sha256, "transcript", human);
    if (!("challenge" in asked)) throw new Error(JSON.stringify(asked));
    // A check for another change is refused, and the file stays in the vault.
    const wrong = { challenge: "c29tZXRoaW5nIGVsc2U", signature: proof };
    expect(await base.classifyFile(sha256, "transcript", human, wrong)).toEqual({
      error: "This file changed since you signed. Sign again.",
    });
    expect(await base.file(sha256, human)).toMatchObject({ class: "vault" });
    const signed = { challenge: asked.challenge, signature: proof };
    expect(fileOf(await base.classifyFile(sha256, "transcript", human, signed)).class).toBe("sensitive");
  });
});
