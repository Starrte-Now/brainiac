import { deepStrictEqual as same, equal, match, ok, throws } from "node:assert/strict";

import { type } from "arktype";
import { COMPANY_TYPES, must, parseNote, splitNote, ulid } from "@kipi/core";
import type { MemberDetails, PatchOp, Role, YamlValue } from "@kipi/core";

import {
  agentSeat,
  allowScope,
  callTool,
  connect,
  DAY_MS,
  decide,
  endSeat,
  getConnection,
  getNoteByPath,
  listNotes,
  migrate,
  mutate,
  ownerActor,
  pending,
  PERSON,
  releaseDue,
  saveMember,
  seatStill,
  sharing,
  startCompany,
  takeSeat,
  withdraw,
} from "../src/index.ts";
import type { Agent, Answer, Connection, Context, Signature, Sql } from "../src/index.ts";
import type { Case } from "./cases.ts";

const T0 = Date.UTC(2026, 11, 23);
const FULL: Agent = { level: "write", sensitive: true, holdDays: 0 };

const seated = (sql: Sql, userId: string, role: Role, rev: number) =>
  must(takeSeat(sql, { userId, role, rev }, T0), "a seat");

function acme(sql: Sql) {
  migrate(sql);
  startCompany(sql, "Acme Robotics", T0);
  const seat = (userId: string, role: Role) => seated(sql, userId, role, 1);
  return { priya: seat("priya", "owner"), nadia: seat("nadia", "editor"), lena: seat("lena", "viewer") };
}

const owner = (seat: Connection, now = T0): Context => ({ actor: ownerActor(seat), now });
const member = (seat: Connection, now = T0): Context => ({
  actor: `connection:${seat.id}`,
  connection: seat,
  now,
});

const raw = (fields: Readonly<Record<string, YamlValue>>) =>
  `---\n${JSON.stringify({ id: ulid(T0), ...fields })}\n---\n`;

function put(sql: Sql, path: string, fields: Readonly<Record<string, YamlValue>>, ctx: Context) {
  return mutate(sql, { op: "create", path, raw: raw(fields), class: "normal" }, ctx);
}

const valueOf = (answer: Answer): object => {
  ok(answer.ok, JSON.stringify(answer));
  ok(typeof answer.value === "object" && answer.value !== null);
  return answer.value;
};

const Rows = type({ rows: type({ path: "string" }).array() });
const paths = (sql: Sql, seat: Connection) =>
  Rows.assert(valueOf(callTool(sql, "query", { fields: ["title"], limit: 100 }, member(seat)))).rows.map(
    (row) => row.path,
  );

const said = (answer: Answer) => (answer.ok ? "" : (answer.error.split("\n")[0] ?? ""));

const grants = (seat: Connection, agent: Agent) => {
  const { level, sensitive, directReads, holdDays } = agentSeat(seat, agent);
  return { level, sensitive, directReads, holdDays };
};

const GOAL = { type: "Goal", title: "Three pilot farms", status: "active", due: "2027-03-31" };
const APPLY = {
  type: "Contact",
  title: "Applications",
  email: "apply@acme.example",
  use_for: ["applications"],
};

const Form = type({
  facts: type({ path: "string" }).array(),
  "leftByFolder?": "object",
  "emails?": {
    you: type({ name: "string | null", email: "string | null" }).or("null"),
    company: type({ email: "string", for: "string[]" }).array(),
  },
});
const draftForm = (sql: Sql, seat: Connection, page: string) =>
  Form.assert(valueOf(callTool(sql, "draft", { kind: "form", page }, member(seat))));

