import { deepStrictEqual as same, equal, match, ok } from "node:assert/strict";

import { fromLinkedIn, fromVault, parseNote, ulid } from "@kipi/core";
import fc from "fast-check";

import {
  acceptAll,
  getNote,
  undoAccepted,
  callTool,
  connect,
  decide,
  getNoteByPath,
  getConnection,
  listNotes,
  migrate,
  mutate,
} from "../src/index.ts";
import type { Connection, NoteClass, Sql, ToolContext } from "../src/index.ts";
import type { Case, Fixture } from "./cases.ts";

const T0 = Date.UTC(2026, 11, 1);

const EXPORT = new Map([
  [
    "Positions.csv",
    `Company Name,Title,Description,Location,Started On,Finished On
Northvale University,Teaching Assistant,"Runs the weekly Compilers labs, for 120 students.","Dhaka, Bangladesh",Sep 2025,
Acme Robotics,Software Engineering Intern,Built the fleet telemetry dashboard and cut alert noise by a third.,"Dhaka, Bangladesh",Jul 2025,Sep 2025
`,
  ],
  [
    "Education.csv",
    `School Name,Start Date,End Date,Notes,Degree Name,Activities
Northvale University,2021,2025,Thesis on low-resource named entity recognition.,BSc Computer Science,Programming club
`,
  ],
  ["Skills.csv", "Name\nPython\nTypeScript\n"],
]);

const roleFrom = (
  start: string,
  org = "Acme Robotics",
  title = "Software Engineering Intern, Acme Robotics",
) => ({
  raw: `---\ntype: Role\ntitle: ${title}\norg: ${org}\nstart: "${start}"\n---\n`,
});

function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  for (const { path, raw } of fixtures) {
    if (path === "okf-base.yaml") sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", raw);
  }
  for (const { path, raw } of fixtures) {
    if (!path.endsWith(".md") || /verified:/.test(raw)) continue;
    const cls: NoteClass = /^(facts\/tests|people)\//.test(path) ? "sensitive" : "normal";
    const result = mutate(sql, { op: "create", path, raw, class: cls }, { actor: "human", now: T0 });
    ok(result.status === "applied", `${path}: ${JSON.stringify(result)}`);
  }
}

function connection(sql: Sql, level: Connection["level"], sensitive = false): Connection {
  const { id } = connect(sql, { kind: "cli" }, T0);
  sql.all("UPDATE connections SET level = ?, sensitive = ? WHERE id = ?", level, sensitive ? 1 : 0, id);
  const made = getConnection(sql, id);
  ok(made);
  return made;
}

const as = (made: Connection, extra: Partial<ToolContext> = {}): ToolContext => ({
  actor: `connection:${made.id}`,
  connection: made,
  now: T0,
  ...extra,
});

type Result = {
  status: string;
  path?: string;
  of?: string;
  differs?: ReadonlyArray<string>;
  message?: string;
  proposal?: string;
  issues?: unknown;
};

function importing(sql: Sql, ctx: ToolContext, args: object): Array<Result> {
  const answer = callTool(sql, "import", args, ctx);
  ok(answer.ok, JSON.stringify(answer));
  const value = answer.value;
  ok("results" in value, JSON.stringify(value));
  return value.results;
}

const plan = fromLinkedIn(EXPORT);
const args = { notes: plan.notes, inbox: plan.inbox.map(({ text }) => ({ text })) };

const openProposals = (sql: Sql) =>
  sql.all<{ id: string }>("SELECT id FROM proposals WHERE status = 'open' ORDER BY id").map((p) => p.id);

const copy = (cgpa: number, more = "") =>
  `---\ntype: Education\ntitle: BSc (old copy)\ninstitution: northvale university\ndegree: BSc Computer Science\ncgpa: ${cgpa}\n${more}---\n`;

