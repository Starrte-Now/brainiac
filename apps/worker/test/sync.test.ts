// Sync clients talking to the real Base DO over WebSockets in workerd, through the real /sync, /cli/login and
// /cli/logout routes (harness.ts fakes only the session and the registry).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { tokenBase } from "@brainiac/base";
import type { Answer } from "@brainiac/base";
import type { PlanItem, ServerMessage } from "@brainiac/core";
import { emptyState, SyncClient } from "@brainiac/sync";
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
    // An upload seals its bytes into R2 under the record's data key.
    r2Buckets: ["BLOBS"],
    secretsStoreSecrets: { VAULT_KEY: { store_id: "test", secret_name: "vault_key" } },
    queueProducers: { JOBS: { queueName: "jobs" } },
    queueConsumers: { jobs: { maxBatchTimeout: 0 } },
  });
  const vaultKey = await mf.getSecretsStoreSecretAPI("VAULT_KEY");
  await vaultKey().create("a stage's vault key");
});
afterAll(() => mf.dispose());

const ORIGIN = "http://brainiac.test";
/** A tab signed in as the person whose record is `user` (harness.ts fakes the session and registry, nothing else). */
const session = (user = "sync") => ({ cookie: `user=${user}`, origin: ORIGIN });
/** A laptop with a CLI token. */
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** Asks `/sync` for a socket, as the real route sees it. */
const upgrade = (headers: Record<string, string>) =>
  mf.dispatchFetch(`${ORIGIN}/sync`, { headers: { upgrade: "websocket", ...headers } });

/**
 * A sync client on its own socket, with a way to wait for a message it has handled. `auth` is a session (`session`)
 * or a CLI token (`bearer`). `state` is what an app restarting loads from its store.
 */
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
  /** Every message the socket was sent, as sent. */
  const received: Array<string> = [];
  ws.addEventListener("message", (event) => {
    received.push(String(event.data));
    const message: ServerMessage = JSON.parse(String(event.data));
    client.receive(message);
    for (const [i, [matches, resolve]] of waiting.entries()) {
      if (matches(message)) {
        waiting.splice(i, 1);
        resolve(message);
      }
    }
  });
  /** Resolves with the next message matching `matches`. Call it before the action that causes it. */
  const next = (matches: (m: ServerMessage) => boolean) =>
    new Promise<ServerMessage>((resolve) => void waiting.push([matches, resolve]));
  return { client, ws, next, received };
}

/** The record of the person `user`; most sockets here reach the one of "sync". */
async function record(user = "sync") {
  const namespace = await mf.getDurableObjectNamespace("BASE");
  // The stub's RPC methods are the DO's own; Miniflare's types describe only fetch.
  return namespace.get(namespace.idFromName(user)) as unknown as DurableObjectStub<TestBase>;
}

/** A new CLI connection on `base` at `level` (only tightening, which needs no passkey) and its token. */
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

/** The app starts again from the state it stored, on a new socket, and resends what has no answer. */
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

    // The phone edits; the laptop sees it.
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
    // An old laptop interprets omissions as ordinary deletes, leaving recoverable history.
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
    // A new connection starts at the floor: no sensitive scope.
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

    // A new sensitive note reaches the person's tab; the agent's socket hears only that it isn't there.
    const SCORE = "01M6ADBH80DEGPEVAAVR2625V1";
    // Unverified, so it lands without the person's passkey (approvals.test.ts covers those).
    const score = readFileSync(join(import.meta.dirname, "../../../fixtures/nadia", IELTS), "utf8")
      .replace("26GB001234KARN001A", "CANARY-TRF-7Q3X")
      .replace(/^verified:.*\n/m, "");
    const toAgent = agent.next((m) => m.type === "changes");
    const toTab = tab.next((m) => m.type === "changes");
    await base.mutate({ op: "create", path: IELTS, raw: score, class: "sensitive" }, { actor: "human" });
    expect(await toAgent).toMatchObject({ items: [{ noteId: SCORE, deleted: true }] });
    await toTab;
    expect(tab.client.state.remote.get(SCORE)?.raw).toContain("CANARY-TRF-7Q3X");

    // The application turns sensitive: the agent's copy is dropped, the person's keeps it with its new class.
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

    // Nor does a snapshot bring either back.
    const later = await device("agent-later", as);
    const synced = later.next((m) => m.type === "snapshot");
    later.client.connect();
    await synced;
    expect([...later.client.state.remote.keys()]).toEqual([]);
    for (const text of [...agent.received, ...later.received]) {
      expect(text).not.toContain("CANARY");
      expect(text).not.toContain(IELTS);
    }

    // Its grants change: its open sockets close, so their clients say hello again under what it may read now.
    const closedBy = (d: Awaited<ReturnType<typeof device>>) =>
      new Promise<number>((resolve) => {
        d.ws.addEventListener("close", (e) => resolve(e.code));
      });
    const resynced = [agent, later].map(closedBy);
    expect(await base.restrict(id, { holdDays: 10 })).toHaveProperty("connection");
    expect(await Promise.all(resynced)).toEqual([4002, 4002]);
    // Disconnected: its open socket closes at once, and it can't open another.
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
      // Two edits are answered, the process dies handling the third, and the last two never arrive.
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

