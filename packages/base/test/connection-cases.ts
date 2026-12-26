import { deepStrictEqual as same, equal, match, ok } from "node:assert/strict";
import { createHash } from "node:crypto";

import { must, str, parseNote, splitNote, ulid } from "@kipi/core";
import type { ClientMessage, PatchOp, YamlValue } from "@kipi/core";

import { holds, manifestOf } from "../src/hold.ts";
import {
  authenticate,
  callTool,
  chunkNote,
  listNotes,
  putChunks,
  search,
  selectNotes,
  setLevel,
  changesSince,
  onboardingActivity,
  usedLately,
  connect,
  principalOf,
  project,
  serve,
  currentSeq,
  DAY_MS,
  decide,
  disconnect,
  getConnection,
  getNote,
  grant,
  grantHash,
  migrate,
  mintToken,
  openReview,
  mutate,
  nextWake,
  pending,
  purge,
  PERSON,
  proposalsRev,
  recordApproval,
  releaseDue,
  restrict,
  SCHEMA_VERSION,
  startReview,
  tokenBase,
  undoRun,
  unused,
  withdraw,
} from "../src/index.ts";
import type {
  Connection,
  Context,
  Mutation,
  MutationResult,
  NoteClass,
  Signature,
  Sql,
} from "../src/index.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const BASE_ID = "a".repeat(64);
const ROLE = "facts/roles/acme-intern-2025.md";
const IELTS_OLD = "facts/tests/ielts-2025-03.md";
const IELTS_NEW = "facts/tests/ielts-2026-11.md";
const TUM = "applications/tum-msc-informatics-2027/application.md";

const raw = (fixtures: ReadonlyArray<Fixture>, path: string) => {
  const found = fixtures.find((f) => f.path === path);
  ok(found, path);
  return found.raw;
};

let signatures = 0;
const signed = (): Signature => ({
  credentialId: "passkey-1",
  counter: ++signatures,
  assertion: `{"n":${signatures}}`,
});

const human = (now = T0): Context => ({ actor: "human", now });
const via = (connection: Connection, now = T0): Context => ({
  actor: `connection:${connection.id}`,
  connection,
  now,
});

const applied = (result: { readonly status: string }) => {
  equal(result.status, "applied", JSON.stringify(result));
};

function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", raw(fixtures, "okf-base.yaml"));
  const put = (path: string, cls: NoteClass) => {
    const result = mutate(sql, { op: "create", path, raw: raw(fixtures, path), class: cls }, human());
    ok(result.status === "applied", JSON.stringify(result));
    return result.noteId;
  };
  return { role: put(ROLE, "normal"), ielts: put(IELTS_OLD, "sensitive"), tum: put(TUM, "normal") };
}

function granted(sql: Sql, change: Partial<Pick<Connection, "level" | "sensitive" | "holdDays">>) {
  const connection = connect(sql, { kind: "cli" }, T0);
  const result = grant(sql, { ...connection, connectionId: connection.id, ...change }, signed());
  ok("connection" in result, JSON.stringify(result));
  return result.connection;
}

const set = (field: string, value: YamlValue): PatchOp => ({ op: "set", path: [field], value });
const section = (heading: string, content: string): PatchOp => ({ op: "section", heading, content });
const patchOf = (sql: Sql, noteId: string, ops: ReadonlyArray<PatchOp>): Mutation => ({
  op: "patch",
  noteId,
  baseRev: getNote(sql, noteId)?.rev ?? 0,
  ops,
});
const field = (sql: Sql, noteId: string, key: string) => parseNote(getNote(sql, noteId)?.raw ?? "").data[key];

function proposed(result: MutationResult | ReturnType<typeof undoRun>) {
  equal(result.status, "proposed", JSON.stringify(result));
  ok(result.status === "proposed");
  return result;
}

const proposal = (sql: Sql, id: string) =>
  sql.all<{ status: string; kind: string; autoApplyAt: number | null }>(
    "SELECT status, kind, autoApplyAt FROM proposals WHERE id = ?",
    id,
  )[0];

