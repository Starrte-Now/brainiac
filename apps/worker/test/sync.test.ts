import { Approved, Plan, Items } from "./answers.ts";
import { type } from "arktype";
import { recordStub } from "./record.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { tokenBase } from "@kipi/base";
import type { Answer } from "@kipi/base";
import { ServerMessage, ulid } from "@kipi/core";
import { emptyState, SyncClient } from "@kipi/sync";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import type { TestBase } from "./harness.ts";

const FIXTURES = join(import.meta.dirname, "../../../fixtures/nadia");
const ROLE = "facts/roles/acme-intern-2025.md";
const TUM = "applications/tum-msc-informatics-2027/application.md";
const raw = readFileSync(join(import.meta.dirname, "../../../fixtures/nadia", TUM), "utf8");
const ID = "01M6AM78G0STS7TB29G7A10DCY";
const IELTS = "facts/tests/ielts-2026-11.md";
const ielts = readFileSync(join(FIXTURES, IELTS), "utf8");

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

const ORIGIN = "http://kipi.test";
const session = (user = "sync") => ({ cookie: `user=${user}`, origin: ORIGIN });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const upgrade = (headers: Record<string, string>) =>
  mf.dispatchFetch(`${ORIGIN}/sync`, { headers: { upgrade: "websocket", ...headers } });

async function device(name: string, auth: Record<string, string> = session(), state = emptyState(name)) {
  const response = await upgrade(auth);
  const ws = response.webSocket;
  if (!ws) throw new Error(`no socket: ${response.status}`);
  ws.accept();
  const waiting: Array<[(m: ServerMessage) => boolean, (m: ServerMessage) => void]> = [];
  const client = new SyncClient(state, {
    send: (message) => ws.send(JSON.stringify(message)),
    newClientId: () => `${name}-repaired`,
    schemaVersion: 3,
    appVersion: "test",
  });
  const received: Array<string> = [];
  ws.addEventListener("message", (event) => {
    if (typeof event.data !== "string") throw new Error("Expected a text sync message");
    received.push(event.data);
    const message = ServerMessage.assert(JSON.parse(event.data));
    client.receive(message);
    for (const [i, [matches, resolve]] of waiting.entries()) {
      if (matches(message)) {
        waiting.splice(i, 1);
        resolve(message);
      }
    }
  });
  const next = (matches: (m: ServerMessage) => boolean) =>
    new Promise<ServerMessage>((resolve) => void waiting.push([matches, resolve]));
  return { client, ws, next, received };
}

async function record(user = "sync") {
  const stub = await recordStub(mf);
  return stub(user);
}

async function cliToken(base: DurableObjectStub<TestBase>, level: "read" | "propose" = "propose") {
  const { id } = await base.addConnection({ kind: "cli" });
  if (level === "read") await base.restrict(id, { level });
  return { id, token: await base.mintToken(id) };
}

const socketClosed = ({ ws }: Awaited<ReturnType<typeof device>>) =>
  new Promise((resolve) => {
    ws.addEventListener("close", resolve);
  });
const closeCode = ({ ws }: Awaited<ReturnType<typeof device>>) =>
  new Promise<number>((resolve) => {
    ws.addEventListener("close", (event) => resolve(event.code));
  });
const set = (text: string, field: string, value: string) =>
  text.replace(/^---\n/, `---\n${field}: ${value}\n`);

async function online(name: string, auth: Record<string, string> = session()) {
  const laptop = await device(name, auth);
  const synced = laptop.next((m) => m.type === "snapshot");
  laptop.client.connect();
  await synced;
  return laptop;
}

async function restart(name: string, state: ReturnType<typeof emptyState>) {
  const again = await device(name, session(), structuredClone(state));
  const last = state.pending.at(-1)?.clientSeq;
  const settled = again.next((m) => m.type === "result" && m.clientSeq === last);
  again.client.connect();
  await settled;
  return again;
}

