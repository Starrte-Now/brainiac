import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { ulid } from "@kipi/core";
import { type } from "arktype";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import type { Base } from "../src/base.ts";
import { servePostgres } from "../standalone/postgres.ts";

// The whole server, on a real Postgres, as several people: what a role lets through is decided in three places (the
// list of members, the routes, the record), and only all of them together say whether it holds.

const SITE = "https://kipi.test";
const TOKEN = "a-dev-token-for-this-test-only";
const MIGRATIONS = join(import.meta.dirname, "../../../infra/migrations");

const db = new PGlite();
const postgres = servePostgres(db);
let mf: Miniflare;

beforeAll(async () => {
  for (const file of readdirSync(MIGRATIONS).toSorted())
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  await new Promise<void>((resolve) => void postgres.listen(0, "127.0.0.1", resolve));
  const address = postgres.address();
  if (!address || typeof address === "string") throw new Error("Postgres is not listening on TCP");
  mf = new Miniflare({
    modules: [
      {
        type: "ESModule",
        path: "index.js",
        contents: await bundleWorker(join(import.meta.dirname, "../src/index.ts")),
      },
    ],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "Base", useSQLite: true } },
    r2Buckets: ["BLOBS"],
    secretsStoreSecrets: { VAULT_KEY: { store_id: "test", secret_name: "vault_key" } },
    queueProducers: { JOBS: { queueName: "jobs" } },
    queueConsumers: { jobs: { maxBatchTimeout: 0 } },
    hyperdrives: { HYPERDRIVE: `postgres://postgres:postgres@127.0.0.1:${address.port}/postgres` },
    bindings: {
      // The one stage whose jobs run without Workers AI.
      STAGE: "standalone",
      SIGNING_SECRET: "a-signing-secret-that-is-long-enough",
      DEV_SIGN_IN_TOKEN: TOKEN,
      USERCONTENT_ORIGIN: "https://usercontent.kipi.test",
    },
  });
  await (await mf.getSecretsStoreSecretAPI("VAULT_KEY"))().create("a".repeat(43));
}, 60_000);
afterAll(async () => {
  await mf.dispose();
  postgres.close();
  await db.close();
});

const Reply = type({ "[string]": "unknown" });
const Challenge = type({ needsApproval: "true", challenge: "string" });
const View = type({
  role: "string",
  members: type({
    id: "string",
    role: "string",
    "name?": "string",
    "email?": "string",
    "account?": "string",
  }).array(),
  invites: type({ id: "string", email: "string" }).array(),
});
const Notes = type({ notes: type({ id: "string", path: "string", rev: "number", raw: "string" }).array() });