describe("reaching a record: /sync, brainiac login and logout", () => {
  it("a token opens a socket only on its own record, and nothing else opens one", async () => {
    const { token } = await cliToken(await record("tenant-a"));
    await cliToken(await record("tenant-b"));
    expect(await opens(bearer(token))).toBe(101);
    // Cross-tenant: A's secret under B's id is routed to B, which has no such token.
    // The secret is base64url, so it may hold `_` itself: cut after the id, not at the last underscore.
    const secret = token.slice(`brn_${await idOf("tenant-a")}_`.length);
    expect(await opens(bearer(`brn_${await idOf("tenant-b")}_${secret}`))).toBe(401);
    // Ids that name no record of this namespace, and things that aren't tokens at all.
    for (const other of [`brn_${"0".repeat(64)}_${secret}`, `brn_ab_${secret}`, "brainiac"])
      expect(await opens(bearer(other)), other).toBe(401);
    // Nobody signed in; a signed-in browser on another origin of the site; a client naming its own actor.
    expect(await opens({})).toBe(401);
    expect(await opens({ ...session(), origin: "http://usercontent.brainiac.test" })).toBe(403);
    expect(await opens({ "x-brainiac-actor": "human" })).toBe(401);
  });

  it("a read connection's edits are refused once each, even when its client claims to be the person", async () => {
    const base = await record("levels-read");
    await base.mutate({ op: "create", path: TUM, raw, class: "normal" }, { actor: "human" });
    const { token } = await cliToken(base, "read");
    const laptop = await online("read-laptop", { ...bearer(token), "x-brainiac-actor": "human" });
    expect(laptop.client.state.remote.has(ID)).toBe(true);

    const answered = laptop.next((m) => m.type === "result");
    laptop.client.edit(ID, set(laptop.client.working(ID) ?? "", "r1", "x"));
    expect(await answered).toMatchObject({ ok: false, error: "This connection can only read." });
    // Answered, so never resent: the edit waits as blocked with the reason, and the record is unchanged.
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
    // Through Brainiac's tools a propose connection's every change waits for the person (connections.test.ts).
    expect(await answered).toMatchObject({ ok: true, rev: 2 });
    expect(await base.rev(role.noteId)).toBe(2);
  });

  it("brainiac login: the signed-in person confirms, and the token reaches only the CLI on this machine", async () => {
    const state = "s".repeat(32);
    const query = `?port=49152&state=${state}&device=Ada%27s%20laptop`;
    const login = (
      search: string,
      init: { method?: string; body?: string; headers?: Record<string, string> } = {},
    ) => mf.dispatchFetch(`${ORIGIN}/cli/login${search}`, { redirect: "manual", ...init });

    // Nobody signed in: off to sign in, and back here after.
    const away = await login(query);
    expect(away.status).toBe(303);
    expect(new URL(away.headers.get("location") ?? "").searchParams.get("next")).toBe(`/cli/login${query}`);
    // Not a link brainiac login made: a privileged or impossible port, a missing or short state.
    const bad = [`?port=80&state=${state}`, `?port=70000&state=${state}`, `?port=4915.2&state=${state}`];
    for (const search of [...bad, "?port=49152&state=short", "?port=49152"])
      expect((await login(search, { headers: session("login") })).status, search).toBe(400);

    const page = await login(query, { headers: session("login") });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Ada&#39;s laptop");

    // The confirm is a POST from the site's own page; from anywhere else, it makes nothing.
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

  it("brainiac logout ends its connection: its open socket closes, and the token works nowhere", async () => {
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

/**
 * The site's approval route as a tab of `user` posts to it. `proved`: their session checked a passkey just now for
 * the change `challenge` names (harness.ts, `proof=1`), which is what approving takes.
 */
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
    // Blocked with the plan to approve: the verified score, before and after.
    const plan = tab.client.state.blocked.get(id)?.at(-1)?.needsApproval;
    if (!plan || first.type !== "result") throw new Error("not blocked for approval");
    expect(plan.items.map((item) => item.patch.fields["overall"])).toEqual([{ before: 8, after: 8.5 }]);
    expect(await base.rev(id)).toBe(1);

    // A session that hasn't checked a passkey just now approves nothing: the page asks for one.
    const unproved = await approve("approve", { items: plan.items, challenge: plan.planHash }, false);
    expect(unproved.status).toBe(403);
    expect(await unproved.json()).toMatchObject({ needsPasskey: true });
    const landed = tab.next((m) => m.type === "result" && m.ok);
    const approved = await approve("approve", { items: plan.items, challenge: plan.planHash });
    const { approvalId } = (await approved.json()) as { approvalId: string };
    expect(approved.status).toBe(200);

    // The record tells every socket, so the tab resends before its own approval answer is back: once.
    const result = await landed;
    expect(tab.client.approved(id, plan.planHash, approvalId)).toBe(false);
    const sent = tab.received.map((text): ServerMessage => JSON.parse(text));
    expect(sent.filter((m) => m.type === "approved")).toEqual([
      { type: "approved", approvals: [{ planHash: plan.planHash, approvalId }] },
    ]);
    expect(result.type === "result" && result.clientSeq).toBeGreaterThan(first.clientSeq);
    expect(result.type === "result" && result.changeId).not.toBe(first.changeId);
    expect(result).toMatchObject({ ok: true, rev: 2 });
    expect(tab.client.state.blocked.get(id)).toBeUndefined();
    expect(await base.rev(id)).toBe(2);

    // Used up: the plan can't be approved again.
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
    // A body that names a proof of its own approves nothing: the check is the session's, never the request's.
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
    // A check made for this plan approves no other items: the record hashes what it's sent.
    const tampered = structuredClone(plan.items).map((item) => ({
      ...item,
      patch: { ...item.patch, fields: { overall: { before: 8, after: 9 } } },
    }));
    const swapped = await approve("approve-own", { items: tampered, challenge: plan.planHash });
    expect(swapped.status).toBe(403);
    // Nor is this plan approved in another person's record, which has no such note at that revision.
    const elsewhere = await approve("approve-other", { items: plan.items, challenge: plan.planHash });
    expect(elsewhere.status).toBe(403);
    expect(await base.rev(id)).toBe(1);
    expect((await approve("approve-own", { items: [] })).status).toBe(400);
    // A tab from before approvals named their plan is told to reload, not sent round the passkey prompt forever.
    expect(await (await approve("approve-own", { items: plan.items })).json()).toEqual({
      error: "Reload Brainiac, then approve this again.",
    });
  });

  it("lands a laptop's blocked edit from the laptop once the person approves its plan on the site", async () => {
    const base = await record("approve-laptop");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const { token } = await cliToken(base);
    const laptop = await online("approve-laptop-daemon", bearer(token));
    const refused = laptop.next((m) => m.type === "result");
    laptop.client.edit(id, ielts.replace("overall: 8.0", "overall: 8.5"));
    const first = await refused;
    const plan = laptop.client.state.blocked.get(id)?.at(-1)?.needsApproval;
    if (!plan || first.type !== "result") throw new Error("not blocked for approval");

    // The site lists the laptop's plan as the record keeps it; a tab never held this edit.
    const listed = (await (await waitingOn("approve-laptop")).json()) as { approvals: Array<Waiting> };
    const [waiting] = listed.approvals;
    expect(listed.approvals).toHaveLength(1);
    expect(waiting).toMatchObject({
      planHash: plan.planHash,
      from: "Brainiac CLI",
      by: "laptop",
      stale: false,
    });
    expect(waiting?.items).toEqual(plan.items);

    // Naming the waiting plan isn't approving it: without a passkey check just now it stays waiting.
    const named = { approvalId: waiting?.approvalId, challenge: waiting?.planHash };
    expect((await approve("approve-laptop", named, false)).status).toBe(403);
    const landed = laptop.next((m) => m.type === "result" && m.ok);
    // A check made for another plan's hash doesn't approve this one.
    expect((await approve("approve-laptop", { ...named, challenge: "0".repeat(64) })).status).toBe(403);
    const approved = await approve("approve-laptop", named);
    expect(approved.status).toBe(200);
    // The record tells the laptop, which sends the edit again on its own, under a new changeId.
    expect(await landed).toMatchObject({ ok: true, rev: 2 });
    expect(laptop.client.state.blocked.get(id)).toBeUndefined();
    expect(await base.noteRaw(id)).toContain("overall: 8.5");
    const resent = laptop.received
      .map((text): ServerMessage => JSON.parse(text))
      .find((m) => m.type === "result" && m.ok);
    expect(resent?.type === "result" && resent.changeId).not.toBe(first.changeId);
    expect(
      ((await (await waitingOn("approve-laptop")).json()) as { approvals: Array<Waiting> }).approvals,
    ).toEqual([]);
  });

  it("gives an agent's held change a link; approving there lets its retry with approval_id land it", async () => {
    const base = await record("approve-agent");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const { id: connectionId, token } = await cliToken(base);
    await base.setGrants(connectionId, { level: "write", sensitive: false, holdDays: 0 });
    const call = { id, rev: 1, set: { overall: 8.5 } };
    const tool = async (args: object) => {
      // As the DO types it: the stub's RPC types drop an answer whose fields hold `unknown` values.
      const answer = (await base.tool({ connectionId, origin: ORIGIN }, "update", args)) as Answer;
      if (!answer.ok) throw new Error(answer.error);
      return answer.value as Record<string, unknown>;
    };
    const held = await tool(call);
    expect(held).toMatchObject({ status: "needsApproval" });
    const approvalId = String(held["approval_id"]);
    expect(held["link"]).toBe(`${ORIGIN}/approvals/${approvalId}`);
    // Before the person approves, the id lets nothing through: the same plan, the same id, nothing changed.
    expect(await tool({ ...call, approval_id: approvalId })).toMatchObject({
      status: "needsApproval",
      approval_id: approvalId,
    });
    expect(await base.rev(id)).toBe(1);

    // The agent's own token can't reach the site's approval routes.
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

    // The link's page asks for its plan by id, as the record keeps it.
    const [waiting] = (
      (await (await waitingOn("approve-agent", approvalId)).json()) as { approvals: Array<Waiting> }
    ).approvals;
    expect(waiting).toMatchObject({ approvalId, planHash: held["planHash"] });
    expect(waiting?.items.map((item) => item.patch.fields["overall"])).toEqual([{ before: 8, after: 8.5 }]);
    expect((await approve("approve-agent", { approvalId, challenge: waiting?.planHash })).status).toBe(200);

    expect(await tool({ ...call, approval_id: approvalId })).toMatchObject({ status: "applied", rev: 2 });
    expect(await base.noteRaw(id)).toContain("overall: 8.5");
    // Used up: citing it again lets no other change through.
    expect(await tool({ ...call, rev: 2, set: { overall: 9 }, approval_id: approvalId })).toMatchObject({
      status: "needsApproval",
    });
  });

  it("forgets a plan the person turns down, so the agent has to ask again", async () => {
    const base = await record("approve-decline");
    const [id = ""] = await base.seed([{ path: IELTS, raw: ielts, class: "normal" }]);
    const { id: connectionId } = await cliToken(base);
    await base.setGrants(connectionId, { level: "write", sensitive: false, holdDays: 0 });
    const answer = (await base.tool({ connectionId }, "update", {
      id,
      rev: 1,
      set: { overall: 6 },
    })) as Answer;
    const approvalId = answer.ok ? String((answer.value as Record<string, unknown>)["approval_id"]) : "";
    const decline = () =>
      mf.dispatchFetch(`${ORIGIN}/api/approvals/decline`, {
        method: "POST",
        headers: { ...session("approve-decline"), "content-type": "application/json" },
        body: JSON.stringify({ approvalId }),
      });
    expect((await decline()).status).toBe(200);
    expect((await decline()).status).toBe(404);
    expect(
      ((await (await waitingOn("approve-decline")).json()) as { approvals: Array<Waiting> }).approvals,
    ).toEqual([]);
    expect(await base.rev(id)).toBe(1);
  });
});

/** The site's own calls, as the person `user`'s tab makes them. */
const siteCall = (user: string, path: string, body?: unknown) =>
  mf.dispatchFetch(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...session(user), "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });

interface Listed {
  readonly proposals: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly by: string;
    readonly autoApplyAt: number | null;
    readonly items: ReadonlyArray<{
      readonly noteId: string;
      readonly path: string;
      readonly baseRev: number;
    }>;
  }>;
}
const listed = async (user: string) => (await (await siteCall(user, "/api/proposals")).json()) as Listed;

describe("deciding proposals on the site", () => {
  it("a GitHub project accepted on one tab reaches every device, and leaves every tab's list", async () => {
    const user = "proposals";
    const base = await record(user);
    const laptop = await online("proposals-laptop", session(user));
    const phone = await online("proposals-phone", session(user));
    const agent = await online("proposals-agent", bearer((await cliToken(base)).token));

    // A repo the person picked on GitHub (the fixture student's, fictional) arrives as a proposal.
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

    // Accepted on the laptop: the note reaches every device, and the phone's list hears it is gone.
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
    // Decided once: deciding it again is refused, and an agent's socket never hears about proposals.
    expect((await siteCall(user, `/api/proposals/${proposal?.id}`, { decision: "reject" })).status).toBe(400);
    expect(agent.received.some((text) => JSON.parse(text).type === "proposals")).toBe(false);
  });

  it("a file changing tells the person's open tabs to read their file list again, and never an agent's", async () => {
    const user = "files-notice";
    const base = await record(user);
    const tab = await online("files-tab", session(user));
    const agent = await online("files-agent", bearer((await cliToken(base)).token));
    const told = tab.next((m) => m.type === "files");
    // The fixture student's transcript, as a file a job will check.
    await base.upload(
      new TextEncoder().encode("Northvale University\nCGPA 3.82\n"),
      { mime: "text/plain" },
      {
        actor: "human",
      },
    );
    await told;
    expect(agent.received.some((text) => JSON.parse(text).type === "files")).toBe(false);
  });

  it("a connection coming, or what one may see changing, tells the person's open tabs, whose file pages show it", async () => {
    const user = "access-notice";
    const base = await record(user);
    const tab = await online("access-tab", session(user));
    // Nothing else on this record writes, so each notice is the one the step sent.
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
    const ops = [{ op: "set", path: ["overall"], value: 8.5 }] as const;
    const made = await base.mutate(
      { op: "patch", noteId: id, baseRev: 1, ops },
      { actor: `connection:${connectionId}`, connectionId },
    );
    expect(made.status).toBe("proposed");
    const [proposal] = (await listed(user)).proposals;
    expect(proposal).toMatchObject({ by: "Brainiac CLI", items: [{ noteId: id, baseRev: 1 }] });

    const path = `/api/proposals/${proposal?.id}`;
    const asked = await siteCall(user, path, { decision: "accept" });
    expect(asked.status).toBe(409);
    const plan = (await asked.json()) as { needsApproval: true; planHash: string; items: Array<unknown> };
    expect(plan.needsApproval).toBe(true);
    expect(await base.rev(id)).toBe(1);

    const approved = await approve(user, { items: plan.items, challenge: plan.planHash });
    const { approvalId } = (await approved.json()) as { approvalId: string };
    expect(approved.status).toBe(200);
    expect(await (await siteCall(user, path, { decision: "accept", approvalId })).json()).toEqual({
      status: "applied",
    });
    expect(await base.rev(id)).toBe(2);
    expect(await listed(user)).toEqual({ proposals: [] });
  });

  it("only the person's own origin decides, signed in", async () => {
    const stranger = await mf.dispatchFetch(`${ORIGIN}/api/proposals`);
    expect(stranger.status).toBe(401);
    const forged = await mf.dispatchFetch(`${ORIGIN}/api/proposals/01M6AM78G0STS7TB29G7A10DCY`, {
      method: "POST",
      headers: { cookie: "user=proposals", origin: "https://usercontent.brainiac.test" },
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
    // An agent's or laptop's token is not the person's session.
    const { token } = await cliToken(base);
    const agent = await mf.dispatchFetch(`${ORIGIN}/api/emails`, { headers: bearer(token) });
    expect(agent.status).toBe(401);
  });
});

/** A plan waiting for the person, as `GET /api/approvals` lists it. */
interface Waiting {
  readonly approvalId: string;
  readonly planHash: string;
  readonly items: Array<PlanItem>;
  readonly from: string;
  readonly stale: boolean;
}

/** The plans waiting in `user`'s record, as their tab loads them. */
const waitingOn = (user: string, id?: string) =>
  mf.dispatchFetch(`${ORIGIN}/api/approvals${id === undefined ? "" : `?id=${id}`}`, {
    headers: session(user),
  });

/** How many times a device's socket was told the manifest changed. */
const heard = (d: { received: Array<string> }) =>
  d.received.filter((text) => JSON.parse(text).type === "manifest").length;

describe("the manifest", () => {
  it("a type organize adds reaches every open tab and laptop live, and nothing else carries the manifest", async () => {
    const user = "manifest";
    const base = await record(user);
    const tab = await online("manifest-tab", session(user));
    const laptop = await online("manifest-laptop", bearer((await cliToken(base)).token));
    const agent = await base.addConnection({ kind: "cli" });
    await base.setGrants(agent.id, { level: "write", sensitive: false, holdDays: 0 });

    // An ordinary edit reaches the laptop with no word of the manifest.
    const pushed = laptop.next((m) => m.type === "changes" && m.items.length > 0);
    tab.client.create(ID, TUM, raw, "normal");
    await pushed;
    expect([heard(tab), heard(laptop)]).toEqual([0, 0]);

    // An agent's organize run adds Trip from the catalog, signed by the person.
    const args = { types: [{ name: "Trip", base: 0, catalog: "trip@2" }] };
    const planned = (await base.tool({ connectionId: agent.id }, "organize", args)) as Answer;
    if (!planned.ok) throw new Error(planned.error);
    const { items } = planned.value as { items: Array<PlanItem> };
    const told = [tab, laptop].map((d) => d.next((m) => m.type === "manifest"));
    const approval_id = await base.sign(items);
    const done = (await base.tool({ connectionId: agent.id }, "organize", {
      ...args,
      approval_id,
    })) as Answer;
    expect(done).toMatchObject({ ok: true, value: { status: "applied" } });
    await Promise.all(told);

    // The tab asks again over HTTP; the laptop says hello again on the same socket, as the daemon does.
    const schema = (await (await siteCall(user, "/api/schema")).json()) as { manifest: { types: object } };
    expect(Object.keys(schema.manifest.types)).toContain("Trip");
    const welcomed = laptop.next((m) => m.type === "welcome");
    laptop.client.connect();
    expect(await welcomed).toMatchObject({ manifest: expect.stringContaining("Trip:") });
    // Once per change, and only as that word: no socket was sent the manifest's text unasked.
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

    // Created with a grade field, it starts sensitive and hidden from a default connection.
    expect(await base.tool({ connectionId: agentId }, "get", { ids: [roleId] })).toMatchObject({
      ok: true,
      value: { missing: [roleId] },
    });

    // Unauthenticated requests are refused.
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

    // Loosening returns 409 needsApproval until signed with a passkey.
    const asked = await siteCall(user, `/api/notes/${roleId}/classify`, { class: "normal", baseRev: 1 });
    expect(asked.status).toBe(409);
    const plan = (await asked.json()) as { needsApproval: true; planHash: string; items: Array<PlanItem> };
    expect(plan.needsApproval).toBe(true);

    const tab = await online("privacy-tab", session(user));
    const pushed = tab.next((m) => m.type === "changes" && m.items.some((item) => item.noteId === roleId));

    const approved = await approve(user, { items: plan.items, challenge: plan.planHash });
    expect(approved.status).toBe(200);
    const { approvalId } = (await approved.json()) as { approvalId: string };
    const loosened = await siteCall(user, `/api/notes/${roleId}/classify`, {
      class: "normal",
      baseRev: 1,
      approvalId,
    });
    expect(loosened.status).toBe(200);
    expect(await loosened.json()).toEqual({ rev: 2 });
    await pushed;

    // Default connection can now read the loosened Role.
    expect(await base.tool({ connectionId: agentId }, "get", { ids: [roleId] })).toMatchObject({
      ok: true,
      value: { notes: [{ id: roleId, class: "normal" }] },
    });

    // Making it sensitive again needs no passkey and hides it from the default connection at once.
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
