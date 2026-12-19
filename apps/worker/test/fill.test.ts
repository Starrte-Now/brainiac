// Form filling through the real Base DO and site routes in workerd, with a real Secrets Store vault key; harness.ts
// fakes only the session. An agent's fill_form answer never holds a secret's value, and the value leaves only to the
// person's own session, on the saved domain, after their passkey check for that fill when the secret is `ask`.
import { EXTENSION_ORIGIN } from "@brainiac/core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import type { TestBase } from "./harness.ts";

const SITE = "https://brainiac.test";
const PAGE = "https://campus.tum.de/apply";
// The fixture student's portal password: fictional.
const PASSWORD = "nadia-PORTAL-canary-4471";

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
  });
  const vaultKey = await mf.getSecretsStoreSecretAPI("VAULT_KEY");
  await vaultKey().create("a stage's vault key");
});
afterAll(() => mf.dispose());

async function record(name: string) {
  const namespace = await mf.getDurableObjectNamespace("BASE");
  // The stub's RPC methods are the DO's own; Miniflare's types describe only fetch.
  return namespace.get(namespace.idFromName(name)) as unknown as DurableObjectStub<TestBase>;
}

/**
 * A signed-in tab of the person's (or their browser extension, by `origin`). `proved`: their session checked a
 * passkey just now (harness.ts, `proof=1`), which the extension's requests carry too, since the cookie is the site's.
 */