const noteOf = (name: string, r: string): { raw: string; path?: string; sensitive?: boolean } => {
  const at = (path: string, fields: string, body = "") => ({
    path: `${r}/${path}`,
    raw: `---\n${fields}---\n${body}`,
  });
  switch (name) {
    case "fact":
      return at("facts/a.md", `type: Fact\ntitle: Fact ${r}\ntags: [x]\n`);
    case "fact-nameless":
      return at("templates/t.md", "type: Fact\ntags: [template]\n", `Template ${r}\n`);
    case "fact-nameless-nowhere":
      return { raw: `---\ntype: Fact\ntags: [loose]\n---\nLoose ${r}\n` };
    case "role":
      return at("facts/roles/a.md", `type: Role\ntitle: Intern\norg: Acme ${r}\nstart: 2025-06-01\n`);
    case "role-again-other-kind":
      return at("old/role.md", `type: Role\ntitle: Intern\norg: acme ${r}\nstart: 2025-06-01\nkind: job\n`);
    case "role-no-start":
      return at("facts/roles/b.md", `type: Role\ntitle: Volunteer\norg: Library ${r}\n`);
    case "education":
      return at(
        "facts/education/a.md",
        `type: Education\ninstitution: Northvale ${r}\ndegree: BSc\ncgpa: 3.71\n`,
      );
    case "decision":
      return at("decisions/a.md", `type: Decision\ntitle: Decision ${r}\n`);
    case "paper":
      return at("facts/papers/a.md", `type: Paper\ntitle: Paper ${r}\ndoi: "10.5555/${r}.1"\nposition: 1\n`);
    case "paper-doi-capitals":
      return at(
        "facts/papers/b.md",
        `type: Paper\ntitle: Camera ready ${r}\ndoi: "10.5555/${r.toUpperCase()}.1"\nposition: 2\n`,
      );
    case "no-type":
      return at("notes/page.md", `title: Page ${r}\n`);
    case "broken":
      return at("notes/broken.md", "type: [Role\n");
    default:
      return {
        ...at(
          "facts/tests/a.md",
          `type: TestScore\ntest: gre\noverall: 325\ndate: 2025-10-20\ntitle: GRE ${r}\n`,
        ),
        sensitive: true,
      };
  }
};

const nameless = (body: string) => ({ notes: [{ raw: `---\ntype: Fact\ntags: [x]\n---\n${body}` }] });

const pick = <T>(...values: Array<T>) => fc.constantFrom<T | undefined>(undefined, ...values);

const says = (fields: Record<string, string | number | undefined>, r: string) =>
  `---\ntype: Education\ninstitution: Northvale ${r}\ndegree: BSc Computer Science\n${Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([field, v]) => `${field}: ${JSON.stringify(v)}\n`)
    .join("")}---\n`;

const alike = (a: string | number | undefined, b: string | number | undefined) =>
  typeof a === "string" && typeof b === "string"
    ? a.trim().toLowerCase() === b.trim().toLowerCase()
    : a === b;