async function person(tag: string) {
  const signIn = await mf.dispatchFetch(`${SITE}/dev/sign-in?as=${tag}`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  const cookie = signIn.headers.get("set-cookie")?.split(";")[0] ?? "";
  const call = async (path: string, body?: object, origin = SITE) => {
    const res = await mf.dispatchFetch(`${SITE}${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, ...(body && { origin, "content-type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    return { status: res.status, body: Reply.assert(text === "" ? {} : JSON.parse(text)) };
  };
  /** Sends a change that needs a passkey, has it checked, and sends it again. */
  const signed = async (company: string, path: string, body: object) => {
    const asked = await call(path, body);
    expect(asked.status, JSON.stringify(asked.body)).toBe(409);
    const { challenge } = Challenge.assert(asked.body);
    await call("/dev/passkey", { action: `${company}:${challenge}` }).catch(() => undefined);
    return { challenge, answer: await call(path, { ...body, challenge }) };
  };
  const upload = async (path: string, name: string, text: string) => {
    const res = await mf.dispatchFetch(`${SITE}${path}`, {
      method: "POST",
      headers: { cookie, origin: SITE, "content-type": "text/plain", "x-file-name": name },
      body: text,
    });
    return { status: res.status, body: Reply.assert(await res.json()) };
  };
  return { upload, tag, email: `nadia.karim+${tag}@example.edu`, cookie, call, signed };
}
type Person = Awaited<ReturnType<typeof person>>;

async function start(owner: Person, name = "Acme Robotics") {
  const { status, body } = await owner.call("/api/companies", {
    name,
    you: { name: "Priya Nair", email: "priya@acme.example" },
  });
  expect(status, JSON.stringify(body)).toBe(200);
  return String(body["id"]);
}

async function bring(owner: Person, company: string, who: Person, role: string, name: string) {
  const { answer } = await owner.signed(company, `/api/companies/${company}/invites`, {
    email: `${who.tag}@acme.example`,
    role,
  });
  const token = String(answer.body["link"]).split("#")[1];
  const joined = await who.call("/api/companies/join", {
    token,
    you: { name, email: `${who.tag}@acme.example` },
  });
  expect(joined, JSON.stringify(joined)).toMatchObject({ status: 200, body: { id: company } });
}

const viewOf = async (who: Person, company: string) =>
  View.assert((await who.call(`/api/companies/${company}`)).body);
const notesOf = async (who: Person, company: string) =>
  Notes.assert((await who.call(`/api/companies/${company}/record/notes`)).body).notes;

const own = async (who: Person) => Notes.assert((await who.call("/api/notes")).body).notes;

async function agentOf(who: Person, query: string) {
  const res = await mf.dispatchFetch(`${SITE}/dev/token?as=${who.tag}&${query}`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  const { access_token: token } = Reply.assert(await res.json());
  /** With `inChat`, a call from a client on the newest protocol that can ask in the chat, and what it adds to it. */
  return async (name: string, args: object, inChat?: object) => {
    const version = "2026-07-28";
    const _meta = {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
      "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {}, url: {} } },
    };
    const answer = await mf.dispatchFetch(`${SITE}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${String(token)}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(inChat && { "mcp-protocol-version": version, "mcp-method": "tools/call", "mcp-name": name }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args, ...(inChat && { _meta, ...inChat }) },
      }),
    });
    return (await answer.text()).replaceAll(String.raw`\"`, '"');
  };
}