function person(user: string, origin = SITE) {
  const headers = { cookie: `user=${user}`, origin, "content-type": "application/json" };
  const post = async (path: string, body: unknown, proved = false) => {
    const res = await mf.dispatchFetch(`${SITE}${path}`, {
      method: "POST",
      headers: proved ? { ...headers, cookie: `${headers.cookie}; proof=1` } : headers,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const get = async (path: string) =>
    (await (await mf.dispatchFetch(`${SITE}${path}`, { headers })).json()) as Record<string, unknown>;
  return { post, get };
}

/** A write connection for the person's own Claude, as if they granted it (grants are tested elsewhere). */
async function agentOf(base: DurableObjectStub<TestBase>) {
  const agent = await base.addConnection({ kind: "cli" });
  await base.setGrants(agent.id, { level: "write", sensitive: false, holdDays: 0 });
  return async (args: unknown): Promise<unknown> =>
    // The stub's RPC answer, as a plain object.
    JSON.parse(JSON.stringify(await base.tool({ connectionId: agent.id }, "fill_form", args)));
}

/** The id of a fill the agent's call left waiting. */
function fillOf(answer: unknown): string {
  const fill = JSON.stringify(answer).match(/"fill":"([0-9A-Z]{26})"/)?.[1];
  if (fill === undefined) throw new Error(JSON.stringify(answer));
  return fill;
}

const FIELDS = [
  { field: "Username", value: "nadia.karim" },
  { field: "Password", secret: "portal.tum" },
];

describe("form filling", () => {
  it("only the site can approve direct reads for an already sensitive connection", async () => {
    const base = await record("direct");
    const you = person("direct");
    const { id } = await base.addConnection({ kind: "cli" });
    const path = `/api/connections/${id}/directReads`;
    const read = (background = false) =>
      base.tool({ connectionId: id, background }, "get", { secrets: ["portal.tum"] });
    await you.post("/api/secrets", { name: "portal.tum", value: PASSWORD });
    expect((await you.post(path, { on: true })).status).toBe(400);
    await base.setGrants(id, { level: "read", sensitive: true, holdDays: 3 });
    const asked = await you.post(path, { on: true });
    expect(asked.status).toBe(409);
    const approve = { on: true, challenge: asked.body["challenge"] };
    expect((await person("direct", EXTENSION_ORIGIN).post(path, approve, true)).status).toBe(403);
    expect((await you.post(path, approve)).status).toBe(403);
    expect((await read()).ok).toBe(false);
    expect((await you.post(path, approve, true)).status).toBe(200);
    expect(await read()).toMatchObject({ ok: true, value: { secrets: [{ value: PASSWORD }] } });
    expect((await read(true)).ok).toBe(false);
    expect((await you.post(path, { on: false })).status).toBe(200);
    expect((await read()).ok).toBe(false);
  });

  it("an agent asks, and only the person's Fill with their passkey check puts the secret in the page", async () => {
    const base = await record("fill");
    const you = person("fill");
    expect(
      await you.post("/api/secrets", { name: "portal.tum", value: PASSWORD, domain: "campus.tum.de" }),
    ).toEqual({
      status: 200,
      body: { secret: { name: "portal.tum", domain: "campus.tum.de", policy: "ask" } },
    });
    expect(await you.get("/api/secrets")).toEqual({
      secrets: [{ name: "portal.tum", domain: "campus.tum.de", policy: "ask" }],
    });

    const fillForm = await agentOf(base);
    const asked = await fillForm({ url: PAGE, fields: FIELDS });
    expect(asked).toMatchObject({ ok: true, value: { status: "waiting" } });
    expect(JSON.stringify(asked)).not.toContain(PASSWORD);
    const fill = fillOf(asked);

    // The extension on that page sees the fill, secrets by name only.
    const listed = await you.get(`/api/fills?url=${encodeURIComponent("https://campus.tum.de/x")}`);
    expect(listed).toMatchObject({ fills: [{ id: fill, fields: FIELDS }] });
    expect(JSON.stringify(listed)).not.toContain(PASSWORD);

    // Pressing Fill on a lookalike gets nothing; on the page, it asks for the passkey, naming where it goes.
    const phish = await you.post(`/api/fills/${fill}`, { url: "https://campus.tum.de.login-check.example/" });
    expect(phish.status).toBe(400);
    expect(phish.body["error"]).toMatch(/only imitates campus\.tum\.de/);
    const ask = await you.post(`/api/fills/${fill}`, { url: PAGE });
    expect(ask).toMatchObject({ status: 409, body: { needsApproval: true, host: "campus.tum.de" } });
    const challenge = String(ask.body["challenge"]);
    // The site's passkey page signs the record's challenge for the fill it shows, from this listing, never its URL.
    expect(listed).toMatchObject({ fills: [{ id: fill, challenge }] });
    const filled = await you.post(`/api/fills/${fill}`, { url: PAGE, challenge }, true);
    expect(filled).toEqual({
      status: 200,
      body: {
        fields: [
          { field: "Username", value: "nadia.karim" },
          { field: "Password", value: PASSWORD },
        ],
      },
    });
    // Once: the check is used up, and so is the fill.
    const again = await you.post(`/api/fills/${fill}`, { url: PAGE, challenge }, true);
    expect(again.status).toBe(403);
  });

  it("a fill without a passkey check, a check for another fill, or a page on another origin, releases nothing", async () => {
    const base = await record("strangers");
    const you = person("strangers");
    await you.post("/api/secrets", { name: "portal.tum", value: PASSWORD, domain: "campus.tum.de" });
    const fillForm = await agentOf(base);
    const fill = fillOf(await fillForm({ url: PAGE, fields: FIELDS }));
    const other = fillOf(await fillForm({ url: PAGE, fields: FIELDS }));
    const { body } = await you.post(`/api/fills/${fill}`, { url: PAGE });
    const challenge = String(body["challenge"]);

    // Naming the challenge isn't the check: the session has to have made one just now.
    const unproved = await you.post(`/api/fills/${fill}`, { url: PAGE, challenge });
    expect(unproved).toMatchObject({ status: 403, body: { needsPasskey: true } });
    // The check the person made for one fill releases no other.
    const moved = await you.post(`/api/fills/${other}`, { url: PAGE, challenge }, true);
    expect(moved.status).toBe(400);
    expect(JSON.stringify([unproved, moved])).not.toContain(PASSWORD);
    // She replaces the password in another tab while the prompt is open: the check releases nothing, old or new.
    expect(
      (await you.post("/api/secrets", { name: "portal.tum", value: "a-new-fixture-password" })).status,
    ).toBe(200);
    // A new check of hers for this fill (the one above was used up on the other fill).
    const rotated = await mf.dispatchFetch(`${SITE}/api/fills/${fill}`, {
      method: "POST",
      headers: {
        cookie: "user=strangers; proof=1; check=2",
        origin: SITE,
        "content-type": "application/json",
      },
      body: JSON.stringify({ url: PAGE, challenge }),
    });
    expect(rotated.status).toBe(400);
    expect(await rotated.json()).toEqual({ error: "This fill changed since you signed. Sign again." });

    // The portal's own page can't ask the site for the values, even with the person's cookie.
    const cross = await mf.dispatchFetch(`${SITE}/api/fills/${fill}`, {
      method: "POST",
      headers: { cookie: "user=strangers", origin: "https://campus.tum.de" },
      body: JSON.stringify({ url: PAGE }),
    });
    expect(cross.status).toBe(403);
    // Both still wait for the person, listed by id.
    expect(await you.get(`/api/fills?url=${encodeURIComponent(PAGE)}`)).toMatchObject({
      fills: [fill, other].toSorted().map((id) => ({ id })),
    });
  });

  it("the browser extension presses Fill and Dismiss with the person's cookie, and reaches no other route", async () => {
    const base = await record("extension");
    const you = person("extension");
    const extension = person("extension", EXTENSION_ORIGIN);
    await you.post("/api/secrets", { name: "portal.tum", value: PASSWORD, domain: "campus.tum.de" });
    const fillForm = await agentOf(base);
    const fill = fillOf(await fillForm({ url: PAGE, fields: FIELDS }));
    const other = fillOf(await fillForm({ url: PAGE, fields: FIELDS }));

    // The ask comes back to the extension; the person checks their passkey on the site, which the session carries.
    const ask = await extension.post(`/api/fills/${fill}`, { url: PAGE });
    expect(ask).toMatchObject({ status: 409, body: { needsApproval: true, host: "campus.tum.de" } });
    const filled = await extension.post(
      `/api/fills/${fill}`,
      { url: PAGE, challenge: String(ask.body["challenge"]) },
      true,
    );
    expect(filled.body).toMatchObject({ fields: [{}, { field: "Password", value: PASSWORD }] });
    expect((await extension.post(`/api/fills/${other}/dismiss`, {})).body).toEqual({ dismissed: true });

    // Saving or forgetting a secret, or anything else that changes the record, stays on the site.
    for (const [path, body] of [
      ["/api/secrets", { name: "portal.tum", policy: "allow" }],
      ["/api/secrets", { name: "portal.tum", forget: true }],
      ["/api/emails", { email: "questions", on: false }],
      ["/api/approve", { approvalId: "x" }],
    ] as const)
      expect((await extension.post(path, body)).status, path).toBe(403);
    expect(await you.get("/api/secrets")).toEqual({
      secrets: [{ name: "portal.tum", domain: "campus.tum.de", policy: "ask" }],
    });
    // Another extension's origin is any other page's.
    const stranger = person("extension", "chrome-extension://abcdefghijklmnopabcdefghijklmnop");
    const third = fillOf(await fillForm({ url: PAGE, fields: FIELDS }));
    expect((await stranger.post(`/api/fills/${third}`, { url: PAGE })).status).toBe(403);
    expect((await stranger.post(`/api/fills/${third}/dismiss`, {})).status).toBe(403);
  });

  it("making a secret fill without asking takes a passkey check; then Fill needs none, and dismiss turns one down", async () => {
    const base = await record("allow");
    const you = person("allow");
    await you.post("/api/secrets", { name: "portal.tum", value: PASSWORD, domain: "campus.tum.de" });
    const loosen = await you.post("/api/secrets", { name: "portal.tum", policy: "allow" });
    expect(loosen).toMatchObject({ status: 409, body: { needsApproval: true } });
    const allowed = await you.post(
      "/api/secrets",
      { name: "portal.tum", policy: "allow", challenge: String(loosen.body["challenge"]) },
      true,
    );
    expect(allowed.body).toEqual({
      secret: { name: "portal.tum", domain: "campus.tum.de", policy: "allow" },
    });

    const fillForm = await agentOf(base);
    const fill = fillOf(await fillForm({ url: PAGE, fields: FIELDS }));
    expect((await you.post(`/api/fills/${fill}`, { url: PAGE })).body).toMatchObject({
      fields: [{}, { field: "Password", value: PASSWORD }],
    });

    const other = fillOf(await fillForm({ url: PAGE, fields: FIELDS }));
    expect((await you.post(`/api/fills/${other}/dismiss`, {})).body).toEqual({ dismissed: true });
    expect(await you.get(`/api/fills?url=${encodeURIComponent(PAGE)}`)).toEqual({ fills: [] });
    expect((await you.post("/api/secrets", { name: "portal.tum", forget: true })).body).toEqual({
      forgot: true,
    });
    expect(await you.get("/api/secrets")).toEqual({ secrets: [] });
  });
});