export const importCases: Record<string, Case> = {
  "a LinkedIn export is proposed for the person, even from a write-level connection, and the record's own roles and schools are left out":
    (sql, fixtures) => {
      record(sql, fixtures);
      const before = listNotes(sql).length;
      const results = importing(sql, as(connection(sql, "write", true)), args);
      same(
        results.map(({ status, path, of }) => [status, path, of]),
        [
          ["proposed", "facts/roles/teaching-assistant-northvale-university-2025.md", undefined],
          [
            "duplicate",
            "facts/roles/software-engineering-intern-acme-robotics-2025.md",
            "facts/roles/acme-intern-2025.md",
          ],
          [
            "duplicate",
            "facts/education/bsc-computer-science-northvale-university.md",
            "facts/education/bsc-northvale.md",
          ],
          ["applied", results[3]?.path, undefined],
        ],
      );
      const [proposal] = sql.all<{ autoApplyAt: number | null; actor: string }>(
        "SELECT autoApplyAt, actor FROM proposals WHERE status = 'open'",
      );
      equal(proposal?.autoApplyAt, null);
      equal(listNotes(sql).length, before + 1);
      equal(getNoteByPath(sql, results[3]?.path ?? "")?.type, "InboxItem");

      const accepted = decide(sql, results[0]?.proposal ?? "", "accept", { actor: "human", now: T0 + 1 });
      ok(accepted.status === "applied", JSON.stringify(accepted));
      const role = getNoteByPath(sql, "facts/roles/teaching-assistant-northvale-university-2025.md");
      ok(role);
      same(parseNote(role.raw).data, {
        type: "Role",
        title: "Teaching Assistant, Northvale University",
        org: "Northvale University",
        start: "2025-09",
        current: true,
        id: role.id,
      });
      same(
        importing(sql, as(connection(sql, "write")), args).map((r) => r.status),
        ["duplicate", "duplicate", "forbidden", "duplicate"],
      );
    },

  "importing the same export again changes nothing: open proposals and inbox items count as already there": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const ctx = as(connection(sql, "propose", true));
    importing(sql, ctx, args);
    const proposals = openProposals(sql);
    const notes = listNotes(sql).length;
    const again = importing(sql, ctx, args);
    same(
      again.map((r) => r.status),
      ["duplicate", "duplicate", "duplicate", "duplicate"],
    );
    same(openProposals(sql), proposals);
    equal(listNotes(sql).length, notes);
  },

  "an OKF vault's notes keep their ids, paths and bytes, and land sensitive in a sensitive area": (
    sql,
    fixtures,
  ) => {
    migrate(sql);
    const vault = fromVault(new Map(fixtures.map(({ path, raw }) => [path, raw])));
    const results = importing(sql, as(connection(sql, "propose", true)), { notes: vault.notes });
    ok(results.length > 0 && results.every((r) => r.status === "proposed"), JSON.stringify(results));
    for (const result of results) {
      const accepted = decide(sql, result.proposal ?? "", "accept", { actor: "human", now: T0 + 1 });
      ok(accepted.status === "applied", `${result.path}: ${JSON.stringify(accepted)}`);
    }
    for (const draft of vault.notes) {
      const note = getNoteByPath(sql, draft.path);
      ok(note, draft.path);
      equal(note.raw, draft.raw, draft.path);
      equal(note.id, parseNote(draft.raw).data["id"]);
      const sensitive = ["people/", "facts/tests/", "facts/education/", "documents/transcript"].some((at) =>
        draft.path.startsWith(at),
      );
      same(
        [note.class, draft.sensitive === true],
        [sensitive ? "sensitive" : "normal", sensitive],
        draft.path,
      );
    }
    const ielts = fixtures.find((f) => f.path === "facts/tests/ielts-2026-11.md");
    equal(
      getNoteByPath(sql, "facts/tests/ielts-2026-11.md")?.raw,
      ielts?.raw.replace(/^verified: .*\n/m, ""),
    );
  },

  "accepting an import in one go brings in every note but the ones that still need the person, and says why":
    (sql, fixtures) => {
      record(sql, fixtures);
      const ctx = as(connection(sql, "write", true));
      const good = importing(sql, ctx, {
        notes: ["a", "b", "c"].map((name) => ({
          path: `facts/${name}.md`,
          raw: `---\ntype: Fact\ntitle: Fact ${name}\n---\n`,
        })),
      }).map((result) => result.proposal ?? "");
      const role = getNoteByPath(sql, "facts/roles/acme-intern-2025.md");
      ok(role);
      const patch = (value: string) =>
        mutate(
          sql,
          { op: "patch", noteId: role.id, baseRev: role.rev, ops: [{ op: "set", path: ["title"], value }] },
          { ...ctx, connection: { ...ctx.connection!, level: "propose" } },
        );
      const stale = patch("Robotics Intern");
      ok(stale.status === "proposed", JSON.stringify(stale));
      const edited = mutate(
        sql,
        {
          op: "patch",
          noteId: role.id,
          baseRev: role.rev,
          ops: [{ op: "set", path: ["title"], value: "Mine" }],
        },
        { actor: "human", now: T0 },
      );
      equal(edited.status, "applied");
      const human = { actor: "human", now: T0 + 1 };
      const unseen = importing(sql, ctx, { notes: [roleFrom("2024-03", "Lab", "Helper")] })[0]?.proposal;

      const refused = acceptAll(sql, good, ctx);
      ok("status" in refused && refused.status === "forbidden");
      equal(getNoteByPath(sql, "facts/a.md"), undefined);

      const [first = "", ...rest] = good;
      const shown = [first, first, stale.proposalId, ...rest];
      const result = acceptAll(sql, shown, human);
      ok("accepted" in result);
      equal(result.accepted, 3);
      same(
        result.left.map(({ id }) => id),
        [stale.proposalId],
      );
      match(result.left[0]?.why ?? "", /conflict for you to pick/);
      for (const name of ["a", "b", "c"]) ok(getNoteByPath(sql, `facts/${name}.md`), name);
      equal(getNoteByPath(sql, role.path)?.title, "Mine");
      same(new Set(openProposals(sql)), new Set([stale.proposalId, unseen]));

      const again = acceptAll(sql, shown, human);
      ok("accepted" in again);
      same([again.accepted, again.left.length], [0, 1]);
      match(again.left[0]?.why ?? "", /yours to pick/);
      equal(getNoteByPath(sql, role.path)?.title, "Mine");
    },

  "accepting in one go never deletes a note, and changes only as many existing ones as one change may": (
    sql,
  ) => {
    migrate(sql);
    const { connection: made } = as(connection(sql, "propose"));
    const agent = { actor: `connection:${made?.id}`, now: T0, connection: made! };
    const human = { actor: "human", now: T0 };
    const notes = Array.from({ length: 23 }, (_, n) => {
      const id = ulid(T0 + n);
      const raw = `---\nid: ${id}\ntype: Fact\ntitle: Fact ${n}\n---\n`;
      equal(
        mutate(sql, { op: "create", path: `facts/${n}.md`, raw, class: "normal" }, human).status,
        "applied",
      );
      return id;
    });
    const [doomed = "", ...rest] = notes;
    const asked = [
      mutate(sql, { op: "delete", noteId: doomed, baseRev: 1 }, agent),
      ...rest.map((noteId) =>
        mutate(
          sql,
          { op: "patch", noteId, baseRev: 1, ops: [{ op: "set", path: ["title"], value: "New" }] },
          agent,
        ),
      ),
    ].map((result) => {
      ok(result.status === "proposed", JSON.stringify(result));
      return result.proposalId;
    });
    const first = acceptAll(sql, asked, human);
    ok("accepted" in first);
    same([first.accepted, first.left.length], [20, 3]);
    match(first.left[0]?.why ?? "", /deletes a note/);
    match(first.left[1]?.why ?? "", /Up to 20/);
    const second = acceptAll(sql, asked, human);
    ok("accepted" in second);
    same([second.accepted, second.left.map(({ id }) => id)], [2, asked.slice(0, 1)]);
    equal(getNoteByPath(sql, "facts/0.md")?.deletedAt, null);
  },

  "one press takes back what one press accepted: files go back where they were, and nothing accepted before moves":
    (sql) => {
      migrate(sql);
      const { connection: made } = as(connection(sql, "propose"));
      const agent = { actor: `connection:${made?.id}`, now: T0, connection: made! };
      const human = { actor: "human", now: T0 };
      const doc = (n: number) => {
        const id = ulid(T0 + n);
        const raw = `---\nid: ${id}\ntype: Document\ntitle: File ${n}\n---\n`;
        equal(
          mutate(sql, { op: "create", path: `unorganized/${n}.md`, raw, class: "normal" }, human).status,
          "applied",
        );
        return id;
      };
      const [one, two, three] = [doc(1), doc(2), doc(3)];
      const moving = (noteId: string, to: string, runId?: string) => {
        const asked = { ...agent, ...(runId !== undefined && { runId }) };
        const result = mutate(sql, { op: "move", noteId, baseRev: 1, path: to }, asked);
        ok(result.status === "proposed", JSON.stringify(result));
        return result.proposalId;
      };
      const shared = ulid(T0 + 50);
      const before = moving(one, "documents/one.md", shared);
      ok("accepted" in acceptAll(sql, [before], human));
      const press = acceptAll(
        sql,
        [moving(two, "documents/two.md"), moving(three, "documents/three.md", shared)],
        human,
      );
      ok("accepted" in press);
      same(
        [press.accepted, press.runs.length],
        [2, 1],
        "a run begun before this press isn't its to take back",
      );
      ok("status" in undoAccepted(sql, press.runs, agent));
      same(undoAccepted(sql, press.runs, human), { undone: 1, left: 0 });
      same(
        [one, two, three].map((id) => getNote(sql, id)?.path),
        ["documents/one.md", "unorganized/2.md", "documents/three.md"],
      );
      same(undoAccepted(sql, [ulid(T0 + 99)], human), { undone: 0, left: 1 });

      const facts = importing(
        sql,
        { ...agent, ...as(made!) },
        {
          notes: Array.from({ length: 7 }, (_, n) => ({ raw: `---\ntype: Fact\ntitle: New ${n}\n---\n` })),
        },
      ).map(({ proposal = "" }) => proposal);
      const added = acceptAll(sql, facts, human);
      ok("accepted" in added);
      const gone = undoAccepted(sql, added.runs, human);
      ok(
        "undone" in gone && gone.left > 0,
        "making many notes isn't undone in one press, as that deletes them",
      );
    },

  "a vault note without an id gets one, at the end of its front-matter, and every other byte stays": (
    sql,
  ) => {
    migrate(sql);
    const raw = "---\ntype: Award\ntitle: Dean's List   # spring\n---\n# Dean's List\n\nTop 5%.\n";
    const [result] = importing(sql, as(connection(sql, "propose")), {
      notes: [{ raw, path: "facts/awards/deans-list.md" }],
    });
    ok(result?.status === "proposed", JSON.stringify(result));
    ok(decide(sql, result.proposal ?? "", "accept", { actor: "human", now: T0 + 1 }).status === "applied");
    const note = getNoteByPath(sql, "facts/awards/deans-list.md");
    ok(note);
    equal(
      note.raw,
      `---\ntype: Award\ntitle: Dean's List   # spring\nid: ${note.id}\n---\n# Dean's List\n\nTop 5%.\n`,
    );
  },

  "a second copy of an item that says something else is left out, and names what the two disagree on": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const [stale, agreeing] = importing(sql, as(connection(sql, "write", true)), {
      notes: [
        { path: "old/education copy.md", raw: copy(3.74, "scale: 4\n") },
        { path: "old/education again.md", raw: copy(3.82) },
      ],
    });
    equal(stale?.status, "duplicate");
    equal(stale?.of, "facts/education/bsc-northvale.md");
    same(stale?.differs, ["cgpa"]);
    same([agreeing?.status, agreeing?.differs], ["duplicate", undefined]);
    equal(openProposals(sql).length, 0);
  },

  "a role known to the month or the year is the role the record has to the day, and the other way round": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const ctx = as(connection(sql, "write"));
    const [month, year, other] = importing(sql, ctx, {
      notes: [roleFrom("2025-07"), roleFrom("2025"), roleFrom("2025-08")],
    });
    same([month?.status, month?.differs, year?.status], ["duplicate", undefined, "duplicate"]);
    equal(other?.status, "proposed");
    const [first, again] = importing(sql, ctx, {
      notes: [roleFrom("2024-03", "Lab", "Helper"), roleFrom("2024-03-09", "Lab", "Helper")],
    });
    same([first?.status, again?.status], ["proposed", "duplicate"]);
  },

  "a note with no title and no key is one item by where it is, so importing it again proposes nothing": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const template = { path: "templates/fact.md", raw: "---\ntype: Fact\ntags: [template]\n---\nFill in.\n" };
    const ctx = as(connection(sql, "write"));
    equal(importing(sql, ctx, { notes: [template] })[0]?.status, "proposed");
    same(
      importing(sql, ctx, { notes: [template] }).map(({ status, of }) => [status, of]),
      [["duplicate", "templates/fact.md"]],
    );
    equal(openProposals(sql).length, 1);
  },

  "a connection without the sensitive scope can't import a sensitive note, and is never told of a hidden one":
    (sql, fixtures) => {
      record(sql, fixtures);
      const okafor = fixtures.find((f) => f.path === "people/dr-okafor.md");
      ok(okafor);
      const raw = okafor.raw.replace(/^id: .*\n/m, "");
      const floor = as(connection(sql, "propose"));
      const [sensitive] = importing(sql, floor, {
        notes: [{ raw, path: "people/dr-okafor.md", sensitive: true }],
      });
      equal(sensitive?.status, "forbidden", JSON.stringify(sensitive));
      const notes = listNotes(sql).length;
      const [text] = importing(sql, floor, {
        inbox: [{ text: "IELTS re-mark: writing 7.5", sensitive: true }],
      });
      equal(text?.status, "forbidden", JSON.stringify(text));
      equal(listNotes(sql).length, notes);
      const [unmarked] = importing(sql, floor, { notes: [{ raw, path: "people/dr-okafor.md" }] });
      same([unmarked?.status, unmarked?.path], ["forbidden", "people/dr-okafor.md"]);
      const taken = "facts/education/bsc-northvale.md";
      equal(getNoteByPath(sql, taken)?.class, "sensitive");
      const [normal] = importing(sql, floor, {
        notes: [{ raw: "---\ntype: Fact\ntitle: Campus map\ntags: [x]\n---\n", path: taken }],
      });
      equal(normal?.status, "proposed", JSON.stringify(normal));
      ok(normal.path !== taken);
      const [seen] = importing(sql, as(connection(sql, "propose", true)), {
        notes: [{ raw, path: "people/dr-okafor.md", sensitive: true }],
      });
      same([seen?.status, seen?.of], ["duplicate", "people/dr-okafor.md"]);
    },

  "a note the record's types refuse comes back invalid, and a read-level or background connection imports nothing":
    (sql, fixtures) => {
      record(sql, fixtures);
      const [refused] = importing(sql, as(connection(sql, "write")), {
        notes: [
          {
            raw: "---\ntype: Role\ntitle: Founder, Example Labs\norg: Example Labs\n---\n",
            path: "facts/roles/founder.md",
          },
        ],
      });
      equal(refused?.status, "invalid", JSON.stringify(refused));
      const notes = listNotes(sql).length;
      for (const ctx of [as(connection(sql, "read")), as(connection(sql, "write"), { background: true })]) {
        const answer = callTool(sql, "import", args, ctx);
        ok(
          answer.ok && "status" in answer.value && answer.value.status === "forbidden",
          JSON.stringify(answer),
        );
      }
      equal(listNotes(sql).length, notes);
      same(openProposals(sql), []);
    },

  "text that was filed from the inbox isn't taken into it again, and a note with no name is proposed once": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const ctx = as(connection(sql, "write"));
    const cv = { inbox: [{ text: "A CV the person sent with kipi import.\n\nNadia Karim\n" }] };
    equal(importing(sql, ctx, cv)[0]?.status, "applied");
    const taken = callTool(sql, "inbox", {}, ctx);
    ok(taken.ok, JSON.stringify(taken));
    ok("items" in taken.value);
    const { lease, items } = taken.value;
    ok(callTool(sql, "inbox", { lease, done: items.map((item) => item.id) }, ctx).ok);
    equal(listNotes(sql, { type: "InboxItem" }).length, 0);

    const [again] = importing(sql, ctx, cv);
    same([again?.status, again?.of], ["duplicate", items[0]?.path]);
    match(String(again?.message), /filed or deleted since/);
    equal(listNotes(sql, { type: "InboxItem" }).length, 0);

    equal(importing(sql, ctx, nameless("No title, no path.\n"))[0]?.status, "proposed");
    equal(importing(sql, ctx, nameless("No title, no path.\n\n"))[0]?.status, "duplicate");
    equal(importing(sql, ctx, nameless("Something else.\n"))[0]?.status, "proposed");
    equal(openProposals(sql).length, 2);
  },

  "importing the same things again changes nothing, whatever they are, before and after the person decides and files":
    (sql) => {
      migrate(sql);
      const made = connect(sql, { kind: "cli" }, T0);
      sql.all("UPDATE connections SET level = 'write', sensitive = 1 WHERE id = ?", made.id);
      const writer = getConnection(sql, made.id);
      ok(writer);
      const ctx = as(writer);
      let round = 0;

      const kind = fc.constantFrom(
        "fact",
        "fact-nameless",
        "fact-nameless-nowhere",
        "role",
        "role-again-other-kind",
        "role-no-start",
        "education",
        "decision",
        "paper",
        "paper-doi-capitals",
        "no-type",
        "broken",
        "score",
      );
      const counts = () => ({
        notes: listNotes(sql).length,
        proposals: openProposals(sql).length,
        inbox: listNotes(sql, { type: "InboxItem" }).length,
      });

      fc.assert(
        fc.property(
          fc.array(kind, { maxLength: 8 }),
          fc.array(fc.constantFrom("cv", "skills"), { maxLength: 3 }),
          (kinds, texts) => {
            const r = `r${++round}`;
            const sent = {
              notes: kinds.map((name) => noteOf(name, r)),
              inbox: texts.map((text) => ({ text: `${text} of ${r}\n` })),
            };
            const first = importing(sql, ctx, sent);
            for (const result of first)
              ok(
                ["proposed", "applied", "duplicate", "invalid"].includes(result.status),
                JSON.stringify(result),
              );
            const againChangesNothing = (when: string) => {
              const before = counts();
              const again = importing(sql, ctx, sent);
              same(counts(), before, `${when}: ${JSON.stringify(sent)}`);
              again.forEach((result, i) =>
                equal(
                  result.status,
                  first[i]?.status === "invalid" ? "invalid" : "duplicate",
                  `${when}: ${JSON.stringify([sent.notes[i] ?? sent.inbox[i - sent.notes.length], result])}`,
                ),
              );
            };
            againChangesNothing("at once");
            for (const id of openProposals(sql))
              equal(decide(sql, id, "accept", { actor: "human", now: T0 }).status, "applied", id);
            againChangesNothing("after she accepted");
            const taken = callTool(sql, "inbox", { take: 20 }, ctx);
            ok(taken.ok, JSON.stringify(taken));
            ok("items" in taken.value);
            const { lease, items } = taken.value;
            if (items.length > 0)
              ok(callTool(sql, "inbox", { lease, done: items.map((item) => item.id) }, ctx).ok);
            againChangesNothing("after the inbox was filed");
          },
        ),
        { numRuns: 60, includeErrorInReport: true },
      );
    },

  "a note sent without a path gets a short plain file name from any title, and is found again by that title (property)":
    (sql) => {
      migrate(sql);
      const made = connect(sql, { kind: "cli" }, T0);
      sql.all("UPDATE connections SET level = 'write' WHERE id = ?", made.id);
      const writer = getConnection(sql, made.id);
      ok(writer);
      let round = 0;
      const title = fc.oneof(
        fc.constantFrom("Dean's List", "Société Générique", "নর্থভেল", "C++ / R&D", "2024"),
        fc
          .tuple(
            fc.constantFrom("-", "\u2013", " - ", "_", ".", "é", "A"),
            fc.integer({ min: 1, max: 30_000 }),
          )
          .map(([unit, n]) => unit.repeat(n)),
        fc
          .tuple(
            fc.constantFrom("Acme", "Z"),
            fc.constantFrom("-", "--", " - "),
            fc.integer({ min: 1, max: 20_000 }),
          )
          .map(([word, mark, n]) => `${word}${mark.repeat(n)}${word}`),
      );
      fc.assert(
        fc.property(title, (said) => {
          const named = `${said} r${++round}`;
          const sent = { notes: [{ raw: `---\ntype: Fact\ntitle: ${JSON.stringify(named)}\n---\n` }] };
          const [first] = importing(sql, as(writer), sent);
          equal(first?.status, "proposed", JSON.stringify(first));
          const [, file] = /^facts\/(.*)\.md$/.exec(first?.path ?? "") ?? [];
          ok(
            file !== undefined && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(file),
            String(first?.path).slice(0, 120),
          );
          ok(file.length <= 60 + "-abc123".length, file);
          same(
            importing(sql, as(writer), sent).map(({ status, of }) => [status, of]),
            [["duplicate", first?.path]],
          );
        }),
        { numRuns: 80, includeErrorInReport: true },
      );
    },

  "a second copy of an item names exactly the fields the two set differently, whatever they are (property)": (
    sql,
  ) => {
    migrate(sql);
    const made = connect(sql, { kind: "cli" }, T0);
    sql.all("UPDATE connections SET level = 'write', sensitive = 1 WHERE id = ?", made.id);
    const writer = getConnection(sql, made.id);
    ok(writer);
    let round = 0;
    const fields = fc.record({
      cgpa: pick(3.71, 3.74),
      scale: pick(4, 5),
      kind: pick("BSc", "bsc", " BSc ", "MSc"),
      end: pick("2025-06-30", "2025-07-01"),
      title: pick("BSc, Northvale", "Old copy"),
    });
    fc.assert(
      fc.property(fields, fields, (kept, other) => {
        const r = `r${++round}`;
        equal(
          importing(sql, as(writer), { notes: [{ path: `${r}/a.md`, raw: says(kept, r) }] })[0]?.status,
          "proposed",
        );
        const [second] = importing(sql, as(writer), { notes: [{ path: `${r}/b.md`, raw: says(other, r) }] });
        equal(second?.status, "duplicate", JSON.stringify(second));
        const differ = (["cgpa", "scale", "kind", "end"] as const).filter(
          (field) =>
            kept[field] !== undefined && other[field] !== undefined && !alike(kept[field], other[field]),
        );
        equal(JSON.stringify(second?.differs ?? []), JSON.stringify(differ), JSON.stringify([kept, other]));
      }),
      { numRuns: 150, includeErrorInReport: true },
    );
  },
};