describe("companies", () => {
  it("belongs to the people in it: nobody else reads it, finds it or changes it", async () => {
    const [priya, mallory] = [await person("owner-1"), await person("stranger-1")];
    const company = await start(priya);
    expect((await notesOf(priya, company)).map((note) => note.path).toSorted()).toEqual([
      "company/profile.md",
      "settings/agents.md",
      "team/priya-nair.md",
    ]);
    const missing = await mallory.call("/api/companies/nope");
    expect(missing.status).toBe(404);
    for (const path of ["", "/record/notes", "/record/schema", "/record/proposals"])
      expect(await mallory.call(`/api/companies/${company}${path}`)).toEqual(missing);
    for (const path of ["/notes", "/invites", "/me", "/leave"])
      expect((await mallory.call(`/api/companies/${company}${path}`, {})).status).toBe(404);
    expect((await mallory.call("/api/companies")).body).toEqual({ companies: [], invites: [] });
    const elsewhere = await priya.call(`/api/companies/${company}/leave`, {}, "https://evil.example");
    expect(elsewhere.status).toBe(403);
  });

  it("is never started or read by a tab that was opened for someone else", async () => {
    const { cookie } = await person("switched");
    for (const [method, body] of [
      ["GET", undefined],
      ["POST", JSON.stringify({ name: "Acme Robotics" })],
    ] as const) {
      const { status } = await mf.dispatchFetch(`${SITE}/api/companies`, {
        method,
        headers: {
          cookie,
          origin: SITE,
          "content-type": "application/json",
          "x-kipi-user": "someone-before",
        },
        ...(body && { body }),
      });
      expect(status).toBe(403);
    }
  });

  it("takes an owner's passkey to invite, for that address and role, once", async () => {
    const [priya, nadia] = [await person("owner-2"), await person("nadia-2")];
    const company = await start(priya);
    const path = `/api/companies/${company}/invites`;
    const asked = { email: nadia.email, role: "viewer" };
    const { challenge } = Challenge.assert((await priya.call(path, asked)).body);
    expect((await priya.call(path, { ...asked, challenge })).status).toBe(403);
    // A check made in her own record, for the same words, isn't one for the company.
    await priya.call("/dev/passkey", { action: challenge });
    expect((await priya.call(path, { ...asked, challenge })).status).toBe(403);
    await priya.call("/dev/passkey", { action: `${company}:${challenge}` });
    const raised = await priya.call(path, { ...asked, role: "owner", challenge });
    expect(raised.body["needsApproval"]).toBe(true);
    const sent = await priya.call(path, { ...asked, challenge });
    expect(sent.body).toMatchObject({ mailed: false, link: expect.stringContaining("/join#") });
    expect((await priya.call(path, { ...asked, challenge })).status).toBe(403);

    const { invites } = (await nadia.call("/api/companies")).body;
    expect(invites).toMatchObject([{ company: "Acme Robotics", role: "viewer" }]);
    const invite = type({ id: "string" }).array().assert(invites)[0]?.id;
    const you = { name: "Nadia Karim" };
    expect((await priya.call("/api/companies/join", { invite, you })).status).toBe(404);
    expect((await nadia.call("/api/companies/join", { invite, you })).body).toEqual({ id: company });
    expect((await viewOf(nadia, company)).role).toBe("viewer");
  });

  it("holds each member to their role, on the site and through their agent", async () => {
    const [priya, nadia, lena] = [await person("owner-3"), await person("nadia-3"), await person("lena-3")];
    const company = await start(priya);
    await bring(priya, company, nadia, "editor", "Nadia Karim");
    await bring(priya, company, lena, "viewer", "Lena Ortiz");
    const at = `/api/companies/${company}`;
    const add = (who: Person, kind: string, title: string, fields: object) =>
      who.call(`${at}/notes`, { type: kind, title, fields });
    const project = { status: "active", summary: "Pick soft fruit" };
    expect((await add(nadia, "Project", "Gripper v2", project)).status).toBe(200);
    expect((await add(lena, "Project", "Mine", project)).status).toBe(403);
    expect((await add(nadia, "Goal", "Three pilots", { status: "active" })).body).toEqual({ proposed: true });
    const round = { status: "raising", amount: "EUR 250,000" };
    expect((await add(priya, "Funding", "Seed round", round)).status).toBe(200);

    const paths = async (who: Person) => (await notesOf(who, company)).map((note) => note.path);
    expect(await paths(priya)).toContain("finance/seed-round.md");
    for (const who of [nadia, lena]) {
      expect(await paths(who)).toContain("projects/gripper-v2.md");
      expect(await paths(who)).not.toContain("finance/seed-round.md");
      for (const path of ["approvals", "files", "deleted"])
        expect((await who.call(`${at}/record/${path}`)).status).toBe(403);
      expect((await who.call(`${at}/invites`, { email: "x@y.example", role: "owner" })).status).toBe(403);
    }
    // Never a way to the rest of a record's own API, an owner's included.
    for (const path of ["emails", "secrets", "selection", "session", "onboarding"])
      expect((await priya.call(`${at}/record/${path}`)).status).toBe(404);

    const gripper = (await notesOf(lena, company)).find((note) => note.path === "projects/gripper-v2.md");
    const edit = { raw: gripper?.raw.replace("soft fruit", "tomatoes"), baseRev: gripper?.rev };
    expect((await lena.call(`${at}/record/notes/${gripper?.id}`, edit)).status).toBe(403);
    expect((await nadia.call(`${at}/record/notes/${gripper?.id}`, edit)).status).toBe(200);

    const proposals = (await priya.call(`${at}/record/proposals`)).body["proposals"];
    const [goal] = type({ id: "string", by: "string" }).array().assert(proposals);
    expect(goal?.by).toBe("Nadia Karim");
    const decide = { decision: "accept" };
    const waiting = async (who: typeof priya) =>
      type({ companies: type({ waiting: "number" }).array() })
        .assert((await who.call("/api/companies")).body)
        .companies.map((each) => each.waiting);
    expect([await waiting(priya), await waiting(nadia)], "only an owner decides").toEqual([[1], [0]]);
    expect((await nadia.call(`${at}/record/proposals/${goal?.id}`, decide)).status).toBe(403);
    expect((await priya.call(`${at}/record/proposals/${goal?.id}`, decide)).status).toBe(200);
    expect(await waiting(priya)).toEqual([0]);
    expect(await paths(lena)).toContain("goals/three-pilots.md");

    const agent = await agentOf(lena, "level=write&sensitive=1&hold=0&companies=1");
    const create = { type: "Project", fields: { title: "Agent's", status: "active" } };
    expect(await agent("company", { company: "Acme Robotics", tool: "create", args: create })).toMatch(
      /can only read/,
    );
    const read = await agent("company", { company, tool: "query", args: { fields: ["title"], limit: 50 } });
    expect(read).toContain("Gripper v2");
    expect(read).not.toContain("Seed round");
  });

  it("lets an agent in only by the person's grant, and tells it which email a form takes", async () => {
    const [priya, nadia] = [await person("owner-4"), await person("nadia-4")];
    const company = await start(priya);
    await bring(priya, company, nadia, "editor", "Nadia Karim");
    const contact = { email: "apply@acme.example", use_for: ["applications"] };
    const body = { type: "Contact", title: "Applications", fields: contact };
    expect((await nadia.call(`/api/companies/${company}/notes`, body)).status).toBe(200);
    const shut = await agentOf(nadia, "level=write");
    const refused = await shut("company", {});
    expect(refused).toContain("/account#connection-permissions");
    expect(refused).not.toContain("Acme");

    const agent = await agentOf(nadia, "level=write&companies=1");
    expect(await agent("company", {})).toContain('"name":"Acme Robotics","role":"editor"');
    const page = "Company name\n\nContact email\n\nFounder email";
    const form = await agent("company", {
      company: "acme robotics",
      tool: "draft",
      args: { kind: "form", page },
    });
    expect(form).toContain('"you":{"name":"Nadia Karim","email":"nadia-4@acme.example"}');
    expect(form).toContain('{"email":"apply@acme.example","for":["applications"]}');
    expect(form).toContain("Acme Robotics");
    // Her own record says nothing of the company's.
    expect(await agent("draft", { kind: "form", page })).not.toContain("acme.example");
  });

  it("asks an owner in the chat to approve a change to the company, with a link to the company's own page", async () => {
    const priya = await person("owner-9");
    const company = await start(priya);
    const agent = await agentOf(priya, "level=write&companies=1&sensitive=1");
    const profile = (await notesOf(priya, company)).find((note) => note.path === "company/profile.md");
    const move = { id: profile?.id, rev: profile?.rev, move: "about/profile.md" };
    const tidy = { company, tool: "organize", args: { notes: [move] } };
    const asked = await agent("company", tidy, {});
    expect(asked).toContain('"resultType":"input_required"');
    expect(asked).toMatch(new RegExp(`"url":"${SITE}/c/${company}/approvals/[\\w-]+"`));
    // A client that can't show one gets the same link in its answer.
    expect(await agent("company", tidy)).toMatch(/"status":"needsApproval".*\/approvals\//);
  });

  it("is called what its profile says, everywhere, and keeps someone's place when they come back", async () => {
    const [priya, nadia] = [await person("owner-7"), await person("nadia-7")];
    const company = await start(priya);
    const at = `/api/companies/${company}`;
    await bring(priya, company, nadia, "editor", "Nadia Karim");
    const profile = (await notesOf(nadia, company)).find((note) => note.path === "company/profile.md");
    const raw = profile?.raw.replace("Acme Robotics", "Acme Farms");
    const renamed = await nadia.call(`${at}/record/notes/${profile?.id}`, { raw, baseRev: profile?.rev });
    expect(renamed.status).toBe(200);
    expect((await priya.call(at)).body["name"]).toBe("Acme Farms");
    expect((await priya.call("/api/companies")).body["companies"]).toMatchObject([{ name: "Acme Farms" }]);
    const agent = await agentOf(priya, "level=write&companies=1");
    expect(await agent("company", { company: "acme farms", tool: "describe" })).toContain('"role":"owner"');

    expect((await nadia.call(`${at}/leave`, {})).status).toBe(200);
    await bring(priya, company, nadia, "viewer", "Nadia Karim");
    const team = (await notesOf(priya, company)).filter((note) => note.path.startsWith("team/"));
    expect(team.map((note) => note.path).toSorted()).toEqual(["team/nadia-karim.md", "team/priya-nair.md"]);
  });

  it("lets an owner's agent check a document against the notes once an owner says what it is", async () => {
    const [priya, nadia] = [await person("owner-6"), await person("nadia-6")];
    const company = await start(priya);
    const at = `/api/companies/${company}/record`;
    await bring(priya, company, nadia, "editor", "Nadia Karim");
    const text = "Acme Robotics GmbH was registered in Munich with four founders.";
    const sent = await nadia.upload(`${at}/files`, "registration.txt", text);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    // It went to the owners: she isn't told where, and doesn't see it.
    expect(sent.body["sidecar"]).toBeUndefined();
    const filed = async (who: Person) =>
      (await notesOf(who, company)).find((note) => note.path.startsWith("unorganized/"));
    expect(await filed(nadia)).toBeUndefined();
    const sidecar = (await filed(priya))?.id;
    const [file] = type({ sha256: "string", class: "string" })
      .array()
      .assert((await priya.call(`${at}/files`)).body["files"]);
    expect(file?.class).toBe("unclassified");
    const owns = await agentOf(priya, "level=write&sensitive=1&companies=1");
    const edits = await agentOf(nadia, "level=write&sensitive=1&companies=1");
    const read = { company, tool: "get", args: { ids: [sidecar] } };
    expect(await owns("company", read)).not.toContain("four founders");

    const kind = `${at}/files/${file?.sha256}/kind`;
    expect((await nadia.call(kind, { kind: "registration" })).status).toBe(403);
    expect((await priya.call(kind, { kind: "registration" })).status).toBe(200);
    await expect.poll(() => owns("company", read), { timeout: 10_000 }).toContain("four founders");
    expect(await edits("company", read)).not.toContain("four founders");
  });

  it("proposes a company's project to a member's own record, with its later changes, until they leave", async () => {
    const [priya, lena, nadia] = [await person("owner-9"), await person("lena-9"), await person("nadia-9")];
    const company = await start(priya);
    await bring(priya, company, lena, "viewer", "Lena Ortiz");
    await bring(priya, company, nadia, "editor", "Nadia Karim");
    const at = `/api/companies/${company}`;
    const add = async (type: string, title: string, fields: object) =>
      String((await priya.call(`${at}/notes`, { type, title, fields })).body["id"]);
    const gripper = await add("Project", "Gripper v2", { status: "active", summary: "Pick soft fruit" });
    const secret = await add("Project", "Stealth arm", { status: "active" });
    const current = async (id: string) =>
      (await notesOf(priya, company)).find((note) => note.id === id) ?? { rev: 0, raw: "" };
    const close = { baseRev: (await current(secret)).rev, class: "sensitive" };
    expect((await priya.call(`${at}/record/notes/${secret}/classify`, close)).status).toBe(200);
    const goal = await add("Goal", "Three pilots", { status: "active" });

    const Waiting = type({
      proposals: type({ id: "string", by: "string", items: type({ patch: "object" }).array() }).array(),
    });
    const waits = async (who: Person) =>
      Waiting.assert((await who.call("/api/proposals")).body).proposals.map(({ id, by, items }) => ({
        id,
        by,
        said: JSON.stringify(items),
      }));
    const accept = async (who: Person) => {
      const [first] = await waits(who);
      const decided = await who.call(`/api/proposals/${first?.id}`, { decision: "accept" });
      expect(decided.status, JSON.stringify(decided.body)).toBe(200);
    };

    // A viewer keeps one too. What she types goes to her record alone.
    const path = `${at}/projects/${gripper}`;
    expect((await lena.call(path)).body).toEqual({
      state: "no",
      title: "Gripper v2",
      summary: "Pick soft fruit",
    });
    expect((await lena.call(path, { start: "2026-13" })).status).toBe(400);
    expect((await lena.call(path, {}, "https://evil.example")).status).toBe(403);
    const part = { role: "Field tests", start: "2026-03" };
    expect((await lena.call(path, part)).body).toEqual({ state: "waiting" });
    expect((await lena.call(path, part)).body).toEqual({ state: "waiting" });
    expect(await own(lena)).toEqual([]);
    expect(await waits(lena)).toMatchObject([{ by: "Acme Robotics" }]);
    await accept(lena);
    const [kept] = await own(lena);
    expect(kept?.path).toBe("facts/projects/gripper-v2.md");
    for (const line of ["title: Gripper v2", "summary: Pick soft fruit", "role: Field tests"])
      expect(kept?.raw).toContain(line);
    expect((await lena.call(path)).body).toMatchObject({ state: "kept", noteId: kept?.id });
    expect(JSON.stringify((await priya.call(`${at}/record/notes`)).body)).not.toContain("Field tests");

    // Owners only, another kind of note, or nothing: the same answer to someone who may not see it.
    for (const id of [secret, goal, "0".repeat(26)])
      expect((await lena.call(`${at}/projects/${id}`, {})).status).toBe(404);
    expect((await priya.call(`${at}/projects/${secret}`, {})).status).toBe(409);
    const named = await add("Project", "Nadia's arm", { status: "active" });
    expect((await lena.call(`${at}/projects/${named}`, {})).status).toBe(409);

    const change = async (from: string, to: string) => {
      const note = await current(gripper);
      const edit = { raw: note.raw.replace(from, to), baseRev: note.rev };
      expect((await priya.call(`${at}/record/notes/${gripper}`, edit)).status).toBe(200);
    };
    expect((await nadia.call(path, {})).body).toEqual({ state: "waiting" });
    await accept(nadia);
    await change("soft fruit", "tomatoes");
    for (const who of [lena, nadia])
      await expect
        .poll(async () => (await waits(who)).map(({ said }) => said).join(), { timeout: 10_000 })
        .toContain("Pick tomatoes");
    expect((await own(lena))[0]?.raw).toContain("Pick soft fruit");
    // Priya never kept it, so hers hears nothing.
    expect(await waits(priya)).toEqual([]);

    expect((await lena.call(`${at}/leave`, {})).status).toBe(200);
    expect((await lena.call(path)).status).toBe(404);
    await change("tomatoes", "peaches");
    // Nadia's having it says everyone on the list was told.
    await expect
      .poll(async () => (await waits(nadia)).map(({ said }) => said).join(), { timeout: 10_000 })
      .toContain("Pick peaches");
    expect(JSON.stringify(await waits(lena))).not.toContain("peaches");
    expect((await own(lena))[0]?.raw).toContain("Pick soft fruit");
  });

  it("lets only an owner see or change whether the owners are reminded of what expires", async () => {
    const people = [await person("owner-10"), await person("omar-10"), await person("nadia-10")] as const;
    const [priya, omar, nadia] = people;
    const company = await start(priya);
    await bring(priya, company, omar, "owner", "Omar Haddad");
    await bring(priya, company, nadia, "editor", "Nadia Karim");
    const at = `/api/companies/${company}/reminders`;
    expect(await priya.call(at)).toEqual({ status: 200, body: { on: true } });
    expect(await priya.call(at, { on: false })).toEqual({ status: 200, body: { on: false } });
    // One switch for the company, and none of it in anyone's own record.
    expect((await omar.call(at)).body).toEqual({ on: false });
    expect((await priya.call("/api/emails")).body).toEqual({ questions: true, reminders: true });

    for (const body of [{}, { on: "yes" }, { email: "questions" }])
      expect((await priya.call(at, body)).status).toBe(400);
    expect((await priya.call(at, { on: true }, "https://evil.example")).status).toBe(403);
    const refused = { status: 403, body: { error: "Only an owner can do that." } };
    for (const body of [undefined, { on: true }]) expect(await nadia.call(at, body)).toEqual(refused);
    const mallory = await person("stranger-10");
    for (const body of [undefined, { on: true }]) expect((await mallory.call(at, body)).status).toBe(404);

    const minted = await mf.dispatchFetch(
      `${SITE}/dev/token?as=${priya.tag}&level=write&sensitive=1&companies=1`,
      { method: "POST", headers: { authorization: `Bearer ${TOKEN}` } },
    );
    const { access_token: token } = Reply.assert(await minted.json());
    for (const body of [undefined, JSON.stringify({ on: true })]) {
      const agent = await mf.dispatchFetch(`${SITE}${at}`, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${String(token)}`,
          origin: SITE,
          "content-type": "application/json",
        },
        ...(body && { body }),
      });
      expect(agent.status).toBe(401);
    }

    // The record asks too, whatever a route let through.
    const { rows } = await db.query<{ baseId: string; rev: number }>(
      `select c."baseId", m."rev" from "companies" c join "company_members" m on m."companyId" = c."id"
       where c."id" = $1 and m."role" = 'editor'`,
      [company],
    );
    const [{ baseId, rev } = { baseId: "", rev: 0 }] = rows;
    const { BASE } = await mf.getBindings<{ BASE: DurableObjectNamespace<Base> }>();
    const member = { userId: `dev:${nadia.email}`, role: "editor", rev } as const;
    const record = BASE.get(BASE.idFromString(baseId));
    expect(await record.companyReminders({ actor: "member", member }, true)).toMatchObject({
      status: "forbidden",
    });
    expect((await priya.call(at)).body).toEqual({ on: false });
    expect((await omar.call(at, { on: true })).body).toEqual({ on: true });
  });

  it("refuses every route to a request from before its sender's place changed", async () => {
    const [priya, nadia] = [await person("owner-8"), await person("nadia-8")];
    const company = await start(priya);
    await bring(priya, company, nadia, "owner", "Nadia Karim");
    const at = `/api/companies/${company}`;
    const note = (await notesOf(nadia, company)).find((each) => each.path === "company/profile.md");
    // The record has heard of a later change than the server's list shows: what a request that read it first meets.
    const { rows } = await db.query<{ baseId: string }>(`select "baseId" from "companies" where "id" = $1`, [
      company,
    ]);
    const { BASE } = await mf.getBindings<{ BASE: DurableObjectNamespace<Base> }>();
    await BASE.get(BASE.idFromString(rows[0]?.baseId ?? "")).unseat({
      userId: `dev:${nadia.email}`,
      rev: 99,
    });
    const id = note?.id;
    const change = { baseRev: note?.rev, raw: note?.raw, path: "company/other.md", class: "sensitive" };
    const sha = "a".repeat(64);
    const items = [{ noteId: id, baseRev: 1, path: "a.md", class: "normal", patch: { fields: {} } }];
    const challenge = "x".repeat(43);
    const routes: ReadonlyArray<readonly [string, object?]> = [
      [""],
      ...["notes", "schema", "proposals", "approvals", "deleted", "files"].map(
        (name) => [`/record/${name}`] as const,
      ),
      ...["", "/move", "/delete", "/classify"].map((rest) => [`/record/notes/${id}${rest}`, change] as const),
      [`/record/proposals/${id}`, { decision: "accept" }],
      ["/record/approve", { items, challenge }],
      ["/record/approve", { approvalId: "any", challenge }],
      ["/record/approvals/decline", { approvalId: "any" }],
      ...["token", "kind", "share", "retry"].map(
        (rest) => [`/record/files/${sha}/${rest}`, { kind: "letter", on: false }] as const,
      ),
      [`/projects/${id}`],
      [`/projects/${id}`, { role: "Lead" }],
      ["/notes", { type: "Project", title: "Late", fields: { status: "active" } }],
      ["/me", { name: "Late" }],
      ["/reminders"],
      ["/reminders", { on: false }],
    ];
    for (const [route, body] of routes) {
      // A check approves one thing, so each approval needs its own.
      if (route === "/record/approve")
        await nadia.call("/dev/passkey", { action: `${company}:${challenge}` });
      const { status, body: said } = await nadia.call(`${at}${route}`, body);
      expect([route, status, said], JSON.stringify(said)).toEqual([
        route,
        403,
        { error: "Your place in this company changed just now. Try again." },
      ]);
    }
    expect((await nadia.upload(`${at}/record/files`, "late.txt", "late")).status).toBe(403);
    const invite = { email: "late@acme.example", role: "owner" };
    const { answer } = await nadia.signed(company, `${at}/invites`, invite);
    expect(answer.status).toBe(403);
    expect((await viewOf(priya, company)).invites).toEqual([]);
    // The other owner's place didn't change.
    expect((await priya.call(at)).status).toBe(200);
    expect((await priya.call(`${at}/reminders`)).body).toEqual({ on: true });
  });

  it("stops someone who leaves or is removed at once, and never loses its last owner", async () => {
    const [priya, nadia, lena] = [await person("owner-5"), await person("nadia-5"), await person("lena-5")];
    const company = await start(priya);
    const at = `/api/companies/${company}`;
    await bring(priya, company, nadia, "editor", "Nadia Karim");
    await bring(priya, company, lena, "viewer", "Lena Ortiz");
    const agent = await agentOf(nadia, "level=write&companies=1");
    const seat = async (name: string) =>
      (await viewOf(priya, company)).members.find((member) => member.name === name)?.id;
    expect((await priya.call(`${at}/leave`, {})).status).toBe(409);
    expect(
      (await priya.call(`${at}/members/${await seat("Priya Nair")}/role`, { role: "viewer" })).status,
    ).toBe(409);

    expect((await priya.call(`${at}/members/${await seat("Nadia Karim")}/remove`, {})).status).toBe(200);
    expect((await nadia.call(`${at}/record/notes`)).status).toBe(404);
    expect(await agent("company", { company, tool: "describe" })).toContain("They are in no company");

    const raise = await priya.signed(company, `${at}/members/${await seat("Lena Ortiz")}/role`, {
      role: "owner",
    });
    expect(raise.answer.status).toBe(200);
    expect((await priya.call(`${at}/leave`, {})).status).toBe(200);
    const left = await viewOf(lena, company);
    expect(left).toMatchObject({ role: "owner", members: [{ name: "Lena Ortiz" }] });
    // Who wrote what stays, by name.
    expect((await notesOf(lena, company)).map((note) => note.path)).toContain("team/priya-nair.md");
  });
});

const filled = (content: object) => ({ inputResponses: { answer: { action: "accept", content } } });

describe("a question asked in the chat", () => {
  const ROLE = {
    type: "Role",
    fields: { title: "Intern at Acme Robotics", org: "Acme Robotics", start: "2025-06-01" },
    text: "",
  };
  const asking = async (tag: string, query: string) => {
    const nadia = await person(tag);
    const made = await nadia.call("/api/notes", { id: ulid(Date.now()), ...ROLE });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const role = async () => (await own(nadia)).find((note) => note.raw.includes("type: Role"));
    const agent = await agentOf(nadia, query);
    const ask = { question: "When did it end?", note: (await role())?.id, field: "end" };
    return { nadia, role, agent, ask };
  };

  it("puts it as a form of the field's own kind, and the reply lands in the note, unchecked", async () => {
    const { role, agent, ask } = await asking("chat-1", "level=write&hold=0");
    const asked = await agent("request_info", ask, {});
    expect(asked).toContain('"resultType":"input_required"');
    expect(asked).toContain("A month or a year alone is fine.");
    expect(asked).toContain("It hasn't ended");
    const done = await agent("request_info", ask, filled({ value: "2025-09" }));
    expect(done).toMatch(/"status":"answered".*"status":"applied"/);
    expect((await role())?.raw).toContain("end: 2025-09");
    expect((await role())?.raw).not.toContain("verified");
  });

  it("saves that it hasn't ended, and that it doesn't apply, the way Kipi's own page does", async () => {
    const still = await asking("chat-2", "level=write&hold=0");
    await still.agent("request_info", still.ask, filled({ ongoing: true }));
    expect((await still.role())?.raw).toContain("current: true");
    const never = await asking("chat-3", "level=write&hold=0");
    await never.agent("request_info", never.ask, filled({ notApplicable: true }));
    expect((await never.role())?.raw).toMatch(/not_applicable:\s*(\[|- )?end/);
  });

  it("waits for the person where the agent only suggests, since a form proves nothing", async () => {
    const { role, agent, ask } = await asking("chat-4", "level=propose");
    const done = await agent("request_info", ask, filled({ value: "2025-09" }));
    expect(done).toMatch(/"status":"answered".*"status":"proposed".*\/today/);
    expect((await role())?.raw).not.toContain("end:");
  });

  it("changes nothing when they leave it or send it empty, and it still waits in Kipi", async () => {
    const { role, agent, ask } = await asking("chat-5", "level=write&hold=0");
    const before = await role();
    for (const reply of [filled({}), { inputResponses: { answer: { action: "cancel" } } }])
      expect(await agent("request_info", ask, reply)).toContain('"status":"queued"');
    expect(await role()).toEqual(before);
  });

  it("sends a private one to Kipi, so the reply never passes through the chat", async () => {
    const { agent } = await asking("chat-6", "level=propose");
    const asked = await agent("request_info", { question: "What was your CGPA?", sensitive: true }, {});
    expect(asked).toContain('"mode":"url"');
    expect(asked).toContain(`${SITE}/today`);
  });
});