describe("sync over the Base DO's sockets", () => {
  it("pushes one device's changes to the other, live", async () => {
    const laptop = await device("laptop");
    const phone = await device("phone");
    for (const d of [laptop, phone]) {
      const synced = d.next((m) => m.type === "snapshot");
      d.client.connect();
      await synced;
    }

    const seen = phone.next((m) => m.type === "changes");
    const done = laptop.next((m) => m.type === "result");
    laptop.client.create(ID, TUM, raw, "normal");
    expect(await done).toMatchObject({ ok: true, rev: 1 });
    await seen;
    expect(phone.client.state.remote.get(ID)?.raw).toBe(raw);

    const back = laptop.next((m) => m.type === "changes" && JSON.stringify(m.items).includes("submitted"));
    phone.client.edit(ID, raw.replace("status: preparing", "status: submitted"));
    await back;
    expect(laptop.client.working(ID)).toContain("status: submitted");
  });

  it("pushes a change made through the DO's own mutate to open sockets", async () => {
    const tab = await device("tab");
    const synced = tab.next((m) => m.type === "snapshot");
    tab.client.connect();
    await synced;
    const seen = tab.next((m) => m.type === "changes" && JSON.stringify(m.items).includes("kind: job"));
    const base = await record();
    await base.mutate(
      { op: "patch", noteId: ID, baseRev: 2, ops: [{ op: "set", path: ["kind"], value: "job" }] },
      {
        actor: "connection:agent",
      },
    );
    await seen;
    expect(tab.client.working(ID)).toContain("kind: job");
  });

  it("refuses a mutate before hello, and a message that isn't one", async () => {
    const stranger = await device("stranger");
    const refused = stranger.next((m) => m.type === "error");
    stranger.ws.send(
      JSON.stringify({
        type: "mutate",
        clientId: "x",
        clientSeq: 1,
        changeId: "c1",
        ackedUpTo: 0,
        noteId: ID,
        baseRev: 0,
        change: { kind: "delete", base: "" },
      }),
    );
    expect(await refused).toEqual({ type: "error", message: "Say hello first." });
    const garbled = stranger.next((m) => m.type === "error");
    stranger.ws.send("{");
    expect(await garbled).toEqual({ type: "error", message: "Not JSON." });
  });

  it("replaces a narrowed laptop copy without sending hidden ids or interrupting the owner", async () => {
    const user = "selected";
    const base = await record(user);
    const role = readFileSync(join(FIXTURES, ROLE), "utf8");
    const [hidden = "", included = ""] = await base.seed([
      { path: TUM, raw, class: "normal" },
      { path: ROLE, raw: role, class: "normal" },
    ]);
    const { token, id } = await cliToken(base);
    const tab = await online("owner", session(user));
    const laptop = await online("limited", bearer(token));
    expect(laptop.client.state.remote.has(hidden)).toBe(true);
    const closed = closeCode(laptop);
    const selection = { notes: [], folders: ["facts/roles"], types: [] };
    const path = `/api/connections/${id}/selection`;
    expect((await siteCall(user, path, { selection, rev: 0 })).status).toBe(200);
    expect(await closed).toBe(4002);
    const legacy = await device("legacy", bearer(token));
    const reply = legacy.next(() => true);
    legacy.ws.send(
      JSON.stringify({
        type: "hello",
        clientId: "legacy",
        cursor: null,
        lastAssigned: 0,
        ackedUpTo: 0,
        schemaVersion: 3,
        appVersion: "old",
        attempt: 1,
      }),
    );
    expect((await reply).type).toBe("error");
    const copy = structuredClone(laptop.client.state);
    copy.blocked.set(hidden, [
      {
        change: { kind: "put", base: raw, raw: "unsent edit" },
        reason: "old details",
        needsApproval: { planHash: "old plan", items: [] },
      },
    ]);
    copy.blocked.set("restore", [
      {
        change: { kind: "restore", rev: 2 },
        reason: "awaiting approval",
        needsApproval: { planHash: "resume", items: [] },
      },
    ]);
    const again = await device("limited", bearer(token), copy);
    const ready = again.next((m) => m.type === "snapshot");
    again.client.connect();
    await ready;
    expect(again.received.join("")).not.toContain(hidden);
    expect(again.client.withheld(hidden)).toBe(true);
    const blocked = again.client.state.blocked.get(hidden)?.[0];
    expect(blocked?.change).toEqual({ kind: "put", base: "", raw: "unsent edit" });
    expect(blocked?.needsApproval).toBeUndefined();
    expect(again.client.state.blocked.get("restore")?.[0]?.needsApproval).toEqual({
      planHash: "resume",
      items: [],
    });
    expect([...again.client.state.remote.keys()]).toEqual([included]);
    expect((await siteCall(user, path, { selection: null, rev: 1 })).status).toBe(409);
    const revoked = again.next((m) => m.type === "changes");
    const owner = tab.next((m) => m.type === "changes");
    expect(
      await base.mutate(
        { op: "move", noteId: included, baseRev: 1, path: "facts/roles2/out.md" },
        { actor: "human" },
      ),
    ).toMatchObject({ status: "applied" });
    await Promise.all([revoked, owner]);
    expect(again.client.state.remote.size).toBe(0);
    expect(again.received.join("")).not.toContain("out.md");
    expect(tab.client.state.remote.get(included)?.path).toBe("facts/roles2/out.md");
  });

  it("never sends a sensitive note to a socket without the scope, and takes back one that turns sensitive", async () => {
    const base = await record();
    const { id, token } = await cliToken(base);
    const as = bearer(token);
    const agent = await device("agent", as);
    const tab = await device("person");
    for (const d of [agent, tab]) {
      const synced = d.next((m) => m.type === "snapshot");
      d.client.connect();
      await synced;
    }
    expect(agent.client.state.remote.has(ID)).toBe(true);

    const SCORE = "01M6ADBH80DEGPEVAAVR2625V1";
    const score = readFileSync(join(import.meta.dirname, "../../../fixtures/nadia", IELTS), "utf8")
      .replace("26GB001234KARN001A", "CANARY-TRF-7Q3X")
      .replace(/^verified:.*\n/m, "");
    const toAgent = agent.next((m) => m.type === "changes");
    const toTab = tab.next((m) => m.type === "changes");
    await base.mutate({ op: "create", path: IELTS, raw: score, class: "sensitive" }, { actor: "human" });
    expect(await toAgent).toMatchObject({ items: [{ noteId: SCORE, deleted: true }] });
    await toTab;
    expect(tab.client.state.remote.get(SCORE)?.raw).toContain("CANARY-TRF-7Q3X");

    const dropped = agent.next((m) => m.type === "changes");
    const reclassed = tab.next((m) => m.type === "changes");
    const baseRev = (await base.rev(ID)) ?? 0;
    const made = await base.mutate(
      { op: "classify", noteId: ID, baseRev, class: "sensitive" },
      { actor: "human" },
    );
    expect(made).toMatchObject({ status: "applied" });
    await Promise.all([dropped, reclassed]);
    expect(agent.client.state.remote.has(ID)).toBe(false);
    expect(tab.client.state.remote.get(ID)?.class).toBe("sensitive");

    const later = await device("agent-later", as);
    const synced = later.next((m) => m.type === "snapshot");
    later.client.connect();
    await synced;
    expect([...later.client.state.remote.keys()]).toEqual([]);
    for (const text of [...agent.received, ...later.received]) {
      expect(text).not.toContain("CANARY");
      expect(text).not.toContain(IELTS);
    }

    const closedBy = (d: Awaited<ReturnType<typeof device>>) =>
      new Promise<number>((resolve) => {
        d.ws.addEventListener("close", (e) => resolve(e.code));
      });
    const resynced = [agent, later].map(closedBy);
    expect(await base.restrict(id, { holdDays: 10 })).toHaveProperty("connection");
    expect(await Promise.all(resynced)).toEqual([4002, 4002]);
    const back = await device("agent-back", as);
    const welcomed = back.next((m) => m.type === "snapshot");
    back.client.connect();
    await welcomed;
    const closed = closedBy(back);
    await base.disconnect(id);
    expect(await closed).toBe(4001);
    expect((await upgrade(as)).status).toBe(401);
  });

  describe("a record killed mid-write", () => {
    it("loses nothing and applies nothing twice when it dies in the middle of a burst", async () => {
      const laptop = await online("killed-laptop");
      const before = (await (await record()).rev(ID)) ?? 0;
      await (await record()).dieHandling(3);
      const gone = socketClosed(laptop);
      const fields = ["a1", "a2", "a3", "a4", "a5"];
      for (const field of fields) laptop.client.edit(ID, set(laptop.client.working(ID) ?? "", field, "x"));
      await gone;
      // Whether the third's write outlived the process is the runtime's call (an output gate holds a reply
      // until its write is durable); the device never heard, so it resends it either way.
      expect(laptop.client.state.pending.map((p) => p.clientSeq)).toEqual([3, 4, 5]);

      const again = await restart("killed-laptop", laptop.client.state);
      expect(again.client.state.pending).toEqual([]);
      expect(await (await record()).rev(ID)).toBe(before + fields.length);
      for (const field of fields) expect(again.client.working(ID)).toContain(`${field}: x`);
    });
  });
});

