import { createHash } from "node:crypto";

import { ServerMessage } from "@kipi/core";
import { type } from "arktype";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import type { TestBase } from "./harness.ts";
import { recordStub } from "./record.ts";

const SITE = "https://kipi.test";
const TRANSCRIPT = "Northvale University\nCGPA 3.82 on a scale of 4\n";
const STATEMENT = "Monthly statement\nIBAN: DE89 3704 0044 0532 0130 00\n";
const Listed = type({
  files: type({ id: "string", path: "string", bytes: "number", class: "string", "text?": "object" }).array(),
  "refused?": "string",
});
const Saved = type({ "+": "reject", id: "string", opens: "boolean" });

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
    queueConsumers: { jobs: { maxBatchTimeout: 0 } },
  });
  const vaultKey = await mf.getSecretsStoreSecretAPI("VAULT_KEY");
  await vaultKey().create("a stage's vault key");
});
afterAll(() => mf.dispose());

async function laptop(user: string, sensitive = true) {
  const base: DurableObjectStub<TestBase> = (await recordStub(mf))(user);
  const { id } = await base.addConnection({ kind: "cli" });
  await base.setGrants(id, { level: "propose", sensitive, holdDays: 3 });
  const token = await base.mintToken(id);
  const ask = (path = "", init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    mf.dispatchFetch(`${SITE}/cli/files${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, ...init.headers },
    });
  const list = async (query = "?sensitive=1") => Listed.assert(await (await ask(query)).json());
  const upload = async (text: string, kind?: string) => {
    const uploaded = await base.upload(
      new TextEncoder().encode(text),
      { mime: "text/plain", ...(kind && { kind }) },
      { actor: "human" },
    );
    return type({ file: { sha256: "string" }, sidecar: "string" }).assert(uploaded);
  };
  return { base, id, token, ask, list, upload };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const online = async (bearer: string) => {
  const { webSocket: ws } = await mf.dispatchFetch(`${SITE}/sync`, {
    headers: { upgrade: "websocket", authorization: `Bearer ${bearer}` },
  });
  if (!ws) throw new Error("no socket");
  ws.accept();
  const seen: Array<string> = [];
  const waiting = new Map<string, () => void>();
  ws.addEventListener("message", (event) => {
    if (typeof event.data !== "string") throw new Error("Expected a text sync message");
    const message = ServerMessage.assert(JSON.parse(event.data));
    seen.push(message.type);
    waiting.get(message.type)?.();
  });
  const next = (kind: string) => new Promise<void>((resolve) => void waiting.set(kind, resolve));
  const synced = next("snapshot");
  const hello = {
    type: "hello",
    clientId: bearer.slice(-20),
    cursor: null,
    lastAssigned: 0,
    ackedUpTo: 0,
  };
  ws.send(JSON.stringify({ ...hello, schemaVersion: 3, appVersion: "test", attempt: 1 }));
  await synced;
  return { seen, next };
};

describe("a laptop's files", () => {
  it("lists and serves only what the laptop may keep, with the checksum it checks", async () => {
    const { ask, list, upload } = await laptop("allowed");
    const { file } = await upload(TRANSCRIPT, "transcript");
    const vaulted = await upload(STATEMENT, "transcript");
    const unconfirmed = await upload("Not said what it is yet.\n");
    expect((await list()).files).toEqual([
      {
        id: file.sha256,
        path: expect.stringMatching(/^unorganized\/files\//),
        bytes: TRANSCRIPT.length,
        class: "sensitive",
      },
    ]);
    expect((await list("")).files).toEqual([]);

    const got = await ask(`/${file.sha256}?sensitive=1`);
    expect(await got.text()).toBe(TRANSCRIPT);
    expect(Object.fromEntries(got.headers)).toMatchObject({
      "x-file-sha256": sha256(TRANSCRIPT),
      "content-type": "application/octet-stream",
      "content-disposition": "attachment",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    });

    const refusals = await Promise.all(
      [
        `/${file.sha256}`,
        `/${vaulted.file.sha256}?sensitive=1`,
        `/${unconfirmed.file.sha256}?sensitive=1`,
        `/${"0".repeat(64)}?sensitive=1`,
        "/nope?sensitive=1",
      ].map(async (path) => {
        const res = await ask(path);
        return [res.status, await res.text()];
      }),
    );
    expect(new Set(refusals.map(String))).toEqual(new Set(["404,Not found"]));
  });

  it("gives a read file's text to the laptop that may keep the file, and to no other", async () => {
    const { base, ask, list, upload } = await laptop("text");
    const plain = await laptop("text", false);
    const { file } = await upload(TRANSCRIPT, "transcript");
    const read = base.nextFileInstall();
    await base.dispatch();
    expect(await read).toBe("installed");
    const reading = expect.any(String);
    expect((await list()).files).toMatchObject([
      { id: file.sha256, text: { reading, mime: "text/plain", kind: "transcript" } },
    ]);
    const path = `/${file.sha256}/text`;
    const got = await ask(`${path}?sensitive=1`);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual({ reading, pages: [{ page: 1, text: TRANSCRIPT.trim() }] });
    for (const refusal of [await ask(path), await plain.ask(`${path}?sensitive=1`)])
      expect([refusal.status, await refusal.text()]).toEqual([404, "Not found"]);
    await base.classifyFile(file.sha256, "passport", { actor: "human" });
    expect((await ask(`${path}?sensitive=1`)).status).toBe(404);
  });

  it("gives a connection without the sensitive grant nothing sensitive, whatever its device says", async () => {
    const { ask, list, upload } = await laptop("ungranted", false);
    const { file } = await upload(TRANSCRIPT, "transcript");
    expect(await list()).toEqual({ files: [] });
    expect((await ask(`/${file.sha256}?sensitive=1`)).status).toBe(404);
  });

  it("answers only a live CLI token of that record, never a session", async () => {
    const { base, id, token, ask, upload } = await laptop("mine");
    const { file } = await upload(TRANSCRIPT, "transcript");
    const other = await laptop("theirs");
    expect((await other.ask(`/${file.sha256}?sensitive=1`)).status).toBe(404);
    const headers = { cookie: "user=mine; passkey=1", origin: SITE };
    expect((await mf.dispatchFetch(`${SITE}/cli/files`, { headers })).status).toBe(401);
    expect((await ask("", { headers: { authorization: `Bearer ${token}x` } })).status).toBe(401);
    expect((await ask("", { method: "DELETE" })).status).toBe(405);
    await base.disconnect(id);
    expect((await ask("?sensitive=1")).status).toBe(401);
  });

  it("takes a file saved in the folder as the site's upload does, and tells the laptop its id and what its files do", async () => {
    const { base, ask, upload } = await laptop("saves", false);
    const send = (body: string, headers: Record<string, string> = {}) =>
      ask("", { method: "POST", headers: { "content-type": "text/plain", ...headers }, body });
    const known = await upload(TRANSCRIPT, "transcript");
    const fresh = await send(STATEMENT, { "x-file-name": encodeURIComponent("Übersicht 2026.txt") });
    const { id } = Saved.assert(await fresh.json());
    const again = await send(TRANSCRIPT);
    expect(Saved.assert(await again.json())).toEqual({ id: known.file.sha256, opens: false });

    const files = await base.files({ actor: "human" });
    if ("status" in files) throw new Error(files.reason);
    expect(files).toHaveLength(2);
    expect(files.find((file) => file.sha256 === id)).toMatchObject({
      name: "Übersicht 2026.txt",
      class: "vault",
      confirmed: false,
      path: expect.stringMatching(/^unorganized\/files\/upload-/),
    });
    expect(await base.proposals()).toEqual([]);

    const empty = await send("");
    expect([empty.status, await empty.json()]).toEqual([400, { error: "That file is empty." }]);
    const large = await send("x".repeat(25 * 1024 * 1024 + 1));
    expect(large.status).toBe(413);
  });

  it("takes no file from a read-only or a selected connection, and says so in its list", async () => {
    const { base, id, ask, list } = await laptop("narrow");
    const send = async () => {
      const res = await ask("", { method: "POST", headers: { "content-type": "text/plain" }, body: "mine" });
      return [res.status, await res.json()];
    };
    await base.restrict(id, { level: "read" });
    expect(await send()).toEqual([403, { error: "This connection can only read." }]);
    expect((await list()).refused).toBe("This connection can only read.");
    await base.setGrants(id, { level: "propose", sensitive: true, holdDays: 3 });
    await base.restrict(id, { selection: { notes: [], folders: [], types: [] } });
    expect(await send()).toEqual([403, { error: "Upload files on the site." }]);
    expect(await list()).toEqual({ files: [], refused: "Upload files on the site." });
    expect(await base.files({ actor: "human" })).toEqual([]);
  });

  it("tells a laptop's socket when what it may keep changes, and nothing about any other file", async () => {
    const { base, token, upload } = await laptop("notice");
    const quiet = await laptop("notice", false);
    const [granted, plain] = [await online(token), await online(quiet.token)];
    await upload(STATEMENT, "transcript");
    const { file } = await upload(TRANSCRIPT);
    const told = granted.next("files");
    await base.classifyFile(file.sha256, "transcript", { actor: "human" });
    await told;
    expect(granted.seen.filter((kind) => kind === "files")).toHaveLength(1);
    const gone = granted.next("files");
    const after = plain.next("changes");
    await base.classifyFile(file.sha256, "passport", { actor: "human" });
    await gone;
    await upload("A last note, so the other socket has heard everything before it.\n");
    await after;
    expect(plain.seen).not.toContain("files");
  });

  it("keeps how a laptop's sync is going as counts and labels, and nothing that could name a file", async () => {
    const { base, token } = await laptop("health");
    const send = (body: object, bearer = token) =>
      mf.dispatchFetch(`${SITE}/cli/health`, {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const health = {
      platform: "darwin",
      keepsSensitive: false,
      filesOn: true,
      paused: "no",
      notes: 40,
      copies: 2,
      pending: 0,
      held: { "name-taken": 2 },
    };
    expect((await send(health)).status).toBe(204);
    for (const bad of [
      { ...health, held: { "my passport.pdf": 1 } },
      { ...health, paused: "5 notes changed on disk" },
      { ...health, note: "a note's words" },
    ])
      expect((await send(bad)).status).toBe(400);
    expect((await send(health, "brn_nobody")).status).toBe(401);
    const kept: unknown = JSON.parse(await base.usageEvents());
    expect(kept).toEqual([
      {
        source: "agent",
        name: "laptop",
        session: expect.stringMatching(/^[\w-]+$/),
        data: {
          platform: "darwin",
          keepsSensitive: false,
          filesOn: true,
          paused: "no",
          notes: 40,
          copies: 2,
          pending: 0,
          "held.name-taken": 2,
        },
      },
    ]);
  });
});
