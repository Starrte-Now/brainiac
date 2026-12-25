import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ulid } from "@kipi/core";
import { type } from "arktype";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import { recordStub } from "./record.ts";

const ORIGIN = "https://kipi.test";
const Challenge = type({ needsApproval: "true", challenge: "string" });
const Index = type({
  notes: type({ path: "string", raw: "string" }).array(),
  files: type({ id: "string", digest: "string", in: "string" }).array(),
  left: { secrets: "string[]" },
});

let mf: Miniflare;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "kipi-backup-"));
  mf = new Miniflare({
    modules: true,
    script: await bundleWorker(join(import.meta.dirname, "harness.ts")),
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
    queueProducers: { JOBS: { queueName: "jobs" } },
    r2Buckets: ["BLOBS"],
    secretsStoreSecrets: { VAULT_KEY: { store_id: "test", secret_name: "vault_key" } },
    bindings: { SIGNING_SECRET: "a-test-secret-that-is-long-enough-to-pass" },
  });
  await (await mf.getSecretsStoreSecretAPI("VAULT_KEY"))().create("x".repeat(43));
});
afterAll(async () => {
  await mf.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const send = (
  user: string,
  path: string,
  init: { method?: string; body?: string | Uint8Array; passkey?: string } = {},
) =>
  mf.dispatchFetch(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers: { cookie: `user=${user}${init.passkey ? `; proof=${init.passkey}` : ""}`, origin: ORIGIN },
    ...(init.body !== undefined && { body: init.body }),
  });
const post = (user: string, path: string, body: object = {}) =>
  send(user, path, { method: "POST", body: JSON.stringify(body) });

/** Asks, signs what comes back as the site does, and asks again. */
async function signed(user: string, path: string, body: object = {}) {
  const asked = await post(user, path, body);
  expect(asked.status, await asked.clone().text()).toBe(409);
  const { challenge } = Challenge.assert(await asked.json());
  return send(user, path, {
    method: "POST",
    body: JSON.stringify({ ...body, challenge }),
    passkey: challenge,
  });
}

const UNZIP = `import json, sys, zipfile
z = zipfile.ZipFile(sys.argv[1])
assert z.testzip() is None
z.extractall(sys.argv[2])
print(json.dumps(z.namelist()))`;

async function download(user: string) {
  const { token } = type({ token: "string" }).assert(await (await signed(user, "/api/backup")).json());
  const zip = await send(user, `/api/backup/${token}`);
  expect(zip.headers.get("content-disposition")).toMatch(/^attachment; filename="kipi-backup-.*\.zip"$/);
  const [file, out] = [join(dir, `${user}.zip`), join(dir, user)];
  writeFileSync(file, new Uint8Array(await zip.arrayBuffer()));
  const names = type("string.json.parse")
    .to("string[]")
    .assert(execFileSync("python3", ["-I", "-c", UNZIP, file, out], { encoding: "utf8" }));
  const read = (name: string) => readFileSync(join(out, name));
  expect((await send(user, `/api/backup/${token}`)).status, "a download works once").toBe(404);
  return { names, read, index: read("kipi-backup.json"), seal: read("kipi-backup.seal").toString() };
}

const PDF = new TextEncoder().encode("Northvale University\nCompilers A\n");
const digestOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function lived(user: string) {
  const base = (await recordStub(mf))(user);
  const id = ulid();
  await base.seed([
    { path: "facts/bus.md", raw: `---\nid: ${id}\ntype: Fact\ntitle: Bus maps\n---\nভালো\n`, class: "normal" },
  ]);
  const up = await base.upload(PDF, { mime: "text/plain", name: "marks.txt" }, { actor: "human" });
  if (!("file" in up)) throw new Error(JSON.stringify(up));
  return base;
}

it("a backup of one account restores into another: notes, versions and files, with nothing seen until the end", async () => {
  await lived("backup-from");
  const zip = await download("backup-from");
  expect(zip.names[0]).toBe("README.txt");
  expect(zip.names).toContain("notes/facts/bus.md");
  expect(zip.names.slice(-2)).toEqual(["kipi-backup.json", "kipi-backup.seal"]);
  expect(zip.read("notes/facts/bus.md").toString()).toContain("ভালো");
  const index = Index.assert(JSON.parse(zip.index.toString()));
  const [file] = index.files;
  if (!file) throw new Error("no file in the backup");
  expect(file.digest).toBe(digestOf(PDF));
  expect(new Uint8Array(zip.read(file.in))).toEqual(PDF);

  const to = "backup-to";
  const about = { digest: digestOf(zip.index), seal: zip.seal };
  expect(await (await signed(to, "/api/restore", about)).json()).toEqual({ sent: [] });
  const early = await send(to, "/api/restore/finish", { method: "POST", body: new Uint8Array(zip.index) });
  expect(await early.text()).toMatch(/didn't arrive/);
  const sent = await send(to, `/api/restore/files/${file.id}`, { method: "POST", body: zip.read(file.in) });
  expect(sent.status, await sent.clone().text()).toBe(200);
  expect(await (await send(to, "/api/files")).json()).toEqual({ files: [] });
  expect(await (await post(to, "/api/restore", about)).json(), "goes on where it stopped").toEqual({
    sent: [file.id],
  });

  const done = await send(to, "/api/restore/finish", { method: "POST", body: new Uint8Array(zip.index) });
  expect(await done.json()).toMatchObject({ notes: index.notes.length, files: 1, unchecked: 0, secrets: [] });
  const again = await download(to);
  const back = Index.assert(JSON.parse(again.index.toString()));
  expect(back.notes.map(({ path }) => path)).toEqual(index.notes.map(({ path }) => path));
  const [moved] = back.files;
  expect(moved?.id, "the new record has its own name for it").not.toBe(file.id);
  expect(new Uint8Array(again.read(moved?.in ?? ""))).toEqual(PDF);

  expect(await (await post(to, "/api/restore", about)).text()).toMatch(/isn't empty/);
});

it("only the index that was signed for is restored, and a cancelled restore leaves nothing behind", async () => {
  await lived("backup-from-2");
  const zip = await download("backup-from-2");
  const index = Index.assert(JSON.parse(zip.index.toString()));
  const [file] = index.files;
  const to = "backup-to-2";
  const base = (await recordStub(mf))(to);
  const about = { digest: digestOf(zip.index), seal: zip.seal };
  const finish = (body: Uint8Array) => send(to, "/api/restore/finish", { method: "POST", body });
  expect(await (await finish(new Uint8Array(zip.index))).text()).toMatch(/isn't the backup you approved/);
  await signed(to, "/api/restore", about);
  const swapped = new TextEncoder().encode(zip.index.toString().replace("Bus maps", "Bus mapz"));
  expect(await (await finish(swapped)).text()).toMatch(/isn't the backup you approved/);
  await send(to, `/api/restore/files/${file?.id}`, { method: "POST", body: zip.read(file?.in ?? "") });
  const bucket = await mf.getR2Bucket("BLOBS");
  const stored = async () => (await bucket.list()).objects.length;
  const before = await stored();
  expect((await post(to, "/api/restore/cancel")).status).toBe(200);
  await base.dispatch();
  expect(await stored()).toBe(before - 1);
  expect(await (await send(to, "/api/backup")).json()).toMatchObject({ empty: true, files: 0 });
});

it("no agent takes or restores a backup, and neither happens without the passkey", async () => {
  const base = await lived("backup-guarded");
  const { id } = await base.addConnection({ kind: "cli" });
  const authorization = `Bearer ${await base.mintToken(id)}`;
  for (const path of ["/api/backup", "/api/restore"]) {
    const asked = await mf.dispatchFetch(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { authorization },
      body: "{}",
    });
    expect([401, 403]).toContain(asked.status);
  }
  const forged = await post("backup-guarded", "/api/backup", { challenge: "backup-made-up" });
  expect(forged.status).not.toBe(200);
  expect((await send("backup-guarded", `/api/backup/${"a".repeat(43)}`)).status).toBe(404);
});