const idOf = async (user: string) => (await mf.getDurableObjectNamespace("BASE")).idFromName(user).toString();
const opens = async (headers: Record<string, string>) => {
  const response = await upgrade(headers);
  response.webSocket?.accept();
  response.webSocket?.close();
  return response.status;
};

const opensFor = async (meant: string) => {
  const { status } = await mf.dispatchFetch(`${ORIGIN}/sync?user=${meant}`, {
    headers: { upgrade: "websocket", ...session("tomas") },
  });
  return status;
};

describe("reaching a record: /sync, kipi login and logout", () => {
  it("a token opens a socket only on its own record, and nothing else opens one", async () => {
    const { token } = await cliToken(await record("tenant-a"));
    await cliToken(await record("tenant-b"));
    expect(await opens(bearer(token))).toBe(101);
    // The secret is base64url, so it may hold `_` itself: cut after the id, not at the last underscore.
    const secret = token.slice(`brn_${await idOf("tenant-a")}_`.length);
    expect(await opens(bearer(`brn_${await idOf("tenant-b")}_${secret}`))).toBe(401);
    for (const other of [`brn_${"0".repeat(64)}_${secret}`, `brn_ab_${secret}`, "kipi"])
      expect(await opens(bearer(other)), other).toBe(401);
    expect(await opens({})).toBe(401);
    expect(await opens({ ...session(), origin: "http://usercontent.kipi.test" })).toBe(403);
    expect(await opens({ "x-kipi-actor": "human" })).toBe(401);
  });

  it("a tab opened by one person never syncs into the record of whoever signed in after them", async () => {
    expect(await opensFor("aisha")).toBe(403);
    expect(await opensFor("tomas")).toBe(101);
  });

  it("a read connection's edits are refused once each, even when its client claims to be the person", async () => {
    const base = await record("levels-read");
    await base.mutate({ op: "create", path: TUM, raw, class: "normal" }, { actor: "human" });
    const { token } = await cliToken(base, "read");
    const laptop = await online("read-laptop", { ...bearer(token), "x-kipi-actor": "human" });
    expect(laptop.client.state.remote.has(ID)).toBe(true);

    const answered = laptop.next((m) => m.type === "result");
    laptop.client.edit(ID, set(laptop.client.working(ID) ?? "", "r1", "x"));
    expect(await answered).toMatchObject({ ok: false, error: "This connection can only read." });
    expect(laptop.client.state.pending).toEqual([]);
    expect(laptop.client.state.blocked.get(ID)?.map((b) => b.reason)).toEqual([
      "This connection can only read.",
    ]);
    expect(await base.rev(ID)).toBe(1);
  });

  it("a propose connection's file edit lands at once, even on a held type, as an unattributed edit", async () => {
    const base = await record("levels-propose");
    await base.setManifest(readFileSync(join(FIXTURES, "okf-base.yaml"), "utf8"));
    const role = await base.mutate(
      { op: "create", path: ROLE, raw: readFileSync(join(FIXTURES, ROLE), "utf8"), class: "normal" },
      { actor: "human" },
    );
    if (role.status !== "applied") throw new Error(JSON.stringify(role));
    const { token } = await cliToken(base);
    const laptop = await online("propose-laptop", bearer(token));

    const answered = laptop.next((m) => m.type === "result");
    laptop.client.edit(
      role.noteId,
      (laptop.client.working(role.noteId) ?? "").replace(/^end: .*$/m, "end: 2025-10-31"),
    );
    expect(await answered).toMatchObject({ ok: true, rev: 2 });
    expect(await base.rev(role.noteId)).toBe(2);
  });

  it("kipi login: the signed-in person confirms, and the token reaches only the CLI on this machine", async () => {
    const state = "s".repeat(32);
    const query = `?port=49152&state=${state}&device=Ada%27s%20laptop`;
    const login = (
      search: string,
      init: { method?: string; body?: string; headers?: Record<string, string> } = {},
    ) => mf.dispatchFetch(`${ORIGIN}/cli/login${search}`, { redirect: "manual", ...init });

    const away = await login(query);
    expect(away.status).toBe(303);
    expect(new URL(away.headers.get("location") ?? "").searchParams.get("next")).toBe(`/cli/login${query}`);
    const bad = [`?port=80&state=${state}`, `?port=70000&state=${state}`, `?port=4915.2&state=${state}`];
    for (const search of [...bad, "?port=49152&state=short", "?port=49152"])
      expect((await login(search, { headers: session("login") })).status, search).toBe(400);

    const page = await login(query, { headers: session("login") });
    expect(page.status).toBe(200);
    const shown = await page.text();
    expect(shown).toContain("Ada&#39;s laptop");
    expect(shown).toContain('name="user" value="login"');

    const form = new URLSearchParams({ port: "49152", state, device: "Ada's laptop" });
    const confirm = (headers: Record<string, string>) =>
      login(query, {
        method: "POST",
        body: form.toString(),
        headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      });
    expect((await confirm({ cookie: "user=login", origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await confirm({ cookie: "user=login" })).status).toBe(403);
    expect((await confirm({ origin: ORIGIN })).status).toBe(401);

    expect((await confirm(session("login"))).status).toBe(400);
    form.set("selection", JSON.stringify({ notes: [], types: [], folders: [] }));
    // The page showed someone else's account, and another tab has switched since.
    form.set("user", "before");
    expect((await confirm(session("login"))).status).toBe(403);
    form.set("user", "login");
    const done = await confirm(session("login"));
    expect(done.status).toBe(200);
    const html = await done.text();
    expect(html).toContain('action="http://127.0.0.1:49152/callback"');
    expect(html).toContain(`name="state" value="${state}"`);
    const token = /name="token" value="([^"]+)"/.exec(html)?.[1] ?? "";
    expect(tokenBase(token)).toBe(await idOf("login"));
    expect(await (await record("login")).authenticate(token)).toMatchObject({
      kind: "cli",
      level: "propose",
      sensitive: false,
    });
    const connected = await (await record("login")).authenticate(token);
    expect(connected?.selection).toEqual({ notes: [], types: [], folders: [] });
    await online("logged-in", bearer(token));
  });

  it("kipi logout ends its connection: its open socket closes, and the token works nowhere", async () => {
    const base = await record("logout");
    const { token } = await cliToken(base);
    const laptop = await online("leaving", bearer(token));
    const closed = closeCode(laptop);
    const logout = () => mf.dispatchFetch(`${ORIGIN}/cli/logout`, { method: "POST", headers: bearer(token) });

    expect((await logout()).status).toBe(204);
    expect(await closed).toBe(4001);
    expect(await base.authenticate(token)).toBeNull();
    expect(await opens(bearer(token))).toBe(401);
    expect((await logout()).status).toBe(401);
  });
});

