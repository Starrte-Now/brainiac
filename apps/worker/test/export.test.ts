// Exporting the whole record through the real site routes (site.ts), the real Base DO and a real R2 bucket in
// workerd. harness.ts fakes only the session and lets a test run the wake-up timer, which builds the archive. The
// archive is checked here as the person would check it: decrypted with their key and verified against its manifest.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  decryptExport,
  EXPORT_LEASE_MS,
  EXPORT_TTL_MS,
  newExportKey,
  noteEntry,
  verifyExport,
} from "@kipi/base";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import type { TestBase } from "./harness.ts";

const SITE = "https://kipi.test";
const FIXTURES = join(import.meta.dirname, "../../../fixtures/nadia");
const NOTES = [
  "applications/tum-msc-informatics-2027/application.md",
  "facts/papers/swahili-ner-2026.md",
  "profiles/linkedin.md",
];
const TRANSCRIPT = new TextEncoder().encode("Northvale University\nCGPA 3.82 on a scale of 4\n");
const SCAN = new Uint8Array(200_000).map((_, i) => (i * 7) % 256);
const SECRET_VALUE = "fictional-portal-password-7731";

let mf: Miniflare;
beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: await bundleWorker(new URL("harness.ts", import.meta.url).pathname),
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
    r2Buckets: ["BLOBS"],
    secretsStoreSecrets: { VAULT_KEY: { store_id: "test", secret_name: "vault_key" } },
    queueProducers: { JOBS: { queueName: "jobs" } },
    bindings: { USERCONTENT_ORIGIN: "https://usercontent.kipi.test" },
  });
  const vaultKey = await mf.getSecretsStoreSecretAPI("VAULT_KEY");
  await vaultKey().create("a stage's vault key");
});
afterAll(() => mf.dispose());

async function record(name: string) {
  const namespace = await mf.getDurableObjectNamespace("BASE");
  // The stub's RPC methods are the DO's own; Miniflare's types describe only fetch.
  return () => namespace.get(namespace.idFromName(name)) as unknown as DurableObjectStub<TestBase>;
}

/** A request from `user`'s tab; `cookie` adds what their session proved (`passkey=1`, `proof=1`). */
const site = (user: string, path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) =>
  mf.dispatchFetch(`${SITE}${path}`, {
    method: init.method ?? "GET",
    headers: {
      cookie: `user=${user}${init.cookie ? `; ${init.cookie}` : ""}`,
      origin: SITE,
      "content-type": "application/json",
    },
    ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
  });

/** A record with three fixture notes, two uploads (both still protected originals) and a vault secret. */
async function filled(user: string) {
  const base = await record(user);
  const seeded = await base().seedIfEmpty(
    NOTES.map((path) => ({
      op: "create" as const,
      path,
      raw: readFileSync(join(FIXTURES, path), "utf8"),
      class: "normal" as const,
    })),
    { actor: "human" },
  );
  expect(seeded.status).toBe("applied");
  for (const [bytes, mime] of [
    [TRANSCRIPT, "text/plain"],
    [SCAN, "image/jpeg"],
  ] as const) {
    const res = await mf.dispatchFetch(`${SITE}/api/files`, {
      method: "POST",
      headers: { cookie: `user=${user}`, origin: SITE, "content-type": mime },
      body: bytes,
    });
    expect(res.status).toBe(200);
  }
  const saved = await site(user, "/api/secrets", {
    method: "POST",
    body: { name: "portal.fixture", value: SECRET_VALUE, domain: "portal.example.org" },
  });
  expect(saved.status).toBe(200);
  return base;
}

interface State {
  readonly inventory: { readonly seq: number; readonly files: { count: number; protected: number } };
  readonly current: {
    readonly id: string;
    readonly status: string;
    readonly seq: number;
    readonly error: string | null;
    readonly archiveSha256: string | null;
    readonly progress: { filesDone: number; filesTotal: number };
  } | null;
  readonly lastBackup: { readonly at: number; readonly seq: number } | null;
}

const state = async (user: string): Promise<State> =>
  (await (await site(user, "/api/export")).json()) as State;

/** Asks for an export, signs the challenge it answered with the passkey, and starts it. */
async function start(user: string, recipient: string) {
  const asked = await site(user, "/api/export", { method: "POST", body: { recipient } });
  expect(asked.status).toBe(409);
  const { challenge, inventory } = (await asked.json()) as {
    challenge: string;
    inventory: State["inventory"];
  };
  const started = await site(user, "/api/export", {
    method: "POST",
    body: { recipient, challenge },
    cookie: "proof=1",
  });
  expect(started.status).toBe(200);
  return { inventory, challenge };
}