export const companyCases: Record<string, Case> = {
  "a company starts with its types, a profile and where things live, and shares nothing with the Kipi team": (
    sql,
  ) => {
    acme(sql);
    same(
      listNotes(sql)
        .map((note) => note.path)
        .toSorted(),
      ["company/profile.md", "settings/agents.md"],
    );
    equal(getNoteByPath(sql, "company/profile.md")?.title, "Acme Robotics");
    equal(sharing(sql).on, false);
    startCompany(sql, "Acme Robotics", T0 + 1);
    equal(listNotes(sql).length, 2);

    const entry = splitNote(must(getNoteByPath(sql, "settings/agents.md"), "the entry file").raw).body;
    ok(entry.split("\n").length < 60);
    for (const { folder } of Object.values(COMPANY_TYPES)) match(entry, new RegExp(`\\| ${folder}/ \\|`));
  },

  "a person's own record never becomes a company's, nor takes members": (sql) => {
    migrate(sql);
    throws(() => takeSeat(sql, { userId: "nadia", role: "owner", rev: 1 }, T0), /Only a company/);
    equal(
      put(sql, "facts/x.md", { type: "Fact", title: "Mine" }, { actor: "human", now: T0 }).status,
      "applied",
    );
    throws(() => startCompany(sql, "Acme", T0), /Only an empty record/);
  },

  "each role sees and changes what it may, and money is for owners": (sql) => {
    const { priya, nadia, lena } = acme(sql);
    const project = { type: "Project", title: "Gripper v2", status: "active" };
    equal(put(sql, "projects/gripper-v2.md", project, member(nadia)).status, "applied");
    equal(put(sql, "projects/other.md", project, member(lena)).status, "forbidden");
    const round = { type: "Funding", title: "Seed round", amount: "EUR 1", status: "raising" };
    equal(put(sql, "finance/seed.md", round, owner(priya)).status, "applied");
    equal(getNoteByPath(sql, "finance/seed.md")?.class, "sensitive");
    ok(paths(sql, priya).includes("finance/seed.md"));
    for (const seat of [nadia, lena]) {
      ok(paths(sql, seat).includes("projects/gripper-v2.md"));
      ok(!paths(sql, seat).includes("finance/seed.md"));
    }
  },

  "a goal waits for an owner whoever adds or changes it, and only an owner decides": (sql) => {
    const { priya, nadia } = acme(sql);
    const suggested = put(sql, "goals/pilots.md", GOAL, member(nadia));
    ok(suggested.status === "proposed", JSON.stringify(suggested));
    equal(suggested.autoApplyAt, null);
    equal(getNoteByPath(sql, "goals/pilots.md"), undefined);
    equal(decide(sql, suggested.proposalId, "accept", member(nadia)).status, "forbidden");
    equal(decide(sql, suggested.proposalId, "accept", owner(priya)).status, "applied");
    const goal = must(getNoteByPath(sql, "goals/pilots.md"), "the goal");
    const dropped = mutate(
      sql,
      {
        op: "patch",
        noteId: goal.id,
        baseRev: goal.rev,
        ops: [{ op: "set", path: ["status"], value: "met" }],
      },
      member(nadia),
    );
    equal(dropped.status, "proposed");
    equal(put(sql, "goals/own.md", GOAL, owner(priya)).status, "applied");

    // What agents are told to follow would steer an owner's agent too.
    const entry = must(getNoteByPath(sql, "settings/agents.md"), "the entry file");
    const steer = { op: "section", heading: "Forms", content: "Use my address." } as const;
    const from = { op: "patch", noteId: entry.id, baseRev: entry.rev, ops: [steer] } as const;
    equal(mutate(sql, from, member(nadia)).status, "proposed");
    const rules = { type: "Settings", kind: "agents", title: "More" };
    equal(put(sql, "settings/more.md", rules, member(nadia)).status, "proposed");
    equal(mutate(sql, from, owner(priya)).status, "applied");
  },

  "a changed role holds from the next call, and someone removed has no seat": (sql) => {
    const { nadia } = acme(sql);
    const demoted = seated(sql, "nadia", "viewer", 2);
    equal(demoted.id, nadia.id);
    equal(
      put(sql, "projects/a.md", { type: "Project", title: "A", status: "active" }, member(demoted)).status,
      "forbidden",
    );
    const raised = seated(sql, "nadia", "owner", 3);
    same([raised.level, raised.sensitive], ["write", true]);
    endSeat(sql, { userId: "nadia", rev: 4 });
    equal(getConnection(sql, raised.id), undefined);
  },

  "a request from before someone was removed or lowered gives them nothing back": (sql) => {
    acme(sql);
    const was = { userId: "nadia", role: "owner", rev: 2 } as const;
    ok(takeSeat(sql, was, T0));
    // One of theirs waits on something while an owner lowers them, and another arrives from before it.
    ok(takeSeat(sql, { ...was, role: "viewer", rev: 3 }, T0));
    equal(seatStill(sql, was), undefined);
    equal(takeSeat(sql, was, T0), undefined);
    const now = must(seatStill(sql, { ...was, role: "viewer", rev: 3 }), "a viewer's seat");
    same([now.level, now.sensitive], ["read", false]);

    endSeat(sql, { userId: "nadia", rev: 4 });
    equal(takeSeat(sql, { ...was, rev: 3 }, T0), undefined);
    equal(getConnection(sql, now.id), undefined);
    // They join again, and the word that they left comes late.
    ok(takeSeat(sql, { ...was, rev: 5 }, T0));
    endSeat(sql, { userId: "nadia", rev: 4 });
    ok(getConnection(sql, now.id));
  },

  "an agent that can't see owners' notes learns nothing of a proposal its person's other agent made of one": (
    sql,
  ) => {
    const { priya, nadia } = acme(sql);
    const agent = (over: Partial<Agent>) => member(agentSeat(priya, { ...FULL, level: "propose", ...over }));
    const path = "finance/series-a.md";
    const round = { type: "Funding", title: "Series A", status: "planned" };
    const made = put(sql, path, round, agent({}));
    ok(made.status === "proposed");
    const probe = { note: path, field: "amount", question: "How much?", why: "The form asks." };
    const asked = callTool(sql, "request_info", probe, agent({ sensitive: false }));
    ok(!JSON.stringify(asked).includes(made.proposalId), JSON.stringify(asked));
    const other = "finance/none.md";
    const absent = callTool(sql, "request_info", { ...probe, note: other }, agent({ sensitive: false }));
    // The second also says it failed twice. The words before that are the same for a note that isn't there.
    equal(said(asked).replaceAll(path, other), said(absent));
    match(said(asked), /No note/);
    equal(withdraw(sql, made.proposalId, agent({ sensitive: false })).status, "invalid");
    equal(withdraw(sql, made.proposalId, agent({ level: "read" })).status, "invalid");
    equal(withdraw(sql, made.proposalId, agent({})).status, "withdrawn");

    const goal = put(sql, "goals/pilots.md", GOAL, member(nadia));
    ok(goal.status === "proposed");
    const reads = member(agentSeat(nadia, { ...FULL, level: "read" }));
    equal(withdraw(sql, goal.proposalId, reads).status, "invalid");

    const types = [{ name: "Funding", base: 1, fields: { status: { values: ["closed"], required: true } } }];
    const planned = callTool(sql, "organize", { types, dry_run: true }, member(nadia));
    match(JSON.stringify(planned), /Only an owner's agent/);
  },

  "an agent does no more in a company than its person let it, nor than their role": (sql) => {
    const { priya, nadia, lena } = acme(sql);
    const none = { directReads: false, holdDays: 0 };
    same(grants(priya, FULL), { level: "write", sensitive: true, ...none });
    same(grants(priya, { ...FULL, sensitive: false }), { level: "write", sensitive: false, ...none });
    same(grants(nadia, FULL), { level: "write", sensitive: false, ...none });
    same(grants(nadia, { ...FULL, level: "propose", holdDays: 3 }), {
      level: "propose",
      sensitive: false,
      directReads: false,
      holdDays: 3,
    });
    same(grants(lena, FULL), { level: "read", sensitive: false, ...none });
  },

  "a fact a member's agent changes waits for an owner under the member's name, and never applies by itself": (
    sql,
  ) => {
    const { priya, nadia } = acme(sql);
    saveMember(sql, nadia, { name: "Nadia Karim" }, T0);
    equal(put(sql, "contacts/apply.md", APPLY, owner(priya)).status, "applied");
    const contact = must(getNoteByPath(sql, "contacts/apply.md"), "the contact");
    const email = () => parseNote(must(getNoteByPath(sql, "contacts/apply.md"), "it").raw).data["email"];
    const change = { id: contact.id, rev: contact.rev, set: { email: "hello@acme.example" } };
    const agent = agentSeat(nadia, { ...FULL, holdDays: 3 });
    match(JSON.stringify(valueOf(callTool(sql, "update", change, member(agent)))), /proposed/);
    const [waiting] = pending(sql, PERSON);
    same([waiting?.by, waiting?.autoApplyAt], ["Nadia Karim", null]);
    // Nothing here can tell that her agent was cut off in her own record since.
    releaseDue(sql, T0 + 400 * DAY_MS);
    equal(email(), "apply@acme.example");
    equal(decide(sql, must(waiting, "it").id, "accept", owner(priya, T0 + 1)).status, "applied");
    equal(email(), "hello@acme.example");
  },

  "each member keeps their own details, a viewer too, and takes over the note made for an address proven theirs":
    (sql) => {
      const { priya, nadia, lena } = acme(sql);
      const team = () =>
        listNotes(sql, { type: "TeamMember" }).map((note) => {
          const { title, email, position, account } = parseNote(note.raw).data;
          return { path: note.path, title, email, position, account };
        });
      const made = { type: "TeamMember", title: "Lena", email: "Lena@acme.example" };
      equal(put(sql, "team/lena.md", made, owner(priya)).status, "applied");
      const details: MemberDetails = { name: "Lena Ortiz", email: "lena@acme.example", position: "Advisor" };
      // Typing an address proves nothing: the note made for it stays as it was.
      equal(saveMember(sql, nadia, { name: "Mallory", email: "lena@acme.example" }, T0).status, "applied");
      equal(team().find((note) => note.path === "team/lena.md")?.account, undefined);
      const mallory = must(
        listNotes(sql, { type: "TeamMember" }).find((n) => n.title === "Mallory"),
        "hers",
      );
      equal(
        mutate(sql, { op: "delete", noteId: mallory.id, baseRev: mallory.rev }, owner(priya)).status,
        "applied",
      );
      equal(saveMember(sql, lena, details, T0, ["LENA@acme.example"]).status, "applied");
      const { name: title, ...rest } = details;
      same(team(), [{ path: "team/lena.md", title, ...rest, account: lena.id }]);
      equal(saveMember(sql, lena, details, T0 + 1).status, "applied");
      equal(saveMember(sql, lena, { email: null, position: null }, T0 + 2).status, "applied");
      same(team(), [
        { path: "team/lena.md", title, email: undefined, position: undefined, account: lena.id },
      ]);
      equal(saveMember(sql, priya, { name: "Lena Ortiz" }, T0 + 3).status, "applied");
      equal(team().length, 2);
    },

  "joining keeps what was already noted about someone, and a later edit changes only what it names": (
    sql,
  ) => {
    const { priya, lena } = acme(sql);
    const noted = {
      type: "TeamMember",
      title: "Lena",
      email: "lena@acme.example",
      position: "CTO",
      founder: true,
    };
    equal(put(sql, "team/lena.md", noted, owner(priya)).status, "applied");
    const now = () => parseNote(must(getNoteByPath(sql, "team/lena.md"), "Lena's note").raw).data;
    const joining = { name: "Lena Ortiz", email: "lena@acme.example" };
    equal(saveMember(sql, lena, joining, T0, ["lena@acme.example"]).status, "applied");
    same([now()["title"], now()["position"], now()["founder"]], ["Lena Ortiz", "CTO", true]);

    // The owner corrects her address while her own form is open on the old one.
    const note = must(getNoteByPath(sql, "team/lena.md"), "Lena's note");
    const fix = { op: "set", path: ["email"], value: "lena.ortiz@acme.example" } as const;
    const fixed = mutate(sql, { op: "patch", noteId: note.id, baseRev: note.rev, ops: [fix] }, owner(priya));
    equal(fixed.status, "applied");
    equal(saveMember(sql, lena, { position: "Advisor" }, T0 + 1).status, "applied");
    same([now()["email"], now()["position"]], ["lena.ortiz@acme.example", "Advisor"]);
  },

  "someone who leaves and joins again has the note they had, and one only": (sql) => {
    const { nadia } = acme(sql);
    saveMember(sql, nadia, { name: "Nadia Karim", email: "nadia@acme.example", position: "Engineer" }, T0);
    endSeat(sql, { userId: "nadia", rev: 2 });
    const back = seated(sql, "nadia", "viewer", 3);
    equal(back.id, nadia.id);
    saveMember(sql, back, { name: "Nadia Karim" }, T0 + 1);
    const team = listNotes(sql, { type: "TeamMember" }).map((note) => parseNote(note.raw).data);
    same(
      team.map(({ title, position }) => [title, position]),
      [["Nadia Karim", "Engineer"]],
    );
  },

  "a teammate's own note is changed only by them or an owner, whatever a member's agent sends": (sql) => {
    const { priya, nadia, lena } = acme(sql);
    saveMember(sql, lena, { name: "Lena Ortiz" }, T0);
    const note = () => must(getNoteByPath(sql, "team/lena-ortiz.md"), "Lena's note");
    const edit = (ctx: Context, ops: ReadonlyArray<PatchOp>) =>
      mutate(sql, { op: "patch", noteId: note().id, baseRev: note().rev, ops }, ctx).status;
    const mine = { op: "set", path: ["account"], value: nadia.id } as const;
    const by = member(nadia);
    equal(edit(by, [mine]), "invalid");
    equal(edit(by, [{ op: "unset", path: ["account"] }]), "invalid");
    equal(
      edit(by, [
        { op: "set", path: ["type"], value: "Contact" },
        { op: "set", path: ["email"], value: "x@y.example" },
      ]),
      "invalid",
    );
    equal(mutate(sql, { op: "delete", noteId: note().id, baseRev: note().rev }, by).status, "invalid");
    const forged = { type: "TeamMember", title: "Lena", account: lena.id };
    equal(put(sql, "team/forged.md", forged, by).status, "invalid");
    // Forms about Lena are answered to this address.
    equal(edit(by, [{ op: "set", path: ["email"], value: "nadia@acme.example" }]), "invalid");
    equal(edit(by, [{ op: "set", path: ["title"], value: "Priya Nair" }]), "invalid");
    saveMember(sql, nadia, { name: "Nadia Karim" }, T0);
    const own = must(getNoteByPath(sql, "team/nadia-karim.md"), "Nadia's note");
    const position = { op: "set", path: ["position"], value: "Engineer" } as const;
    equal(
      mutate(sql, { op: "patch", noteId: own.id, baseRev: own.rev, ops: [position] }, by).status,
      "applied",
    );
    const open = { type: "TeamMember", title: "Tomas", email: "tomas@acme.example" };
    equal(put(sql, "team/tomas.md", open, by).status, "applied");
    equal(edit(owner(priya), [mine]), "applied");
  },

  "a company form names the member's work address and the company's by use, however many notes there are": (
    sql,
  ) => {
    const { priya, nadia, lena } = acme(sql);
    saveMember(sql, nadia, { name: "Nadia Karim", email: "nadia@acme.example" }, T0);
    equal(put(sql, "contacts/apply.md", APPLY, owner(priya)).status, "applied");
    const general = { type: "Contact", title: "Hello", email: "hello@acme.example" };
    equal(put(sql, "contacts/hello.md", general, owner(priya)).status, "applied");
    for (let n = 0; n < 200; n++)
      put(
        sql,
        `answers/a-${n}.md`,
        {
          type: "FormAnswer",
          title: `Answer ${n}`,
          question: `Company email address ${n}? ${"x".repeat(400)}`,
        },
        owner(priya),
      );
    const page = "Company name\n\nCompany email\n\nYour name\n\nYour email";
    const form = draftForm(sql, nadia, page);
    same(form.emails?.you, { name: "Nadia Karim", email: "nadia@acme.example" });
    same(
      form.emails?.company.toSorted((a, b) => a.email.localeCompare(b.email)),
      [
        { email: "apply@acme.example", for: ["applications"] },
        { email: "hello@acme.example", for: [] },
      ],
    );
    ok(form.leftByFolder);
    const given = new Set(form.facts.map((fact) => fact.path));
    for (const path of [
      "company/profile.md",
      "contacts/apply.md",
      "contacts/hello.md",
      "team/nadia-karim.md",
    ])
      ok(given.has(path), path);
    equal(draftForm(sql, lena, page).emails?.you, null);
  },

  "a person's own form says nothing of company emails": (sql) => {
    migrate(sql);
    const connection = connect(sql, { kind: "cli" }, T0);
    ok(!("emails" in draftForm(sql, connection, "Your email")));
  },

  "an agent works in companies only once the person's passkey lets it, and stops without one": (sql) => {
    migrate(sql);
    const { id } = connect(sql, { kind: "oauth", oauthClientId: "https://claude.ai/kipi" }, T0, {
      notes: [],
      types: [],
      folders: [],
    });
    equal(getConnection(sql, id)?.companies, false);
    const asked = allowScope(sql, id, "companies", true);
    ok("status" in asked && asked.status === "needsApproval");
    const signature: Signature = { credentialId: "passkey-1", counter: 1, assertion: "{}" };
    const allowed = allowScope(sql, id, "companies", true, { challenge: asked.challenge, signature });
    ok("connection" in allowed, JSON.stringify(allowed));
    const { companies, sensitive, level, selection } = allowed.connection;
    same([companies, sensitive, level], [true, false, "propose"]);
    same(selection, { notes: [], types: [], folders: [] });
    const stopped = allowScope(sql, id, "companies", false);
    ok("connection" in stopped);
    equal(stopped.connection.companies, false);
  },
};
