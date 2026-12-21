// Connections through the real Base DO in workerd: the canary (a new connection sees no sensitive note until
// the person's passkey check grants the scope), grants that name the connection's rev, the hold and who decides.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { grantHash } from "@kipi/base";
import type {
  Answer,
  Connection,
  Forbidden,
  GrantPlan,
  MutationResult,
  Results,
  UsageEvent,
} from "@kipi/base";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { bundleWorker } from "../../../scripts/bundle-worker.ts";
import { Miniflare } from "../../../scripts/miniflare.ts";
import { accountPage, LABELS } from "../src/auth/pages.ts";
import type { TestBase } from "./harness.ts";

const SITE = "https://kipi.test";
const FIXTURES = join(import.meta.dirname, "../../../fixtures/nadia");
const fixture = (path: string) => readFileSync(join(FIXTURES, path), "utf8");
const IELTS = "facts/tests/ielts-2025-03.md";
const TUM = "applications/tum-msc-informatics-2027/application.md";
const ROLE = "facts/roles/acme-intern-2025.md";
const human = { actor: "human" };

/** What a search found: note ids, and `<sha256>#p<page>` for a file's page. */
const found = (results: Results | Forbidden) =>
  "hits" in results
    ? results.hits.map((hit) => ("noteId" in hit ? hit.noteId : `${hit.fileSha}#p${hit.page}`))
    : results;

let mf: Miniflare;
beforeAll(async () => {
  mf = new Miniflare({
    modules: true,
    script: await bundleWorker(join(import.meta.dirname, "harness.ts")),
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    durableObjects: { BASE: { className: "TestBase", useSQLite: true } },
    queueProducers: { JOBS: { queueName: "jobs" } },
    queueConsumers: { jobs: { maxBatchTimeout: 0 } },
    bindings: { USERCONTENT_ORIGIN: "https://usercontent.kipi.test" },
  });
});
afterAll(() => mf.dispose());

/** The person turns "Help improve search" on or off on the account page, with a passkey check (`proved`) or none. */
const shareSearches = (on: boolean, challenge?: string, proved = false) =>
  mf.dispatchFetch(`${SITE}/api/search-sharing`, {
    method: "POST",
    headers: {
      cookie: `user=search-sharing${proved ? "; proof=1" : ""}`,
      origin: SITE,
      "content-type": "application/json",
    },
    body: JSON.stringify(challenge === undefined ? { on } : { on, challenge }),
  });

async function record(name: string) {
  const namespace = await mf.getDurableObjectNamespace("BASE");
  // The stub's RPC methods are the DO's own; Miniflare's types describe only fetch.
  return namespace.get(namespace.idFromName(name)) as unknown as DurableObjectStub<TestBase>;
}

async function created(base: DurableObjectStub<TestBase>, path: string, cls: "normal" | "sensitive") {
  const result = (await base.mutate(
    { op: "create", path, raw: fixture(path), class: cls },
    human,
  )) as MutationResult;
  if (result.status !== "applied") throw new Error(JSON.stringify(result));
  return result.noteId;
}

/** What the Worker hands the record once the person checked a passkey for exactly `plan` (`approvalOf`). */
const signedFor = (plan: GrantPlan) => ({
  challenge: grantHash(plan),
  signature: { credentialId: "session-1", counter: 0, assertion: "{}" },
});

/** The person raises a connection on the site, confirming its grants with their passkey. */
async function raise(base: DurableObjectStub<TestBase>, connection: Connection, change: Partial<GrantPlan>) {
  const plan: GrantPlan = { ...connection, connectionId: connection.id, ...change };
  const result = await base.grant(plan, signedFor(plan));
  if (!("connection" in result)) throw new Error(result.error);
  return result.connection;
}

/** A name the account page renders, as its script sees the element. */
const element = (connection: string, createdAt: string, text: string) => ({
  dataset: { connection, at: createdAt },
  textContent: text,
});

/** A claude.ai connection made at `createdAt`, with no calls yet, as the account page gets it. */
const claude = (id: string, createdAt: number) => ({
  connection: {
    id,
    kind: "oauth",
    oauthClientId: "https://claude.ai/oauth/kipi",
    level: "propose",
    sensitive: false,
    directReads: false,
    createdAt,
  } as const,
  calls: [],
});