const exportObjects = async () =>
  (await (await mf.getR2Bucket("BLOBS")).list({ prefix: "exports/" })).objects.map((o) => o.key);

/** The download's status and bytes, read whole so no stream is left open. */
async function download(user: string, passkey = true) {
  const res = await site(user, "/api/export/download", passkey ? { cookie: "passkey=1" } : {});
  return { status: res.status, headers: res.headers, bytes: new Uint8Array(await res.arrayBuffer()) };
}

describe("exporting the record", () => {
  it("builds an encrypted archive of the approved snapshot that only the person's key opens, whole", async () => {
    const base = await filled("whole");
    const key = await newExportKey();
    // Nothing starts without the passkey check for that challenge.
    const asked = await site("whole", "/api/export", { method: "POST", body: { recipient: key.recipient } });
    const { challenge } = (await asked.json()) as { challenge: string };
    const unproved = await site("whole", "/api/export", {
      method: "POST",
      body: { recipient: key.recipient, challenge },
    });
    expect(unproved.status).toBe(403);
    expect(await unproved.json()).toMatchObject({ needsPasskey: true });
    const { inventory } = await start("whole", key.recipient);
    expect(inventory.files).toMatchObject({ count: 2, protected: 2 });

    // An edit after the approval: the archive holds the note as approved.
    const notes = await base().notes({ actor: "human" });
    const target = Array.isArray(notes) ? notes.find((n) => n.path === NOTES[0]) : undefined;
    if (!target) throw new Error("no application");
    expect(
      (
        await base().mutate(
          {
            op: "patch",
            noteId: target.id,
            baseRev: target.rev,
            ops: [{ op: "set", path: ["status"], value: "submitted" }],
          },
          { actor: "human" },
        )
      ).status,
    ).toBe("applied");

    expect((await state("whole")).current?.status).toBe("building");
    expect((await download("whole")).status).toBe(404);
    await base().dispatch();
    const ready = await state("whole");
    expect(ready.current).toMatchObject({ status: "ready", progress: { filesDone: 2, filesTotal: 2 } });
    expect(ready.lastBackup?.seq).toBe(inventory.seq);

    // Downloading needs a passkey check in the last 10 minutes, as a protected original does.
    expect((await download("whole", false)).status).toBe(403);
    const res = await download("whole");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="kipi-export-\d{4}-\d{2}-\d{2}\.zip\.age"$/,
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const archive = res.bytes;
    expect(Number(res.headers.get("content-length"))).toBe(archive.length);
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(archive).digest("hex")).toBe(ready.current?.archiveSha256);

    // Opened with the person's key and checked against its manifest.
    const entries = new Map<string, Uint8Array>();
    const verified = await verifyExport(
      await decryptExport(key.identity, new Blob([archive]).stream()),
      (e) => {
        entries.set(e.name, e.bytes);
      },
    );
    expect(verified.problems).toEqual([]);
    expect(verified.manifest?.snapshot.seq).toBe(inventory.seq);
    expect(new TextDecoder().decode(entries.get(noteEntry({ id: target.id, path: target.path })))).toBe(
      target.raw,
    );
    const files = [...entries].filter(([name]) => name.startsWith("files/")).map(([, bytes]) => bytes);
    expect(files.map((b) => b.length).toSorted((a, b) => a - b)).toEqual([TRANSCRIPT.length, SCAN.length]);
    // The secret is listed by name; its value is nowhere in the archive.
    const plain = new TextDecoder("latin1").decode(Buffer.concat([...entries.values()]));
    expect(plain).toContain("portal.fixture");
    expect(plain).not.toContain(SECRET_VALUE);
    // Encrypted at rest too: the stored archive is what was downloaded, and no plaintext was left behind.
    await base().dispatch();
    expect(await exportObjects()).toEqual([expect.stringMatching(/\/archive\.age$/)]);
  });

  it("a canceled export never downloads, and leaves nothing in storage", async () => {
    const base = await filled("cancel");
    const key = await newExportKey();
    await start("cancel", key.recipient);
    expect((await site("cancel", "/api/export/cancel", { method: "POST" })).status).toBe(200);
    await base().dispatch();
    expect((await state("cancel")).current?.status).toBe("canceled");
    expect((await download("cancel")).status).toBe(404);
    expect(await exportObjects()).not.toContainEqual(
      expect.stringContaining((await state("cancel")).current?.id ?? "-"),
    );
    // A finished one canceled can't be downloaded either.
    await start("cancel", key.recipient);
    await base().dispatch();
    expect((await download("cancel")).status).toBe(200);
    await site("cancel", "/api/export/cancel", { method: "POST" });
    expect((await download("cancel")).status).toBe(404);
    await base().dispatch();
    const id = (await state("cancel")).current?.id ?? "-";
    expect((await exportObjects()).filter((k) => k.includes(id))).toEqual([]);
    // Canceled while the build reads its first file: it stops at the next, its upload is aborted, and nothing stays.
    await start("cancel", key.recipient);
    await base().cancelOnExportRead(1);
    await base().dispatch();
    const midway = await state("cancel");
    expect(midway.current).toMatchObject({ status: "canceled", error: null });
    expect((await download("cancel")).status).toBe(404);
    expect((await base().exportRows()).at(-1)).toMatchObject({ uploadId: null });
    await base().dispatch();
    expect((await exportObjects()).filter((k) => k.includes(midway.current?.id ?? "-"))).toEqual([]);
  });

  it("an expired export never downloads, its archive goes, and the last backup's date stays", async () => {
    const base = await filled("expire");
    const key = await newExportKey();
    const { inventory } = await start("expire", key.recipient);
    await base().dispatch();
    expect((await download("expire")).status).toBe(200);
    await base().ageExports(EXPORT_TTL_MS);
    expect((await download("expire")).status).toBe(404);
    expect((await state("expire")).current?.status).toBe("expired");
    await base().dispatch();
    const id = (await state("expire")).current?.id ?? "-";
    expect((await exportObjects()).filter((k) => k.includes(id))).toEqual([]);
    expect((await state("expire")).lastBackup?.seq).toBe(inventory.seq);
  });

  it("a file missing from storage fails the export with a reason, never a whole-looking archive", async () => {
    const base = await filled("missing");
    const key = await newExportKey();
    await start("missing", key.recipient);
    const bucket = await mf.getR2Bucket("BLOBS");
    const id = await mf.getDurableObjectNamespace("BASE").then((ns) => ns.idFromName("missing").toString());
    const [blob] = (await bucket.list({ prefix: `blobs/${id}/` })).objects;
    if (!blob) throw new Error("no blob");
    await bucket.delete(blob.key);
    await base().dispatch();
    const failed = await state("missing");
    expect(failed.current?.status).toBe("failed");
    expect(failed.current?.error).toMatch(/missing from storage/);
    expect(failed.lastBackup).toBeNull();
    expect((await download("missing")).status).toBe(404);
    await base().dispatch();
    expect((await exportObjects()).filter((k) => k.includes(failed.current?.id ?? "-"))).toEqual([]);
  });

  it("an attempt cut off mid-build is taken over after its lease and still yields the approved snapshot", async () => {
    const base = await filled("interrupted");
    const key = await newExportKey();
    const { inventory } = await start("interrupted", key.recipient);
    await base().dieOnExportRead(2);
    // oxlint-disable-next-line vitest/require-to-throw-message -- the abort's message is the runtime's, not ours.
    await expect(base().dispatch()).rejects.toThrow();
    expect((await state("interrupted")).current?.status).toBe("building");
    // Within its lease nothing takes it over; after, the next wake-up builds it from the same copy of the record.
    await base().dispatch();
    expect((await state("interrupted")).current?.status).toBe("building");
    await base().ageExports(EXPORT_LEASE_MS);
    await base().dispatch();
    const done = await state("interrupted");
    expect(done.current?.status).toBe("ready");
    const rows = await base().exportRows();
    expect(rows.at(-1)).toMatchObject({ attempts: 2, uploadId: null });
    const res = await download("interrupted");
    const verified = await verifyExport(await decryptExport(key.identity, new Blob([res.bytes]).stream()));
    expect(verified.problems).toEqual([]);
    expect(verified.manifest?.snapshot.seq).toBe(inventory.seq);
  });

  it("is the person's alone: another record's session, another origin and a non-key get nothing", async () => {
    const base = await filled("owner");
    const key = await newExportKey();
    await start("owner", key.recipient);
    await base().dispatch();
    // Someone else's session reaches only their own record, which has no export.
    expect((await download("stranger")).status).toBe(404);
    expect((await state("stranger")).current).toBeNull();
    // A page on another origin can't start or cancel one.
    const foreign = await mf.dispatchFetch(`${SITE}/api/export/cancel`, {
      method: "POST",
      headers: { cookie: "user=owner", origin: "https://usercontent.kipi.test" },
    });
    expect(foreign.status).toBe(403);
    expect((await download("owner")).status).toBe(200);
    // Only an age public key is accepted.
    const bad = await site("owner", "/api/export", {
      method: "POST",
      body: { recipient: "ssh-ed25519 AAAA" },
    });
    expect(bad.status).toBe(400);
    // Signed out, nothing.
    expect((await mf.dispatchFetch(`${SITE}/api/export`, { headers: { origin: SITE } })).status).toBe(401);
  });
});