const approve = (user: string, body: object, proved = true) =>
  mf.dispatchFetch(`${ORIGIN}/api/approve`, {
    method: "POST",
    headers: {
      cookie: `user=${user}${proved ? "; proof=1" : ""}`,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const deleted = (headers: Record<string, string>) => mf.dispatchFetch(`${ORIGIN}/api/deleted`, { headers });

describe("approving a blocked edit on the site", () => {
  it("keeps a sensitive verified note live until its delete is signed", async () => {
    const user = "approve-delete";
    const base = await record(user);
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "sensitive" }]);
    const tab = await online("approve-delete-tab", session(user));
    const rejected = tab.next((m) => m.type === "result");
    tab.client.delete(id, 1);
    expect(await rejected).toMatchObject({ ok: false });
    const plan = tab.client.state.blocked.get(id)?.at(-1)?.needsApproval;
    if (!plan) throw new Error("no delete approval plan");
    expect(plan.items).toMatchObject([{ patch: { live: { before: true, after: false } } }]);
    expect(await (await deleted(session(user))).json()).toEqual({ deleted: [] });
    expect(tab.client.working(id)).toBe(ielts);
    expect((await approve(user, { items: plan.items, challenge: plan.planHash }, false)).status).toBe(403);

    const removed = tab.next(
      (m) => m.type === "changes" && m.items.some((item) => item.noteId === id && item.deleted),
    );
    expect((await approve(user, { items: plan.items, challenge: plan.planHash })).status).toBe(200);
    await removed;
    expect(tab.client.working(id)).toBeUndefined();
    const response = await deleted(session(user));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ deleted: [{ id, rev: 2, path: IELTS }] });
    expect((await deleted(session("different-person"))).status).toBe(200);
    expect(await (await deleted(session("different-person"))).json()).toEqual({ deleted: [] });
    expect((await deleted({})).status).toBe(401);
  });

  it("lands the edit the plan shows, once, resent under a new clientSeq and changeId", async () => {
    const base = await record("approve");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const tab = await online("approve-tab", session("approve"));
    const refused = tab.next((m) => m.type === "result");
    tab.client.edit(id, ielts.replace("overall: 8.0", "overall: 8.5"));
    const first = await refused;
    const plan = tab.client.state.blocked.get(id)?.at(-1)?.needsApproval;
    if (!plan || first.type !== "result") throw new Error("not blocked for approval");
    expect(plan.items.map((item) => item.patch.fields["overall"])).toEqual([{ before: 8, after: 8.5 }]);
    expect(await base.rev(id)).toBe(1);

    const unproved = await approve("approve", { items: plan.items, challenge: plan.planHash }, false);
    expect(unproved.status).toBe(403);
    expect(await unproved.json()).toMatchObject({ needsPasskey: true });
    const landed = tab.next((m) => m.type === "result" && m.ok);
    const approved = await approve("approve", { items: plan.items, challenge: plan.planHash });
    const { approvalId } = Approved.assert(await approved.json());
    expect(approved.status).toBe(200);

    const result = await landed;
    expect(tab.client.approved(id, plan.planHash, approvalId)).toBe(false);
    const sent = tab.received.map((text) => ServerMessage.assert(JSON.parse(text)));
    expect(sent.filter((m) => m.type === "approved")).toEqual([
      { type: "approved", approvals: [{ planHash: plan.planHash, approvalId }] },
    ]);
    expect(result.type === "result" && result.clientSeq).toBeGreaterThan(first.clientSeq);
    expect(result.type === "result" && result.changeId).not.toBe(first.changeId);
    expect(result).toMatchObject({ ok: true, rev: 2 });
    expect(tab.client.state.blocked.get(id)).toBeUndefined();
    expect(await base.rev(id)).toBe(2);

    expect((await approve("approve", { items: plan.items, challenge: plan.planHash })).status).toBe(403);
  });

  it("takes only the session's own passkey check, for this plan, in this record", async () => {
    const base = await record("approve-own");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const tab = await online("approve-own-tab", session("approve-own"));
    const refused = tab.next((m) => m.type === "result");
    tab.client.edit(id, ielts.replace("overall: 8.0", "overall: 6.0"));
    await refused;
    const plan = tab.client.state.blocked.get(id)?.at(-1)?.needsApproval;
    if (!plan) throw new Error("not blocked for approval");
    const proof = { credentialId: "session-approve-own", counter: 0, assertion: "{}" };
    expect(
      (
        await approve(
          "approve-own",
          { items: plan.items, challenge: plan.planHash, proof, signed: proof },
          false,
        )
      ).status,
    ).toBe(403);
    const tampered = structuredClone(plan.items).map((item) => ({
      ...item,
      patch: { ...item.patch, fields: { overall: { before: 8, after: 9 } } },
    }));
    const swapped = await approve("approve-own", { items: tampered, challenge: plan.planHash });
    expect(swapped.status).toBe(403);
    const elsewhere = await approve("approve-other", { items: plan.items, challenge: plan.planHash });
    expect(elsewhere.status).toBe(403);
    expect(await base.rev(id)).toBe(1);
    expect((await approve("approve-own", { items: [] })).status).toBe(400);
    expect((await approve("approve-own", { items: [null], challenge: plan.planHash })).status).toBe(400);
    expect(await (await approve("approve-own", { items: plan.items })).json()).toEqual({
      error: "Reload Kipi, then approve this again.",
    });
  });

  it("lands a laptop's blocked edit from the laptop once the person approves its plan on the site", async () => {
    const base = await record("approve-laptop");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const { id: connectionId, token } = await cliToken(base);
    await base.setGrants(connectionId, { level: "propose", sensitive: true, holdDays: 3 });
    const laptop = await online("approve-laptop-daemon", bearer(token));
    const refused = laptop.next((m) => m.type === "result");
    laptop.client.edit(id, ielts.replace("overall: 8.0", "overall: 8.5"));
    const first = await refused;
    const plan = laptop.client.state.blocked.get(id)?.at(-1)?.needsApproval;
    if (!plan || first.type !== "result") throw new Error("not blocked for approval");

    const listed = Waiting.assert(await (await waitingOn("approve-laptop")).json());
    const [waiting] = listed.approvals;
    expect(listed.approvals).toHaveLength(1);
    expect(waiting).toMatchObject({
      planHash: plan.planHash,
      from: "Kipi CLI",
      by: "laptop",
      stale: false,
    });
    expect(waiting?.items).toEqual(plan.items);

    const named = { approvalId: waiting?.approvalId, challenge: waiting?.planHash };
    expect((await approve("approve-laptop", named, false)).status).toBe(403);
    const landed = laptop.next((m) => m.type === "result" && m.ok);
    expect((await approve("approve-laptop", { ...named, challenge: "0".repeat(64) })).status).toBe(403);
    const approved = await approve("approve-laptop", named);
    expect(approved.status).toBe(200);
    expect(await landed).toMatchObject({ ok: true, rev: 2 });
    expect(laptop.client.state.blocked.get(id)).toBeUndefined();
    expect(await base.noteRaw(id)).toContain("overall: 8.5");
    const resent = laptop.received
      .map((text) => ServerMessage.assert(JSON.parse(text)))
      .find((m) => m.type === "result" && m.ok);
    expect(resent?.type === "result" && resent.changeId).not.toBe(first.changeId);
    expect(Waiting.assert(await (await waitingOn("approve-laptop")).json()).approvals).toEqual([]);
  });

  it("gives an agent's held change a link; approving there lets its retry with approval_id land it", async () => {
    const base = await record("approve-agent");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const { id: connectionId, token } = await cliToken(base);
    await base.setGrants(connectionId, { level: "write", sensitive: true, holdDays: 0 });
    const call = { id, rev: 1, set: { overall: 8.5 } };
    const tool = async (args: object) => {
      const answer = (await base.tool({ connectionId, origin: ORIGIN }, "update", args)) as Answer;
      if (!answer.ok) throw new Error(answer.error);
      return type({
        status: "string",
        "approval_id?": "string",
        "link?": "string",
        "planHash?": "string",
      }).assert(answer.value);
    };
    const held = await tool(call);
    expect(held).toMatchObject({ status: "needsApproval" });
    const approvalId = type("string").assert(held.approval_id);
    expect(held.link).toBe(`${ORIGIN}/approvals/${approvalId}`);
    expect(await tool({ ...call, approval_id: approvalId })).toMatchObject({
      status: "needsApproval",
      approval_id: approvalId,
    });
    expect(await base.rev(id)).toBe(1);

    for (const path of ["/api/approve", "/api/approvals"])
      expect(
        (
          await mf.dispatchFetch(`${ORIGIN}${path}`, {
            method: path === "/api/approve" ? "POST" : "GET",
            headers: { ...bearer(token), origin: ORIGIN, "content-type": "application/json" },
            ...(path === "/api/approve" && { body: JSON.stringify({ approvalId }) }),
          })
        ).status,
      ).toBe(401);

    const [waiting] = Waiting.assert(await (await waitingOn("approve-agent", approvalId)).json()).approvals;
    expect(waiting).toMatchObject({ approvalId, planHash: held.planHash });
    expect(waiting?.items.map((item) => item.patch.fields["overall"])).toEqual([{ before: 8, after: 8.5 }]);
    expect((await approve("approve-agent", { approvalId, challenge: waiting?.planHash })).status).toBe(200);

    expect(await tool({ ...call, approval_id: approvalId })).toMatchObject({ status: "applied", rev: 2 });
    expect(await base.noteRaw(id)).toContain("overall: 8.5");
    expect(
      await tool({ ...call, rev: 2, set: { sections: { writing: 6 } }, approval_id: approvalId }),
    ).toMatchObject({
      status: "needsApproval",
    });
  });

  it("forgets a plan the person turns down, and tells their open tabs when it came and went", async () => {
    const base = await record("approve-decline");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const { id: connectionId } = await cliToken(base);
    await base.setGrants(connectionId, { level: "write", sensitive: true, holdDays: 0 });
    const tab = await online("approve-decline-tab", session("approve-decline"));
    const asked = tab.next((m) => m.type === "proposals");
    const answer = (await base.tool({ connectionId }, "update", {
      id,
      rev: 1,
      set: { overall: 6 },
    })) as Answer;
    await asked;
    const approvalId = answer.ok ? type({ approval_id: "string" }).assert(answer.value).approval_id : "";
    const decline = () =>
      mf.dispatchFetch(`${ORIGIN}/api/approvals/decline`, {
        method: "POST",
        headers: { ...session("approve-decline"), "content-type": "application/json" },
        body: JSON.stringify({ approvalId }),
      });
    const settled = tab.next((m) => m.type === "proposals");
    expect((await decline()).status).toBe(200);
    await settled;
    expect((await decline()).status).toBe(404);
    expect(Waiting.assert(await (await waitingOn("approve-decline")).json()).approvals).toEqual([]);
    expect(await base.rev(id)).toBe(1);
  });
});