export const connectionCases: Record<string, Case> = {
  "selection follows project identity, current folder and type without following a link": (sql, fixtures) => {
    const { role, ielts, tum } = record(sql, fixtures);
    const add = (title: string, path: string, body = "") => {
      const id = ulid(T0);
      applied(
        mutate(
          sql,
          {
            op: "create",
            path,
            class: "normal",
            raw: `---\nid: ${id}\ntype: Project\ntitle: ${title}\n---\n${body}`,
          },
          human(),
        ),
      );
      return id;
    };
    const other = add("HiddenCanary", "facts/buses/other.md");
    const bus = add("BusKoi", "facts/bus/project.md", "[Other](../buses/other.md)");
    for (const note of listNotes(sql))
      putChunks(
        sql,
        note.id,
        note.rev,
        chunkNote(note).map((c) => ({ ...c, vector: new Uint8Array([42, 12]) })),
      );
    const agent = granted(sql, { level: "write", holdDays: 0 });
    const selection = { notes: [bus], folders: ["facts/roles"], types: ["TestScore"] };
    const narrowed = restrict(sql, agent.id, { selection });
    ok("connection" in narrowed);
    const ctx = via(narrowed.connection);
    const reader = principalOf(narrowed.connection);
    const read = (name: string, args: object) => {
      const answer = callTool(sql, name, args, ctx);
      ok(answer.ok, JSON.stringify(answer));
      const text = JSON.stringify(answer.value);
      ok(!text.includes("HiddenCanary") && !text.includes(tum) && !text.includes(other), text);
      return text;
    };
    match(read("describe", {}), /"notes":2/);
    match(read("query", {}), /BusKoi/);
    ok(!callTool(sql, "inbox", {}, ctx).ok);
    match(read("get", { ids: [bus, role] }), /BusKoi/);
    read("related", { id: bus });
    read("search", { text: "HiddenCanary" });
    match(read("search", { text: "absent words here BusKoi" }), /BusKoi/);
    match(read("draft", { kind: "cv" }), /BusKoi/);
    const ranked = search(sql, reader, "BusKoi", { vector: [42, 12] });
    equal(ranked.trace.compared, 2);
    ok(!JSON.stringify(ranked).includes(other));
    equal(search(sql, { ...reader, types: ["Application"] }, "Informatics").hits.length, 0);
    const snapshot = changesSince(sql, null, reader);
    ok(snapshot.type === "snapshot");
    same(snapshot.notes.map((n) => n.noteId).toSorted(), [role, bus].toSorted());
    equal(
      mutate(sql, { op: "move", noteId: bus, baseRev: 1, path: "facts/bus/new/project.md" }, ctx).status,
      "invalid",
    );
    equal(mutate(sql, patchOf(sql, other, [set("title", "No")]), ctx).status, "invalid");
    equal(
      mutate(sql, patchOf(sql, role, [set("gpa", 3.91)]), via({ ...narrowed.connection, sensitive: true }))
        .status,
      "invalid",
    );
    equal(mutate(sql, patchOf(sql, role, [set("title", "Changed")]), ctx).status, "applied");
    applied(mutate(sql, patchOf(sql, bus, [set("title", "Renamed")]), ctx));
    applied(
      mutate(
        sql,
        { op: "move", noteId: role, baseRev: getNote(sql, role)?.rev ?? 0, path: "facts/roles2/out.md" },
        human(),
      ),
    );
    match(read("describe", {}), /"notes":1/);
    ok("error" in restrict(sql, agent.id, { selection: null }));
    applied(mutate(sql, { op: "delete", noteId: bus, baseRev: 2 }, human()));
    match(read("describe", {}), /"notes":0/);
    applied(mutate(sql, { op: "put", noteId: bus, baseRev: 3, raw: getNote(sql, bus)?.raw ?? "" }, human()));
    match(read("describe", {}), /"notes":1/);
    const projects = restrict(sql, granted(sql, { level: "read" }).id, {
      selection: { notes: [], folders: [], types: ["Project"] },
    });
    ok("connection" in projects);
    const projectsOnly = principalOf(projects.connection);
    applied(mutate(sql, patchOf(sql, role, [set("type", "Project")]), human()));
    ok(project(getNote(sql, role), projectsOnly));
    applied(mutate(sql, patchOf(sql, role, [set("type", "Role")]), human()));
    equal(project(getNote(sql, role), projectsOnly), undefined);
    const empty = restrict(sql, agent.id, { selection: { notes: [], types: [], folders: [] } });
    ok("connection" in empty);
    const refusal = callTool(
      sql,
      "create",
      { type: "TestScore", fields: { title: "Example" }, dry_run: true },
      via(empty.connection),
    );
    ok(!refusal.ok && !refusal.error.includes("overall"), JSON.stringify(refusal));
    const none = changesSince(sql, null, principalOf(empty.connection));
    ok(none.type === "snapshot");
    same(none.notes, []);
    const { companies: _, ...kept } = empty.connection;
    const plan = { ...kept, connectionId: agent.id, selection };
    const challenge = grantHash(plan);
    const approval = { challenge, signature: signed() };
    same(selectNotes(sql, agent.id, plan.rev, selection), { status: "needsApproval", challenge });
    ok("error" in selectNotes(sql, agent.id, plan.rev, { ...selection, notes: [ielts] }, approval));
    ok("connection" in selectNotes(sql, agent.id, plan.rev, selection, approval));
    ok("error" in selectNotes(sql, agent.id, plan.rev, selection, approval));
  },

  "onboarding ignores registration, errors, background calls and revoked clients": (sql) => {
    migrate(sql);
    const client = connect(sql, { kind: "cli" }, T0);
    equal(onboardingActivity(sql).connected, false);
    ok(!callTool(sql, "get", {}, via(client)).ok);
    ok(callTool(sql, "get", { ids: [ulid()] }, via(client)).ok);
    ok(callTool(sql, "describe", {}, { ...via(client), background: true }).ok);
    equal(onboardingActivity(sql).connected, false);
    ok(callTool(sql, "describe", {}, via(client)).ok);
    equal(onboardingActivity(sql).connected, true);
    disconnect(sql, client.id);
    equal(onboardingActivity(sql).connected, false);
  },
  "a note counts as used when an agent opens it, not when a list holds it or a week has gone": (sql) => {
    migrate(sql);
    same(usedLately(sql, T0), { by: [], notes: [] });
    const agent = granted(sql, { level: "write" });
    const create = (title: string) =>
      callTool(sql, "create", { type: "Project", fields: { title } }, via(agent, T0 - 8 * DAY_MS));
    ok(create("BusKoi").ok && create("Harbour").ok);
    const [first, second] = sql.all<{ id: string }>("SELECT id FROM notes ORDER BY seq");
    ok(first && second);
    same(usedLately(sql, T0).notes, []);
    ok(callTool(sql, "query", { type: "Project" }, via(agent)).ok);
    ok(callTool(sql, "get", { ids: [second.id] }, { ...via(agent), background: true }).ok);
    same(usedLately(sql, T0).notes, []);
    ok(callTool(sql, "get", { ids: [first.id] }, via(agent)).ok);
    ok(callTool(sql, "get", { ids: [first.id] }, via(agent)).ok);
    const lately = usedLately(sql, T0);
    same(lately.notes, [{ id: first.id, times: 2 }]);
    equal(lately.by.length, 1);
    disconnect(sql, agent.id);
    same(usedLately(sql, T0).notes, []);
  },
  "only the creating connection can demonstrate reading its saved project again": (sql) => {
    migrate(sql);
    const author = granted(sql, { level: "write" });
    const other = connect(sql, { kind: "cli" }, T0);
    const read = (client: Connection) => callTool(sql, "describe", {}, via(client));
    ok(read(author).ok && read(other).ok);
    ok(
      callTool(
        sql,
        "create",
        { type: "Project", fields: { title: "BusKoi", summary: "Use offline maps" } },
        via(author),
      ).ok,
    );
    const createdProject = onboardingActivity(sql).project;
    ok(createdProject);
    const later = T0 + 31 * DAY_MS;
    purge(sql, later);
    const get = (client: Connection) =>
      callTool(sql, "get", { ids: [createdProject.id] }, via(client, later));
    ok(get(other).ok);
    equal(onboardingActivity(sql).observed, false);
    ok(get(author).ok);
    equal(onboardingActivity(sql).observed, true);
    ok("connection" in restrict(sql, author.id, { selection: { notes: [], folders: [], types: [] } }));
    equal(onboardingActivity(sql).observed, false);
    disconnect(sql, author.id);
    same(onboardingActivity(sql), { connected: true, allowed: true, observed: false, project: null });
  },
  "a new connection starts at propose, without the sensitive scope, with a 3-day hold": (sql) => {
    migrate(sql);
    const cli = connect(sql, { kind: "cli" }, T0);
    same([cli.level, cli.sensitive, cli.holdDays], ["propose", false, 3]);
    const app = connect(sql, { kind: "oauth", oauthClientId: "https://claude.ai/oauth/mcp-client" }, T0);
    ok("connection" in restrict(sql, app.id, { level: "read" }));
    same(connect(sql, { kind: "oauth", oauthClientId: "https://claude.ai/oauth/mcp-client" }, T0 + 1), {
      ...app,
      level: "read",
      rev: 1,
    });
  },

  "migrating a sensitive connection keeps its existing token and note access but disables direct reads": (
    sql,
  ) => {
    migrate(sql, { to: 35 });
    const token = "brn_" + BASE_ID + "_" + "a".repeat(43);
    sql.all(
      "INSERT INTO connections (id,kind,level,scopes,sensitive,createdAt) VALUES ('old','cli','propose','[]',1,?)",
      T0,
    );
    sql.all(
      "INSERT INTO tokens(id,connectionId,hash) VALUES('token','old',?)",
      createHash("sha256").update(token).digest("hex"),
    );
    same(migrate(sql), { from: 35, to: SCHEMA_VERSION });
    same(authenticate(sql, token, T0), {
      id: "old",
      kind: "cli",
      oauthClientId: null,
      rev: 0,
      holdDays: 3,
      createdAt: T0,
      level: "propose",
      sensitive: true,
      directReads: false,
      companies: false,
    });
  },

  "a CLI token names its record, is stored only as a hash, and dies with its connection": (sql) => {
    migrate(sql);
    const cli = connect(sql, { kind: "cli" }, T0);
    const token = mintToken(sql, BASE_ID, cli.id, T0);
    equal(tokenBase(token), BASE_ID);
    same(authenticate(sql, token, T0)?.id, cli.id);
    same(sql.all("SELECT hash FROM tokens WHERE hash = ?", token), []);
    const elsewhere = token.replace(BASE_ID, "b".repeat(64));
    equal(tokenBase(elsewhere), "b".repeat(64));
    equal(authenticate(sql, elsewhere, T0), undefined);
    equal(authenticate(sql, `${token}x`, T0), undefined);
    disconnect(sql, cli.id);
    equal(authenticate(sql, token, T0), undefined);
    equal(getConnection(sql, cli.id), undefined);
  },

  "loosening a connection needs a signature over its exact grants at its current rev; tightening doesn't": (
    sql,
  ) => {
    migrate(sql);
    const cli = connect(sql, { kind: "cli" }, T0);
    match(JSON.stringify(restrict(sql, cli.id, { level: "write" })), /passkey/);
    match(JSON.stringify(restrict(sql, cli.id, { sensitive: true })), /passkey/);
    match(JSON.stringify(restrict(sql, cli.id, { holdDays: 1 })), /passkey/);
    const plan = {
      connectionId: cli.id,
      rev: cli.rev,
      level: "write",
      sensitive: true,
      directReads: false,
      holdDays: 3,
    } as const;
    const malformed = structuredClone(plan);
    Reflect.set(malformed, "sensitive", "yes");
    ok("error" in grant(sql, malformed, signed()));
    ok("error" in grant(sql, { ...plan, directReads: true }, signed()), "the two approvals must be separate");
    const signature = signed();
    const raised = grant(sql, plan, signature);
    ok("connection" in raised, JSON.stringify(raised));
    same([raised.connection.level, raised.connection.sensitive], ["write", true]);
    const [proof] = sql.all<{
      planHash: string;
      items: string;
      assertion: string;
      credentialId: string;
      at: number;
      usedAt: number | null;
      actor: string;
    }>(
      "SELECT planHash, items, assertion, credentialId, at, usedAt, actor FROM approvals WHERE planHash = ?",
      grantHash(plan),
    );
    ok(proof);
    same(
      {
        planHash: proof.planHash,
        items: JSON.parse(proof.items),
        assertion: proof.assertion,
        credentialId: proof.credentialId,
        used: proof.usedAt === proof.at,
        actor: proof.actor,
      },
      {
        planHash: grantHash(plan),
        items: { grant: plan },
        assertion: signature.assertion,
        credentialId: signature.credentialId,
        used: true,
        actor: "human",
      },
    );
    same(unused(sql), []);
    match(JSON.stringify(restrict(sql, cli.id, { directReads: true })), /passkey/);
    const direct = grant(sql, { ...plan, rev: raised.connection.rev, directReads: true }, signed());
    ok("connection" in direct && direct.connection.directReads);
    ok("connection" in restrict(sql, cli.id, { level: "read", sensitive: false }));
    ok("error" in grant(sql, plan, signature));
    ok("error" in grant(sql, plan, signed()));
    const narrowed = getConnection(sql, cli.id);
    ok(narrowed && narrowed.level === "read" && !narrowed.directReads);
    const restored = grant(sql, { ...plan, rev: narrowed.rev }, signed());
    ok("connection" in restored && restored.connection.sensitive && !restored.connection.directReads);
  },

  "canary: a connection sees and changes no sensitive note until the scope is granted": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const canaries = ["Writing held", "listening", "2025-03-15"];
    const writer = granted(sql, { level: "write" });
    const results: Array<unknown> = [
      mutate(sql, patchOf(sql, ielts, [set("overall", 9)]), via(writer)),
      mutate(sql, { op: "put", noteId: ielts, baseRev: 1, raw: "---\nid: x\n---\n" }, via(writer)),
      mutate(sql, { op: "delete", noteId: ielts, baseRev: 1 }, via(writer)),
      mutate(sql, { op: "delete", noteId: ielts, baseRev: 7 }, via(writer)),
    ];
    for (const result of results)
      same(result, {
        status: "invalid",
        issues: [{ field: "noteId", message: `No note with id ${ielts}.` }],
      });
    const taken = mutate(
      sql,
      {
        op: "create",
        path: IELTS_OLD.toUpperCase(),
        raw: raw(fixtures, ROLE).replace(/^id: .*$/m, `id: ${ulid(T0)}`),
        class: "normal",
      },
      via(writer),
    );
    const tum = getNote(sql, must(str(parseNote(raw(fixtures, TUM)).data["id"]), "fixture field"));
    ok(tum);
    applied(mutate(sql, { op: "delete", noteId: tum.id, baseRev: tum.rev }, human()));
    const squatter = raw(fixtures, ROLE).replace(/^id: .*$/m, `id: ${ulid(T0 + 1)}`);
    applied(
      mutate(sql, { op: "create", path: TUM.toUpperCase(), raw: squatter, class: "sensitive" }, human()),
    );
    same(mutate(sql, { op: "put", noteId: tum.id, baseRev: tum.rev + 1, raw: tum.raw }, via(writer)), {
      status: "invalid",
      issues: [{ field: "path", message: `${TUM} is taken since this note was deleted.` }],
    });
    same(taken, {
      status: "invalid",
      issues: [{ field: "path", message: `${IELTS_OLD.toUpperCase()} is taken.` }],
    });
    const run = mutate(sql, patchOf(sql, ielts, [set("note", "x")]), { ...human(), runId: "run-1" });
    applied(run);
    equal(undoRun(sql, "run-1", via(writer)).status, "forbidden");
    for (const text of [JSON.stringify(results), JSON.stringify(taken)])
      for (const canary of canaries) ok(!text.includes(canary), `${canary} leaked: ${text}`);
    equal(field(sql, ielts, "overall"), 7);

    const trusted = granted(sql, { level: "write", sensitive: true });
    proposed(mutate(sql, patchOf(sql, ielts, [set("overall", 9)]), via(trusted)));
  },

  "a write connection's change to an existing held value waits out its hold, then applies on its own": (
    sql,
    fixtures,
  ) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    applied(mutate(sql, patchOf(sql, role, [set("team", "fleet")]), via(writer)));
    const seq = currentSeq(sql);
    const held = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(writer)));
    equal(held.autoApplyAt, T0 + 3 * DAY_MS);
    equal(currentSeq(sql), seq);
    equal(field(sql, role, "end"), "2025-09-30");
    sql.all("DELETE FROM jobs");
    equal(nextWake(sql, T0), held.autoApplyAt);

    releaseDue(sql, T0 + 3 * DAY_MS - 1);
    equal(field(sql, role, "end"), "2025-09-30");
    releaseDue(sql, T0 + 3 * DAY_MS);
    equal(field(sql, role, "end"), "2025-10-31");
    equal(proposal(sql, held.proposalId)?.status, "applied");
    same(sql.all("SELECT actor FROM revisions WHERE noteId = ? ORDER BY rev DESC LIMIT 1", role), [
      { actor: `connection:${writer.id}` },
    ]);
    proposed(mutate(sql, { op: "delete", noteId: role, baseRev: getNote(sql, role)?.rev ?? 0 }, via(writer)));
  },

  "raising a level or shortening its hold takes the passkey, lowering doesn't, and other grants stay": (
    sql,
    fixtures,
  ) => {
    const { role, ielts } = record(sql, fixtures);
    const agent = granted(sql, { sensitive: true });
    const now = () => getConnection(sql, agent.id) ?? agent;
    const editing = { level: "write", holdDays: 3 } as const;
    const change = (to: { level: "read" | "propose" | "write"; holdDays: number }) =>
      setLevel(sql, agent.id, now().rev, to);
    const raise = (to: { level: "read" | "propose" | "write"; holdDays: number }) => {
      const asked = change(to);
      ok("challenge" in asked, JSON.stringify(asked));
      const result = setLevel(sql, agent.id, now().rev, to, {
        challenge: asked.challenge,
        signature: signed(),
      });
      ok("connection" in result, JSON.stringify(result));
      return result.connection;
    };

    const asked = change(editing);
    ok("challenge" in asked);
    equal(now().level, "propose", "asking raises nothing");
    const stolen = { challenge: asked.challenge, signature: signed() };
    match(
      JSON.stringify(setLevel(sql, agent.id, now().rev, { ...editing, holdDays: 1 }, stolen)),
      /approved/,
    );
    equal(now().level, "propose", "a signature for one change makes no other");
    const writer = raise(editing);
    same([writer.level, writer.holdDays, writer.sensitive], ["write", 3, true]);
    match(JSON.stringify(setLevel(sql, agent.id, agent.rev, editing, stolen)), /Reload/);

    const held = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(writer)));
    ok(held.autoApplyAt);
    ok("challenge" in change({ level: "write", holdDays: 1 }), "a shorter wait is more access");
    const longer = change({ level: "write", holdDays: 7 });
    ok("connection" in longer, "a longer one isn't");
    equal(proposal(sql, held.proposalId)?.autoApplyAt, T0 + 7 * DAY_MS);
    ok("error" in change({ level: "write", holdDays: 0.5 }));

    const reader = change({ level: "read", holdDays: 7 });
    ok("connection" in reader && reader.connection.sensitive, "lowering keeps what it may see");
    equal(proposal(sql, held.proposalId)?.autoApplyAt, null, "nothing it left waiting applies on its own");
    equal(mutate(sql, patchOf(sql, ielts, [set("overall", 9)]), via(reader.connection)).status, "forbidden");

    const selection = { notes: [role], types: [], folders: [] };
    ok("connection" in restrict(sql, agent.id, { selection }));
    same(raise({ level: "propose", holdDays: 7 }).selection, selection, "a raise shares no more notes");
  },

  "notes of types that aren't held change at once, and a 0-day hold holds nothing": (sql, fixtures) => {
    const { role, tum } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    applied(mutate(sql, patchOf(sql, tum, [set("status", "submitted")]), via(writer)));
    const instant = granted(sql, { level: "write", holdDays: 0 });
    applied(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(instant)));
    applied(mutate(sql, patchOf(sql, role, [set("end", "2025-11-30")]), human()));
  },

  "moving a note can't escape the hold": (sql, fixtures) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    proposed(mutate(sql, patchOf(sql, role, [set("type", "Person"), set("role", "advisor")]), via(writer)));
    const manifest = manifestOf(sql);
    const note = getNote(sql, role);
    ok(note);
    const moved = (path: string, fm = note.fm) =>
      holds(sql, manifest, { before: note, after: { ...note, path, fm } });
    ok(moved("archive/acme-intern-2025.md"));
    ok(moved("facts/education/acme-intern-2025.md"));
    const untyped = JSON.stringify({ ...JSON.parse(note.fm), type: "Note" });
    ok(
      holds(sql, manifest, {
        before: { ...note, fm: untyped },
        after: { ...note, fm: untyped, path: "archive/a.md" },
      }),
    );
    ok(
      holds(sql, manifest, {
        before: { ...note, fm: untyped },
        after: { ...note, fm: untyped, path: "FACTS/ROLES/b.md" },
      }),
    );
    ok(
      !holds(sql, manifest, {
        before: { ...note, fm: untyped, path: "notes/a.md" },
        after: { ...note, fm: untyped, path: "archive/a.md" },
      }),
    );
  },

  "a new note is never held, unless it supersedes a held-type note": (sql, fixtures) => {
    record(sql, fixtures);
    const writer = granted(sql, { level: "write", sensitive: true });
    const plain = raw(fixtures, IELTS_NEW)
      .replace(/^supersedes:.*\n/m, "")
      .replace(/^verified:.*\n/m, "");
    applied(
      mutate(
        sql,
        {
          op: "create",
          path: "facts/tests/ielts-2026-12.md",
          raw: plain.replace(/^id: .*$/m, `id: ${ulid(T0)}`),
          class: "sensitive",
        },
        via(writer),
      ),
    );
    const superseding = raw(fixtures, IELTS_NEW).replace(/^verified:.*\n/m, "");
    const held = proposed(
      mutate(sql, { op: "create", path: IELTS_NEW, raw: superseding, class: "sensitive" }, via(writer)),
    );
    equal(getNote(sql, must(str(parseNote(superseding).data["id"]), "fixture field")), undefined);
    releaseDue(sql, held.autoApplyAt ?? 0);
    equal(proposal(sql, held.proposalId)?.status, "applied");
    ok(getNote(sql, must(str(parseNote(superseding).data["id"]), "fixture field")));
  },

  "a change on the approval list needs the passkey first, and the signature releases it from the hold": (
    sql,
    fixtures,
  ) => {
    const { ielts } = record(sql, fixtures);
    const writer = granted(sql, { level: "write", sensitive: true });
    const verify = patchOf(sql, ielts, [set("verified", { by: "human", fields: ["overall"] })]);
    const verdict = mutate(sql, verify, via(writer));
    ok(verdict.status === "needsApproval", JSON.stringify(verdict));
    const approved = recordApproval(sql, verdict.items, signed(), T0);
    ok("approvalId" in approved);
    applied(mutate(sql, verify, { ...via(writer), approvalId: approved.approvalId }));
    ok(field(sql, ielts, "verified"));
  },

  "a propose connection's every change waits for the person; a read connection changes nothing": (
    sql,
    fixtures,
  ) => {
    const { tum } = record(sql, fixtures);
    const proposer = connect(sql, { kind: "cli" }, T0);
    const waiting = proposed(mutate(sql, patchOf(sql, tum, [set("status", "submitted")]), via(proposer)));
    equal(waiting.autoApplyAt, null);
    releaseDue(sql, T0 + 365 * DAY_MS);
    equal(field(sql, tum, "status"), "preparing");
    applied(decide(sql, waiting.proposalId, "accept", human()));
    equal(field(sql, tum, "status"), "submitted");

    ok("connection" in restrict(sql, proposer.id, { level: "read" }));
    const reader = getConnection(sql, proposer.id);
    ok(reader);
    equal(mutate(sql, patchOf(sql, tum, [set("status", "decision")]), via(reader)).status, "forbidden");
    equal(undoRun(sql, "anything", via(reader)).status, "forbidden");
    equal(field(sql, tum, "status"), "submitted");
  },

  "over sync, a read connection's file edit is refused and uses up its number; a propose one's lands unheld":
    (sql, fixtures) => {
      const { role } = record(sql, fixtures);
      const before = getNote(sql, role)?.raw ?? "";
      const ENDS = ["", "2025-10-31", "2025-11-30"];
      const edit = (clientId: string, clientSeq: number): ClientMessage => ({
        type: "mutate",
        clientId,
        clientSeq,
        changeId: `${clientId}-${clientSeq}`,
        ackedUpTo: 0,
        noteId: role,
        baseRev: 1,
        change: { kind: "put", raw: before.replace(/^end: .*$/m, `end: ${ENDS[clientSeq]}`), base: before },
      });
      const sent = (connection: Connection, message: ClientMessage) => {
        const actor = `connection:${connection.id}`;
        const ctx = { actor, now: T0, readOnly: connection.level === "read" };
        return serve(sql, message, ctx, principalOf(connection)).replies;
      };

      const reader = connect(sql, { kind: "cli" }, T0);
      ok("connection" in restrict(sql, reader.id, { level: "read" }));
      const readOnly = getConnection(sql, reader.id);
      ok(readOnly);
      same(
        sent(readOnly, edit("reader", 1)).map((m) => (m.type === "result" ? [m.ok, m.error] : m.type)),
        [[false, "This connection can only read."]],
      );
      same(
        sent(readOnly, edit("reader", 2)).map((m) => (m.type === "result" ? m.clientSeq : m.type)),
        [2],
      );
      equal(getNote(sql, role)?.raw, before);

      const proposer = connect(sql, { kind: "cli" }, T0);
      same(
        sent(proposer, edit("proposer", 1)).map((m) => (m.type === "result" ? [m.ok, m.rev] : m.type)),
        [[true, 2]],
      );
      equal(field(sql, role, "end"), ENDS[1]);
      same(sql.all("SELECT id FROM proposals"), []);
    },

  "only the person decides a proposal; a connection withdraws only its own": (sql, fixtures) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    const other = granted(sql, { level: "write" });
    const held = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(writer)));
    equal(decide(sql, held.proposalId, "accept", via(writer)).status, "forbidden");
    equal(decide(sql, held.proposalId, "reject", via(writer)).status, "forbidden");
    equal(withdraw(sql, held.proposalId, via(other)).status, "invalid");
    equal(withdraw(sql, held.proposalId, human()).status, "invalid");
    equal(withdraw(sql, held.proposalId, via(writer)).status, "withdrawn");
    releaseDue(sql, T0 + 30 * DAY_MS);
    equal(field(sql, role, "end"), "2025-09-30");
    equal(decide(sql, held.proposalId, "accept", human()).status, "invalid");

    const rejected = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-11-30")]), via(writer)));
    same(decide(sql, rejected.proposalId, "reject", human()), { status: "rejected" });
    const accepted = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-12-31")]), via(writer)));
    applied(decide(sql, accepted.proposalId, "accept", human()));
    equal(field(sql, role, "end"), "2025-12-31");
    releaseDue(sql, T0 + 30 * DAY_MS);
    equal(field(sql, role, "end"), "2025-12-31");
  },

  "a held change meets newer edits: other fields let it apply, its own field makes it a conflict to pick": (
    sql,
    fixtures,
  ) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    const first = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(writer)));
    applied(mutate(sql, patchOf(sql, role, [set("org", "Acme Robotics GmbH")]), human()));
    releaseDue(sql, first.autoApplyAt ?? 0);
    same([field(sql, role, "end"), field(sql, role, "org")], ["2025-10-31", "Acme Robotics GmbH"]);

    const second = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-11-30")]), via(writer)));
    applied(mutate(sql, patchOf(sql, role, [set("end", "2025-12-15")]), human()));
    releaseDue(sql, second.autoApplyAt ?? 0);
    equal(field(sql, role, "end"), "2025-12-15");
    same(proposal(sql, second.proposalId), { status: "open", kind: "conflict", autoApplyAt: null });
    applied(decide(sql, second.proposalId, "accept", human()));
    equal(field(sql, role, "end"), "2025-11-30");

    const third = proposed(
      mutate(
        sql,
        patchOf(sql, role, [set("end", "2026-01-31"), set("org", "Acme Robotics GmbH")]),
        via(writer),
      ),
    );
    applied(mutate(sql, patchOf(sql, role, [set("org", "Acme Robotics AG")]), human()));
    releaseDue(sql, third.autoApplyAt ?? 0);
    same([field(sql, role, "end"), field(sql, role, "org")], ["2025-11-30", "Acme Robotics AG"]);
    equal(proposal(sql, third.proposalId)?.kind, "conflict");
  },

  "the site's list shows each open proposal with who made it and what it changes, and moves with every change":
    (sql, fixtures) => {
      const { role, ielts } = record(sql, fixtures);
      const writer = granted(sql, { level: "write", sensitive: true });
      const rev = proposalsRev(sql);
      const held = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(writer)));
      const secret = proposed(mutate(sql, patchOf(sql, ielts, [set("overall", 7.5)]), via(writer, T0 + 1)));
      ok(proposalsRev(sql) > rev);
      same(
        pending(sql, PERSON).map((p) => [p.id, p.kind, p.by, p.autoApplyAt, p.items.map((i) => i.path)]),
        [
          [held.proposalId, "change", "Kipi CLI", held.autoApplyAt, [ROLE]],
          [secret.proposalId, "change", "Kipi CLI", secret.autoApplyAt, [IELTS_OLD]],
        ],
      );
      same(pending(sql, PERSON)[0]?.items[0]?.patch.fields["end"], {
        before: "2025-09-30",
        after: "2025-10-31",
      });
      same(
        pending(sql, principalOf(granted(sql, {}))).map((p) => p.id),
        [held.proposalId],
      );

      applied(mutate(sql, patchOf(sql, role, [set("end", "2025-12-15")]), human()));
      const before = proposalsRev(sql);
      equal(decide(sql, held.proposalId, "accept", human()).status, "conflict");
      ok(proposalsRev(sql) > before);
      const [conflict] = pending(sql, PERSON);
      equal(conflict?.kind, "conflict");
      equal(conflict?.autoApplyAt, null);
      same(
        conflict?.items.map((i) => [i.noteId, i.baseRev, i.patch.fields["end"]]),
        [[role, getNote(sql, role)?.rev, { before: "2025-12-15", after: "2025-10-31" }]],
      );

      applied(decide(sql, held.proposalId, "accept", human()));
      equal(field(sql, role, "end"), "2025-10-31");
      const after = proposalsRev(sql);
      equal(withdraw(sql, secret.proposalId, via(writer)).status, "withdrawn");
      ok(proposalsRev(sql) > after);
      same(pending(sql, PERSON), []);
    },

  "bringing back a deleted held-type note with other values is held, and so is rewriting its body": (
    sql,
    fixtures,
  ) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    const text = getNote(sql, role)?.raw ?? "";
    applied(mutate(sql, { op: "delete", noteId: role, baseRev: 1 }, human()));
    const changed = text.replace("end: 2025-09-30", "end: 2025-12-31");
    proposed(mutate(sql, { op: "put", noteId: role, baseRev: 2, raw: changed }, via(writer)));
    equal(getNote(sql, role)?.deletedAt, T0);
    applied(mutate(sql, { op: "put", noteId: role, baseRev: 2, raw: text }, via(writer)));

    proposed(
      mutate(
        sql,
        patchOf(sql, role, [section("What I did", "Ran the whole robotics division.\n")]),
        via(writer),
      ),
    );
    applied(mutate(sql, patchOf(sql, role, [section("Next", "A second internship.\n")]), via(writer)));

    const withBody = (body: string): Mutation => {
      const note = getNote(sql, role);
      ok(note);
      return {
        op: "put",
        noteId: role,
        baseRev: note.rev,
        raw: note.raw.slice(0, splitNote(note.raw).bodyStart) + body,
      };
    };
    applied(mutate(sql, withBody("Led a team of 5"), human()));
    for (const body of [
      "Led a team of 50",
      "Led a team of 5 (declined)",
      "Led a team of 5\n(declined)",
      "Led a team of 5\n#1 of 3 teams, declined",
    ])
      proposed(mutate(sql, withBody(body), via(writer)));
    applied(mutate(sql, patchOf(sql, role, [set("floor", 3)]), via(writer)));
    applied(mutate(sql, withBody("Led a team of 5\n\nThen more."), via(writer)));
    applied(mutate(sql, withBody("Led a team of 5\n\nThen more.\n## Later\n"), via(writer)));
    applied(
      mutate(
        sql,
        withBody("Led a team of 5\n\nThen more.\n## Later\n\r\n\r\nWindows paragraph."),
        via(writer),
      ),
    );
  },

  "a released change applies only as it was held": (sql, fixtures) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    const run = { ...human(), runId: "run-2" };
    applied(mutate(sql, patchOf(sql, role, [set("title_short", "SWE"), set("team", "fleet")]), run));
    applied(mutate(sql, patchOf(sql, role, [set("title_short", "Intern")]), human()));
    const held = proposed(undoRun(sql, "run-2", via(writer)));
    applied(mutate(sql, patchOf(sql, role, [set("title_short", "SWE")]), human()));
    releaseDue(sql, held.autoApplyAt ?? 0);
    same([field(sql, role, "title_short"), field(sql, role, "team")], ["SWE", "fleet"]);
    same(proposal(sql, held.proposalId), { status: "open", kind: "change", autoApplyAt: null });
    equal(decide(sql, held.proposalId, "accept", human()).status, "invalid");
  },

  "a longer hold pushes back what is already waiting": (sql, fixtures) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    const held = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(writer)));
    ok("connection" in restrict(sql, writer.id, { holdDays: 10 }));
    releaseDue(sql, held.autoApplyAt ?? 0);
    equal(field(sql, role, "end"), "2025-09-30");
    equal(proposal(sql, held.proposalId)?.autoApplyAt, T0 + 10 * DAY_MS);
    const now = getConnection(sql, writer.id);
    ok(now);
    ok("connection" in grant(sql, { ...now, connectionId: now.id, sensitive: true, holdDays: 12 }, signed()));
    equal(proposal(sql, held.proposalId)?.autoApplyAt, T0 + 12 * DAY_MS);
  },

  "a held undo undoes only what the run had done when it was held": (sql, fixtures) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    const run = { ...via(writer), runId: "run-1" };
    applied(mutate(sql, patchOf(sql, role, [set("team", "fleet")]), run));
    const held = proposed(undoRun(sql, "run-1", via(writer)));
    applied(mutate(sql, patchOf(sql, role, [set("floor", 3)]), run));
    releaseDue(sql, held.autoApplyAt ?? 0);
    same([field(sql, role, "team"), field(sql, role, "floor")], [undefined, 3]);
  },

  "the person's review session covers accepting a proposal, as it covers their own edit": (sql, fixtures) => {
    const { ielts } = record(sql, fixtures);
    const verify = patchOf(sql, ielts, [set("verified", { by: "human", fields: ["overall"] })]);
    const verdict = mutate(sql, verify, human());
    ok(verdict.status === "needsApproval");
    const approved = recordApproval(sql, verdict.items, signed(), T0);
    ok("approvalId" in approved);
    applied(mutate(sql, verify, { ...human(), approvalId: approved.approvalId }));

    const proposer = granted(sql, { level: "propose", sensitive: true });
    const waiting = proposed(mutate(sql, patchOf(sql, ielts, [set("overall", 7.5)]), via(proposer)));
    equal(decide(sql, waiting.proposalId, "accept", human()).status, "needsApproval");
    const nonce = startReview(sql, [ielts], "human", T0);
    ok("review" in openReview(sql, nonce, "human", signed(), T0));
    applied(decide(sql, waiting.proposalId, "accept", { ...human(), review: nonce }));
    equal(field(sql, ielts, "overall"), 7.5);
  },

  "a held change whose connection is lowered or gone waits for the person": (sql, fixtures) => {
    const { role } = record(sql, fixtures);
    const writer = granted(sql, { level: "write" });
    const lowered = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-10-31")]), via(writer)));
    ok("connection" in restrict(sql, writer.id, { level: "propose" }));
    equal(proposal(sql, lowered.proposalId)?.autoApplyAt, null);
    releaseDue(sql, lowered.autoApplyAt ?? 0);
    equal(field(sql, role, "end"), "2025-09-30");
    same(proposal(sql, lowered.proposalId), { status: "open", kind: "change", autoApplyAt: null });

    const gone = granted(sql, { level: "write" });
    const orphan = proposed(mutate(sql, patchOf(sql, role, [set("end", "2025-11-30")]), via(gone)));
    disconnect(sql, gone.id);
    releaseDue(sql, orphan.autoApplyAt ?? 0);
    equal(field(sql, role, "end"), "2025-09-30");
    applied(decide(sql, orphan.proposalId, "accept", human()));
    equal(field(sql, role, "end"), "2025-11-30");
  },
};