describe("connections", () => {
  it("canary: a new connection sees no sensitive note until the person's passkey grants the scope", async () => {
    const base = await record("canary");
    const ielts = await created(base, IELTS, "sensitive");
    const tum = await created(base, TUM, "normal");
    const installed = base.nextInstall();
    await base.dispatch();
    await installed;
    // Both are in the index, each in its own family; the vectors rank the one without the words after it.
    expect(found(await base.search("held the score back", human))).toEqual([ielts, tum]);

    const connection = await base.addConnection({ kind: "cli" });
    const caller = { actor: "human", connectionId: connection.id };
    const seen = async () => {
      const notes = await base.notes(caller);
      if (!Array.isArray(notes)) throw new Error(JSON.stringify(notes));
      return notes.map((note) => note.id);
    };
    expect(await seen()).toEqual([tum]);
    expect(found(await base.search("held the score back", caller))).toEqual([tum]);
    expect(await base.mutate({ op: "delete", noteId: ielts, baseRev: 1 }, caller)).toEqual({
      status: "invalid",
      issues: [{ field: "noteId", message: `No note with id ${ielts}.` }],
    });

    // Grants shown at another rev than the connection's are refused, and change nothing.
    const plan: GrantPlan = { ...connection, connectionId: connection.id, sensitive: true };
    const stale = { error: "This connection changed since you signed. Sign again." };
    const moved = { ...plan, rev: plan.rev + 1 };
    expect(await base.grant(moved, signedFor(moved))).toEqual(stale);
    expect(await seen()).toEqual([tum]);
    // A check made for this plan grants no other: not write access, not another rev.
    for (const other of [{ ...plan, level: "write" as const }, { ...plan, directReads: true }, moved])
      expect(await base.grant(other, signedFor(plan))).toEqual({
        error: "This isn't the grant you approved. Approve it again.",
      });

    expect(await base.grant(plan, signedFor(plan))).toHaveProperty("connection.sensitive", true);
    expect((await seen()).toSorted()).toEqual([ielts, tum].toSorted());
    expect(found(await base.search("held the score back", caller))).toEqual([ielts, tum]);
    // Granting moved the connection on, so the same plan can't be sent again to undo a later tightening.
    await base.restrict(connection.id, { sensitive: false });
    expect(await base.grant(plan, signedFor(plan))).toEqual(stale);
    expect(await seen()).toEqual([tum]);
  });

  it("search embeds the question in the cloud, answers with the grants left when the model replies, and says when it is keyword-only", async () => {
    const base = await record("search-modes");
    const ielts = await created(base, IELTS, "sensitive");
    const tum = await created(base, TUM, "normal");
    const installed = base.nextInstall();
    await base.dispatch();
    await installed;
    const connection = await base.addConnection({ kind: "cli" });
    const caller = { actor: "human", connectionId: connection.id };
    const grants = { level: connection.level, holdDays: connection.holdDays };
    await base.setGrants(connection.id, { ...grants, sensitive: true });
    const hybrid = await base.search("held the score back", caller);
    expect(hybrid).toMatchObject({ mode: "hybrid", hits: [{ noteId: ielts }, { noteId: tum }] });
    expect(JSON.stringify(hybrid)).toContain("Writing held the score back.");

    // The scope is taken away while the question is with the model: the answer is the narrower one.
    await base.holdEmbedding();
    const asked = base.search("held the score back", caller);
    await base.setGrants(connection.id, { ...grants, sensitive: false });
    await base.releaseEmbedding();
    expect(found(await asked)).toEqual([tum]);

    // The MCP tools ask the same way: the question is embedded before the call, the grants read after it.
    await base.setGrants(connection.id, { ...grants, sensitive: true });
    const tool = async (name: string, args: unknown) => {
      const answer = (await base.tool({ connectionId: connection.id }, name, args)) as Answer;
      if (!answer.ok) throw new Error(answer.error);
      return answer.value as { mode: string; hits?: Array<{ id: string }>; notes?: Array<{ id: string }> };
    };
    const searched = await tool("search", { text: "held the score back" });
    expect([searched.mode, searched.hits?.map((hit) => hit.id)]).toEqual(["hybrid", [ielts, tum]]);
    const context = await tool("ask", { mode: "context", question: "held the score back" });
    // Each family ranks on its own, so only who is in the context matters here, not the order.
    expect([context.mode, context.notes?.map((note) => note.id).toSorted()]).toEqual([
      "hybrid",
      [ielts, tum].toSorted(),
    ]);
    await base.holdEmbedding();
    const pending = tool("ask", { mode: "context", question: "held the score back" });
    await base.setGrants(connection.id, { ...grants, sensitive: false });
    await base.releaseEmbedding();
    expect((await pending).notes?.map((note) => note.id)).toEqual([tum]);

    // An app disconnected while its question is with the model gets no answer, and no new connection.
    const app = { oauthClientId: "https://client.example/oauth/metadata.json" };
    expect(await base.tool(app, "describe", {})).toHaveProperty("ok", true);
    await base.holdEmbedding();
    const late = base.tool(app, "search", { text: "held the score back" });
    await base.disconnectApp(app.oauthClientId);
    await base.releaseEmbedding();
    expect(await late).toEqual({ ok: false, error: "This connection was disconnected." });
    expect(await base.connectionFor(app.oauthClientId)).toBeNull();
    // It stays out: the OAuth server may still honour its token, which here opens nothing and connects nothing.
    expect(await base.tool(app, "describe", {})).toEqual({
      ok: false,
      error: expect.stringContaining("disconnected this app"),
    });
    expect(await base.connectionFor(app.oauthClientId)).toBeNull();
    expect(await base.blockedApps()).toMatchObject([{ oauthClientId: app.oauthClientId }]);
    // Until the person lets it back in, when it starts again from the floor.
    expect(await base.allowApp(app.oauthClientId)).toBe(true);
    expect(await base.tool(app, "describe", {})).toHaveProperty("ok", true);
    expect(await base.connectionFor(app.oauthClientId)).toMatchObject({
      level: "propose",
      sensitive: false,
      selection: { notes: [], folders: [], types: [] },
    });
    expect(await base.blockedApps()).toEqual([]);
    expect(await base.allowApp(app.oauthClientId)).toBe(false);

    // Workers AI fails: keyword-only, and the answer says so.
    await base.failEmbedding();
    const keyword = await base.search("held the score back", human);
    expect(keyword).toMatchObject({ mode: "keyword" });
    expect(found(keyword)).toEqual([ielts]);
  });

  // The rule behind "a disconnected app stays out", over every order of events: Clerk may go on issuing an app
  // tokens for a day, so only the record's own memory keeps it out, and letting it back gives it nothing it had.
  it("keeps a disconnected app out until the person lets it back, and then from the floor (property)", async () => {
    const base = await record("apps-property");
    let round = 0;
    const step = fc.record({
      app: fc.constantFrom("a", "b"),
      does: fc.constantFrom("calls", "calls", "is disconnected", "is let back", "is raised"),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(step, { maxLength: 10 }), async (steps) => {
        const run = ++round;
        // What the record should hold for each app: kept out or not, and raised above the floor or not.
        const out = new Set<string>();
        const raised = new Set<string>();
        for (const { app, does } of steps) {
          const id = `https://${app}.example/${run}/metadata.json`;
          if (does === "calls") {
            const answer = await base.tool({ oauthClientId: id }, "describe", {});
            if (out.has(id)) {
              expect(answer).toEqual({ ok: false, error: expect.stringContaining("disconnected this app") });
              expect(await base.connectionFor(id)).toBeNull();
            } else {
              expect(answer).toHaveProperty("ok", true);
              expect(await base.connectionFor(id)).toMatchObject(
                raised.has(id) ? { level: "write", sensitive: true } : { level: "propose", sensitive: false },
              );
            }
          } else if (does === "is disconnected") {
            await base.disconnectApp(id);
            out.add(id);
            // Everything it was granted goes with the connection.
            raised.delete(id);
            expect(await base.connectionFor(id)).toBeNull();
          } else if (does === "is let back") {
            expect(await base.allowApp(id)).toBe(out.delete(id));
          } else {
            const connection = await base.connectionFor(id);
            if (connection) {
              await raise(base, connection, { level: "write", sensitive: true });
              raised.add(id);
            }
          }
          const kept = (await base.blockedApps()).map((blocked) => blocked.oauthClientId);
          expect(kept.filter((blocked) => blocked.includes(`/${run}/`)).toSorted()).toEqual(
            [...out].toSorted(),
          );
        }
      }),
      { numRuns: 30 },
    );
  });

  it("a connection's actor and grants come from the record, and a disconnected one gets nothing", async () => {
    const base = await record("actor");
    const tum = await created(base, TUM, "normal");
    const connection = await raise(base, await base.addConnection({ kind: "cli" }), { level: "write" });
    const token = await base.mintToken(connection.id);
    expect(await base.authenticate(token)).toEqual(connection);

    const caller = { actor: "human", connectionId: connection.id };
    const edit = {
      op: "patch",
      noteId: tum,
      baseRev: 1,
      ops: [{ op: "set", path: ["status"], value: "submitted" }],
    } as const;
    expect(await base.mutate(edit, caller)).toMatchObject({ status: "applied" });
    expect(await base.actorOf(tum)).toBe(`connection:${connection.id}`);

    await base.disconnect(connection.id);
    expect(await base.authenticate(token)).toBeNull();
    expect(await base.mutate({ ...edit, baseRev: 2 }, caller)).toMatchObject({ status: "forbidden" });
    expect(await base.notes(caller)).toMatchObject({ status: "forbidden" });
  });

  it("every tool call lands in the record's audit log, which the account page shows per connection", async () => {
    const base = await record("audit");
    const tum = await created(base, TUM, "normal");
    const ielts = await created(base, IELTS, "sensitive");
    const app = await base.addConnection({
      kind: "oauth",
      oauthClientId: "https://claude.ai/oauth/kipi",
    });
    const cli = await base.addConnection({ kind: "cli" });
    await base.tool({ connectionId: cli.id }, "get", { ids: [tum, ielts] });
    await base.tool({ oauthClientId: "https://claude.ai/oauth/kipi" }, "describe", {});
    await base.tool({ connectionId: cli.id, background: true }, "describe", {});

    const activity = await base.activity();
    expect(activity.map((a) => [a.connection.id, a.calls.map((c) => c.tool)]).toSorted()).toEqual(
      [
        [app.id, ["describe"]],
        [cli.id, ["describe", "get"]],
      ].toSorted(),
    );
    // The sensitive note was hidden from the CLI connection, so its read names only the one it saw.
    const cliCalls = activity.find((a) => a.connection.id === cli.id)?.calls;
    expect(cliCalls?.map((c) => c.background)).toEqual([true, false]);
    expect(cliCalls?.[1]?.notes).toEqual([{ id: tum, path: TUM }]);

    const html = await accountPage("nadia@example.com", [], activity).text();
    expect(html).toContain("What your connections did");
    expect(html).toContain(`get: ${TUM}</span>`);
    // describe's summary of the person shows the open application, so its row names it too.
    expect(html).toContain(`describe: ${TUM} <span class="note">by background filing</span>`);
    expect(html).toContain("claude.ai");
    expect(html).toContain("Kipi CLI");
  });

  it("the account page lets each connection see sensitive notes with the person's passkey, and stops it without", async () => {
    const base = await record("account-scope");
    const ielts = await created(base, IELTS, "sensitive");
    const cli = await base.addConnection({ kind: "cli" });
    const get = () => base.tool({ connectionId: cli.id }, "get", { ids: [ielts] });
    // The page's control for the connection, as its script reads it: which one, and which way it turns the scope.
    const control = async () => {
      const html = await accountPage("nadia@example.com", [], await base.activity()).text();
      const button = new RegExp(
        `<span data-connection="${cli.id}" data-at="\\d+">([^<]+)</span>.*?data-sensitive="${cli.id}" data-on="(true|false)">([^<]+)<`,
        "s",
      ).exec(html);
      if (!button) throw new Error("No sensitive control for the connection");
      return { on: button[2] === "true", name: button[1], label: button[3] };
    };
    const send = async (on: boolean, challenge?: string, proved = false) =>
      mf.dispatchFetch(`${SITE}/api/connections/${cli.id}/sensitive`, {
        method: "POST",
        headers: {
          cookie: `user=account-scope${proved ? "; proof=1" : ""}`,
          origin: SITE,
          "content-type": "application/json",
        },
        body: JSON.stringify(challenge === undefined ? { on } : { on, challenge }),
      });

    const before = await control();
    expect(before).toMatchObject({ on: true, label: "Let it see sensitive notes" });
    expect(before.name).toBe("Kipi CLI");
    expect(await get()).toMatchObject({ ok: true, value: { notes: [], missing: [ielts] } });

    const asked = await send(before.on);
    expect(asked.status).toBe(409);
    const { challenge } = (await asked.json()) as { challenge: string };
    const granted = await send(true, challenge, true);
    expect([granted.status, await granted.json()]).toEqual([200, { sensitive: true }]);
    expect(await get()).toMatchObject({ ok: true, value: { notes: [{ id: ielts }], missing: [] } });

    const after = await control();
    expect(after).toMatchObject({ on: false, label: "Stop it seeing sensitive notes" });
    // Stopping needs no passkey, and holds from the connection's next call.
    expect((await send(after.on)).status).toBe(200);
    expect(await get()).toMatchObject({ ok: true, value: { notes: [], missing: [ielts] } });
    expect((await control()).on).toBe(true);
  });

  it("Help improve search sends redacted samples until the person turns it off, and their passkey turns it on again", async () => {
    const base = await record("search-sharing");
    const cli = await base.addConnection({ kind: "cli" });
    const search = () => base.tool({ connectionId: cli.id }, "search", { text: "Acme internship A1234567" });
    const shown = async () => {
      const sharing = await base.searchSharing(human);
      if (!("on" in sharing)) throw new Error(JSON.stringify(sharing));
      return accountPage("nadia@example.com", [], [], [], undefined, undefined, undefined, sharing).text();
    };

    // On from the start: each search is a sample, its question redacted.
    expect(await shown()).toContain('data-sharing="false">Turn off');
    await search();
    expect(await base.sharedSamples()).toMatchObject([
      { kind: "search", tool: "search", question: "Acme internship [number]", client: "cli" },
    ]);
    expect(await shown()).toContain("1 sample shared");

    // Off deletes what was shared, needs no passkey, and holds from the next call.
    const off = await shareSearches(false);
    expect([off.status, await off.json()]).toEqual([200, { on: false, samples: 0 }]);
    await search();
    expect(await base.sharedSamples()).toEqual([]);
    expect(await shown()).toContain('data-sharing="true">Turn on');

    // On again is the person's passkey over the exact change.
    const asked = await shareSearches(true);
    expect(asked.status).toBe(409);
    const { challenge } = (await asked.json()) as { challenge: string };
    expect((await shareSearches(true, challenge)).status).toBe(403);
    const on = await shareSearches(true, challenge, true);
    expect([on.status, await on.json()]).toEqual([200, { on: true, samples: 0 }]);
    await search();
    expect(await base.sharedSamples()).toHaveLength(1);
    // An agent's token is not the person's session.
    expect(await base.searchSharing({ actor: `connection:${cli.id}`, connectionId: cli.id })).toMatchObject({
      status: "forbidden",
    });
  });

  it("Help improve Kipi hears each call an agent makes, asks a stuck one to report, and takes the report", async () => {
    const base = await record("usage-events");
    const cli = await base.addConnection({ kind: "cli" });
    const call = (name: string, args: unknown) => base.tool({ connectionId: cli.id }, name, args);
    const first = await call("search", { text: 7 });
    const second = await call("search", { text: 7 });
    expect(first).toMatchObject({ ok: false });
    expect(JSON.stringify(first)).not.toContain("report");
    expect(JSON.stringify(second)).toContain("tell the Kipi team with report");
    const said = {
      kind: "failed",
      tool: "search",
      goal: "Find a role",
      happened: "Refused twice",
      blocked: true,
    };
    expect(await call("report", said)).toEqual({ ok: true, value: { status: "received" } });
    const events: Array<UsageEvent> = JSON.parse(await base.usageEvents());
    expect(events.map(({ name, data }) => [name, data["tool"], data["outcome"]])).toEqual([
      ["call", "search", "error"],
      ["call", "search", "error"],
      ["call", "report", "ok"],
      ["report", "search", undefined],
    ]);
    // One agent's events read in order, and never name its connection.
    expect(new Set(events.map((event) => event.session)).size).toBe(1);
    expect(JSON.stringify(events)).not.toContain(cli.id);
  });

  it("a note an agent opens after a search says why the search left it out, though the record restarted between", async () => {
    const base = await record("search-held");
    const role = await created(base, ROLE, "normal");
    const tum = await created(base, TUM, "normal");
    const installed = base.nextInstall();
    await base.dispatch();
    await installed;
    const cli = await base.addConnection({ kind: "cli" });
    const searched = await base.tool({ connectionId: cli.id }, "search", {
      text: "Acme internship",
      limit: 1,
    });
    expect(JSON.stringify(searched)).toContain(role);
    expect(JSON.stringify(searched)).not.toContain(tum);
    // oxlint-disable-next-line vitest/require-to-throw-message -- the abort's message is the runtime's, not ours.
    await expect(base.crash()).rejects.toThrow();
    const again = await record("search-held");
    await again.tool({ connectionId: cli.id }, "get", { ids: [tum] });
    // Second of two, past the limit of one: the new instance read that from the record, not from memory.
    expect(await again.sharedSamples()).toMatchObject([
      { kind: "missed", tool: "get", notes: [{ type: "Application", why: { fate: "limit", rank: 2 } }] },
    ]);
  });

  it("names connections as the file page does, in the person's time zone, two of one app on one day by the minute", async () => {
    const at = Date.UTC(2026, 11, 5, 9, 30);
    const html = await accountPage(
      "nadia@example.com",
      [],
      [claude("a", at), claude("b", at + 60 * 60_000), claude("c", at - 2 * 24 * 60 * 60_000)],
    ).text();
    const all = [...html.matchAll(/<span data-connection="(\w+)" data-at="(\d+)">([^<]+)<\/span>/g)].map(
      ([, id, createdAt, text]) => element(id ?? "", createdAt ?? "", text ?? ""),
    );
    // The permissions section comes first, then the activity section names each one again.
    const rows = all.slice(0, 3);
    expect(rows.map((el) => el.textContent)).toEqual(["claude.ai", "claude.ai", "claude.ai"]);
    const document = {
      querySelectorAll: (selector: string) => (selector.startsWith("#connection-permissions") ? rows : all),
    };
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the page's inline script against a stand-in document.
    new Function("document", LABELS)(document);

    const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
    const minute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    expect(rows.map((el) => el.textContent)).toEqual([
      `claude.ai, connected ${minute.format(at)}`,
      `claude.ai, connected ${minute.format(at + 60 * 60_000)}`,
      `claude.ai, connected ${day.format(at - 2 * 24 * 60 * 60_000)}`,
    ]);
    // The activity section names each one the same.
    expect(all.slice(3).map((el) => el.textContent)).toEqual(rows.map((el) => el.textContent));
  });

  it("holds a write connection's change to a held value until the person accepts it", async () => {
    const base = await record("hold");
    await base.setManifest(fixture("okf-base.yaml"));
    const role = await created(base, ROLE, "normal");
    const connection = await raise(base, await base.addConnection({ kind: "cli" }), { level: "write" });
    const caller = { actor: "human", connectionId: connection.id };
    const edit = {
      op: "patch",
      noteId: role,
      baseRev: 1,
      ops: [{ op: "set", path: ["end"], value: "2025-10-31" }],
    } as const;
    const held = (await base.mutate(edit, caller)) as MutationResult;
    if (held.status !== "proposed") throw new Error(JSON.stringify(held));
    expect(held.autoApplyAt).toBeGreaterThan(Date.now() + 2 * 24 * 60 * 60_000);
    expect(await base.rev(role)).toBe(1);

    expect(await base.decide(held.proposalId, "accept", caller)).toMatchObject({ status: "forbidden" });
    expect(await base.rev(role)).toBe(1);
    expect(await base.decide(held.proposalId, "accept", human)).toMatchObject({ status: "applied" });
    expect(await base.rev(role)).toBe(2);
    // Accepted, it's the person's change.
    expect(await base.actorOf(role)).toBe("human");
  });
});