const siteCall = (user: string, path: string, body?: unknown) =>
  mf.dispatchFetch(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...session(user), "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

const Listed = type({
  proposals: type({
    id: "string",
    kind: "string",
    by: "string",
    autoApplyAt: "number | null",
    items: type({ noteId: "string", path: "string", baseRev: "number" }).array(),
  }).array(),
});
const listed = async (user: string) => Listed.assert(await (await siteCall(user, "/api/proposals")).json());

describe("deciding proposals on the site", () => {
  it("a GitHub project accepted on one tab reaches every device, and leaves every tab's list", async () => {
    const user = "proposals";
    const base = await record(user);
    const laptop = await online("proposals-laptop", session(user));
    const phone = await online("proposals-phone", session(user));
    const agent = await online("proposals-agent", bearer((await cliToken(base)).token));

    const told = [laptop, phone].map((tab) => tab.next((m) => m.type === "proposals"));
    await base.githubRepos([
      {
        id: "R_kgDOJxSeats",
        name: "nadia-karim/library-seat-finder",
        url: "https://github.com/nadia-karim/library-seat-finder",
        private: false,
        archived: false,
        stars: 214,
        language: "TypeScript",
        pushed: "2026-11-14",
      },
    ]);
    await Promise.all(told);
    const { proposals } = await listed(user);
    expect(proposals).toMatchObject([
      {
        kind: "change",
        by: "GitHub",
        autoApplyAt: null,
        items: [{ path: "facts/projects/library-seat-finder.md", baseRev: 0 }],
      },
    ]);
    const [proposal] = proposals;
    const noteId = proposal?.items[0]?.noteId ?? "";
    expect(laptop.client.working(noteId)).toBeUndefined();

    const arrived = [laptop, phone, agent].map((d) =>
      d.next((m) => m.type === "changes" && m.items.some((item) => item.noteId === noteId)),
    );
    const gone = phone.next((m) => m.type === "proposals");
    const accepted = await siteCall(user, `/api/proposals/${proposal?.id}`, { decision: "accept" });
    expect(await accepted.json()).toEqual({ status: "applied" });
    await Promise.all([...arrived, gone]);
    for (const copy of [laptop, phone, agent])
      expect(copy.client.working(noteId)).toContain("library-seat-finder");
    expect(await listed(user)).toEqual({ proposals: [] });
    expect((await siteCall(user, `/api/proposals/${proposal?.id}`, { decision: "reject" })).status).toBe(400);
    expect(agent.received.some((text) => ServerMessage.assert(JSON.parse(text)).type === "proposals")).toBe(
      false,
    );
  });

  it("a file changing tells the person's open tabs to read their file list again, and never an agent's", async () => {
    const user = "files-notice";
    const base = await record(user);
    const tab = await online("files-tab", session(user));
    const agent = await online("files-agent", bearer((await cliToken(base)).token));
    const told = tab.next((m) => m.type === "files");
    await base.upload(
      new TextEncoder().encode("Northvale University\nCGPA 3.82\n"),
      { mime: "text/plain" },
      {
        actor: "human",
      },
    );
    await told;
    expect(agent.received.some((text) => ServerMessage.assert(JSON.parse(text)).type === "files")).toBe(
      false,
    );
  });

  it("lists the notes search doesn't hold for the person alone, and gives a failed one a new job once", async () => {
    const user = "reindex";
    const base = await record(user);
    const [id = ""] = await base.seed([{ path: TUM, raw, class: "normal" }]);
    await base.failIndex(id);
    const unindexed = await siteCall(user, "/api/unindexed");
    expect(await unindexed.json()).toMatchObject({ failed: [{ id, path: TUM, found: "nothing" }] });
    expect((await mf.dispatchFetch(`${ORIGIN}/api/unindexed`)).status).toBe(401);
    const Retried = type({ retried: "boolean" });
    const retry = async () =>
      Retried.assert(await (await siteCall(user, `/api/notes/${id}/reindex`, {})).json()).retried;
    expect((await Promise.all([retry(), retry()])).filter(Boolean)).toHaveLength(1);
    expect((await siteCall(user, "/api/notes/01M6ZZZZZZZZZZZZZZZZZZZZZZ/reindex", {})).status).toBe(404);
  });

  it("a connection coming, or what one may see changing, tells the person's open tabs, whose file pages show it", async () => {
    const user = "access-notice";
    const base = await record(user);
    const tab = await online("access-tab", session(user));
    const connected = tab.next((m) => m.type === "files");
    const { id } = await base.addConnection({ kind: "cli" });
    await connected;
    await base.setGrants(id, { level: "propose", sensitive: true, holdDays: 3 });
    const stopped = tab.next((m) => m.type === "files");
    expect((await siteCall(user, `/api/connections/${id}/sensitive`, { on: false })).status).toBe(200);
    await stopped;
  });

  it("accepting a change to a verified value takes the person's passkey check, then lands once", async () => {
    const user = "proposals-verified";
    const base = await record(user);
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const { id: connectionId } = await base.addConnection({ kind: "cli" });
    await base.setGrants(connectionId, { level: "propose", sensitive: true, holdDays: 3 });
    const ops = [{ op: "set", path: ["overall"], value: 8.5 }] as const;
    const made = await base.mutate(
      { op: "patch", noteId: id, baseRev: 1, ops },
      { actor: `connection:${connectionId}`, connectionId },
    );
    expect(made.status).toBe("proposed");
    const [proposal] = (await listed(user)).proposals;
    expect(proposal).toMatchObject({ by: "Kipi CLI", items: [{ noteId: id, baseRev: 1 }] });

    const path = `/api/proposals/${proposal?.id}`;
    const asked = await siteCall(user, path, { decision: "accept" });
    expect(asked.status).toBe(409);
    const plan = Plan.assert(await asked.json());
    expect(plan.needsApproval).toBe(true);
    expect(await base.rev(id)).toBe(1);

    const approved = await approve(user, { items: plan.items, challenge: plan.planHash });
    const { approvalId } = Approved.assert(await approved.json());
    expect(approved.status).toBe(200);
    expect(await (await siteCall(user, path, { decision: "accept", approvalId })).json()).toEqual({
      status: "applied",
    });
    expect(await base.rev(id)).toBe(2);
    expect(await listed(user)).toEqual({ proposals: [] });
  });

  it("190 imported notes are accepted in one request, and each tab hears of it once", async () => {
    const user = "accept-all";
    const base = await record(user);
    const { id: connectionId } = await cliToken(base);
    await base.setGrants(connectionId, { level: "propose", sensitive: true, holdDays: 3 });
    const made = await Promise.all(
      Array.from({ length: 190 }, (_, n) =>
        base.mutate(
          {
            op: "create",
            path: `facts/roles/role-${n}.md`,
            raw: `---\nid: ${ulid()}\ntype: Role\ntitle: Role ${n}\norg: Org ${n}\nstart: "2025-06"\n---\n${"What I did there. ".repeat(40)}\n`,
            class: "normal",
          },
          { actor: `connection:${connectionId}`, connectionId },
        ),
      ),
    );
    expect(made.every(({ status }) => status === "proposed")).toBe(true);
    const ids = (await listed(user)).proposals.map((proposal) => proposal.id);
    expect(ids).toHaveLength(190);
    const tab = await online("accept-all-tab", session(user));
    const gone = tab.next((m) => m.type === "proposals");
    const accepted = await siteCall(user, "/api/proposals/accept", { ids });
    expect(await accepted.json()).toMatchObject({ accepted: 190, left: [] });
    await gone;
    expect(await listed(user)).toEqual({ proposals: [] });
    expect(
      tab.received.filter((text) => ServerMessage.assert(JSON.parse(text)).type === "proposals"),
    ).toHaveLength(1);
    for (const body of [{}, { ids: [] }, { ids: ["nope"] }, { ids: Array(501).fill(ids[0]) }])
      expect((await siteCall(user, "/api/proposals/accept", body)).status).toBe(400);
  });

  it("only the person's own origin decides, signed in", async () => {
    const stranger = await mf.dispatchFetch(`${ORIGIN}/api/proposals`);
    expect(stranger.status).toBe(401);
    const forged = await mf.dispatchFetch(`${ORIGIN}/api/proposals/01M6AM78G0STS7TB29G7A10DCY`, {
      method: "POST",
      headers: { cookie: "user=proposals", origin: "https://usercontent.kipi.test" },
      body: JSON.stringify({ decision: "accept" }),
    });
    expect(forged.status).toBe(403);
  });
});

describe("the person's emails, on the site", () => {
  it("each email has its own switch, and only the person's session turns one", async () => {
    const user = "emails";
    const base = await record(user);
    const emails = async () => (await siteCall(user, "/api/emails")).json();
    expect(await emails()).toEqual({ questions: true, reminders: true });
    const off = await siteCall(user, "/api/emails", { email: "reminders", on: false });
    expect(await off.json()).toEqual({ questions: true, reminders: false });
    expect(await emails()).toEqual({ questions: true, reminders: false });
    await siteCall(user, "/api/emails", { email: "questions", on: false });
    await siteCall(user, "/api/emails", { email: "reminders", on: true });
    expect(await emails()).toEqual({ questions: false, reminders: true });
    for (const body of [{ email: "marketing", on: false }, { email: "reminders" }, { on: false }])
      expect((await siteCall(user, "/api/emails", body)).status).toBe(400);
    const { token } = await cliToken(base);
    const agent = await mf.dispatchFetch(`${ORIGIN}/api/emails`, { headers: bearer(token) });
    expect(agent.status).toBe(401);
  });
});

const Waiting = type({
  approvals: type({
    approvalId: "string",
    planHash: "string",
    items: Items,
    from: "string",
    stale: "boolean",
  }).array(),
});

const waitingOn = (user: string, id?: string) =>
  mf.dispatchFetch(`${ORIGIN}/api/approvals${id === undefined ? "" : `?id=${id}`}`, {
    headers: session(user),
  });

const heard = (d: { received: Array<string> }) =>
  d.received.filter((text) => ServerMessage.assert(JSON.parse(text)).type === "manifest").length;

describe("the manifest", () => {
  it("a type organize adds reaches every open tab and laptop live, and nothing else carries the manifest", async () => {
    const user = "manifest";
    const base = await record(user);
    const tab = await online("manifest-tab", session(user));
    const laptop = await online("manifest-laptop", bearer((await cliToken(base)).token));
    const agent = await base.addConnection({ kind: "cli" });
    await base.setGrants(agent.id, { level: "write", sensitive: false, holdDays: 0 });

    const pushed = laptop.next((m) => m.type === "changes" && m.items.length > 0);
    tab.client.create(ID, TUM, raw, "normal");
    await pushed;
    expect([heard(tab), heard(laptop)]).toEqual([0, 0]);

    const args = { types: [{ name: "Trip", base: 0, catalog: "trip@2" }] };
    const planned = (await base.tool({ connectionId: agent.id }, "organize", args)) as Answer;
    if (!planned.ok) throw new Error(planned.error);
    const { items } = type({ items: Items }).assert(planned.value);
    const told = [tab, laptop].map((d) => d.next((m) => m.type === "manifest"));
    const approval_id = await base.sign(items);
    const done = (await base.tool({ connectionId: agent.id }, "organize", {
      ...args,
      approval_id,
    })) as Answer;
    expect(done).toMatchObject({ ok: true, value: { status: "applied" } });
    await Promise.all(told);

    const schema = type({ manifest: { types: "object" } }).assert(
      await (await siteCall(user, "/api/schema")).json(),
    );
    expect(Object.keys(schema.manifest.types)).toContain("Trip");
    const welcomed = laptop.next((m) => m.type === "welcome");
    laptop.client.connect();
    expect(await welcomed).toMatchObject({ manifest: expect.stringContaining("Trip:") });
    expect([heard(tab), heard(laptop)]).toEqual([1, 1]);
    expect(tab.received.some((text) => text.includes("trip@2") || text.includes("Trip:"))).toBe(false);
  });
});

describe("note privacy on the site", () => {
  it("explains why a note is sensitive, loosens it with a passkey so a default connection can read it, and tightens without one", async () => {
    const user = "note-privacy";
    const base = await record(user);
    const rolePath = "facts/roles/acme-intern-2025.md";
    const roleRaw = readFileSync(join(FIXTURES, rolePath), "utf8").replace("\n---", "\ngrade: L5\n---");
    const [roleId = ""] = await base.seed([{ path: rolePath, raw: roleRaw, class: "normal" }]);
    const { id: agentId } = await base.addConnection({ kind: "cli" });

    expect(await base.tool({ connectionId: agentId }, "get", { ids: [roleId] })).toMatchObject({
      ok: true,
      value: { missing: [roleId] },
    });

    expect((await mf.dispatchFetch(`${ORIGIN}/api/notes/${roleId}/privacy`)).status).toBe(401);

    const privacy = await siteCall(user, `/api/notes/${roleId}/privacy`);
    expect(privacy.status).toBe(200);
    expect(await privacy.json()).toEqual({
      class: "sensitive",
      folder: null,
      type: null,
      gradeFields: ["grade"],
      quotes: [],
      quotedBy: [],
    });

    const asked = await siteCall(user, `/api/notes/${roleId}/classify`, { class: "normal", baseRev: 1 });
    expect(asked.status).toBe(409);
    const plan = Plan.assert(await asked.json());
    expect(plan.needsApproval).toBe(true);

    const tab = await online("privacy-tab", session(user));
    const pushed = tab.next((m) => m.type === "changes" && m.items.some((item) => item.noteId === roleId));

    const approved = await approve(user, { items: plan.items, challenge: plan.planHash });
    expect(approved.status).toBe(200);
    const { approvalId } = Approved.assert(await approved.json());
    const loosened = await siteCall(user, `/api/notes/${roleId}/classify`, {
      class: "normal",
      baseRev: 1,
      approvalId,
    });
    expect(loosened.status).toBe(200);
    expect(await loosened.json()).toEqual({ rev: 2 });
    await pushed;

    expect(await base.tool({ connectionId: agentId }, "get", { ids: [roleId] })).toMatchObject({
      ok: true,
      value: { notes: [{ id: roleId, class: "normal" }] },
    });

    const tightened = await siteCall(user, `/api/notes/${roleId}/classify`, {
      class: "sensitive",
      baseRev: 2,
    });
    expect(tightened.status).toBe(200);
    expect(await tightened.json()).toEqual({ rev: 3 });
    expect(await base.tool({ connectionId: agentId }, "get", { ids: [roleId] })).toMatchObject({
      ok: true,
      value: { missing: [roleId] },
    });
  });
});
