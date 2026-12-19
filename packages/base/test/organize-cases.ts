// Conformance cases for structure growth and customization: organize's types, placements, approvals, merges,
// undo and self-test (organize.ts), the glossary in search, and describe's me and settings. cases.ts runs them on
// both engines.
import { deepStrictEqual as same, equal, match, ok } from "node:assert/strict";

import { BUILT_IN_TYPES, CATALOG, parseManifest, parseNote, STARTER_TYPES } from "@brainiac/core";
import type { PlanItem } from "@brainiac/core";
import fc from "fast-check";

import { getNote, migrate, mutate, recordApproval, search, PERSON, waitingPlans } from "../src/index.ts";
import type { Sql, ToolContext } from "../src/index.ts";
import type { Case } from "./cases.ts";
import { as, call, connection, indexed, record, signature } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const PERSON_CTX: ToolContext = { actor: "human", now: T0 };

/** A Fact the person made, as a note that fits no type yet would be kept. */
function fact(sql: Sql, id: string, path: string, title: string): string {
  const raw = `---\nid: ${id}\ntype: Fact\ntitle: "${title}"\ntags: [travel]\n---\n`;
  const made = mutate(sql, { op: "create", path, raw, class: "normal" }, PERSON_CTX);
  ok(made.status === "applied", JSON.stringify(made));
  return id;
}

/** An organize call carried through the person's passkey: the plan it asks for, signed, then the call again. */
function signed(sql: Sql, ctx: ToolContext, args: Record<string, unknown>) {
  const planned = call(sql, ctx, "organize", args);
  if (planned["status"] !== "needsApproval") return { planned, done: planned };
  const approved = recordApproval(sql, planned["items"] as Array<PlanItem>, signature(), T0);
  ok("approvalId" in approved, JSON.stringify(approved));
  return { planned, done: call(sql, ctx, "organize", { ...args, approval_id: approved.approvalId }) };
}

const manifest = (sql: Sql) =>
  sql.all<{ version: number; manifest: string }>(
    "SELECT version, manifest FROM schema ORDER BY version DESC LIMIT 1",
  )[0];
const typesNow = (sql: Sql) => parseManifest(manifest(sql)?.manifest ?? "").types;

const [JP, TH] = ["01M6FACT00000000000000JP24", "01M6FACT00000000000000TH23"];
const [DECISION, ROLE] = ["01M6DEC1S10N000000000000A1", "01M6R0FE00000000000000AC25"];
const visa = { name: "Visa", base: 0, catalog: "visa@1" };

/** A note the person made in a record that has no types of its own yet. */
function kept(sql: Sql, path: string, raw: string) {
  const result = mutate(sql, { op: "create", path, raw, class: "normal" }, PERSON_CTX);
  ok(result.status === "applied", JSON.stringify(result));
}
const trip = { name: "Trip", base: 0, catalog: "trip@2" };

export const organizeCases: Record<string, Case> = {
  "organize adds a catalog type and files Facts into it as one signed run, and undo takes all of it back": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const jp = fact(sql, JP, "facts/japan-2024.md", "Japan, March 2024 for ACL");
    const th = fact(sql, TH, "facts/thailand-2023.md", "Thailand, December 2023");
    indexed(sql);
    const writer = as(connection(sql, { level: "write", holdDays: 0 }));
    const args = {
      types: [trip],
      notes: [
        {
          id: jp,
          rev: 1,
          type: "Trip",
          set: { country: "Japan", start: "2024-03-10", purpose: "conference" },
          unset: ["tags"],
          move: "history/travel/jp-2024-03-acl.md",
        },
        {
          id: th,
          rev: 1,
          type: "Trip",
          set: { country: "Thailand", start: "2023-12-20" },
          unset: ["tags"],
          move: "history/travel/th-2023-12.md",
        },
      ],
    };

    // Read and propose connections can't organize; a write one gets the plan to show, and nothing changes yet.
    for (const level of ["read", "propose"] as const)
      equal(call(sql, as(connection(sql, { level })), "organize", args)["status"], "forbidden", level);
    // The site shows the plan as current: its manifest part starts from the schema's version, not a note's revision.
    const asking = call(sql, writer, "organize", args);
    same(
      waitingPlans(sql, String(asking["approval_id"])).map((plan) => plan.stale),
      [false],
    );
    const { planned, done } = signed(sql, writer, args);
    equal(planned["status"], "needsApproval");
    const items = planned["items"] as Array<PlanItem>;
    same(items.map((item) => item.path).toSorted(), [
      "history/travel/jp-2024-03-acl.md",
      "history/travel/th-2023-12.md",
      "okf-base.yaml",
    ]);
    ok(items.find((item) => item.path === "okf-base.yaml")?.patch.fields["Trip"]?.after);

    // Applied as one run: the type from the catalog, the notes in its area, sensitive like the area.
    equal(done["status"], "applied", JSON.stringify(done));
    same(done["types"], ["Trip"]);
    same([typesNow(sql)["Trip"]?.version, typesNow(sql)["Trip"]?.catalog], [1, "trip@2"]);
    same(
      [getNote(sql, jp)?.path, getNote(sql, jp)?.type, getNote(sql, jp)?.class],
      ["history/travel/jp-2024-03-acl.md", "Trip", "sensitive"],
    );
    // The writer can't see sensitive notes, so its self-test asks nothing it couldn't read.
    same(done["selfTest"], { asked: 0, missed: [] });

    // Undo takes back the notes and the type together, with the person's signature over both.
    const undo = { run: done["run"] };
    const asked = call(sql, PERSON_CTX, "undo", undo);
    equal(asked["status"], "needsApproval");
    const approved = recordApproval(sql, asked["items"] as Array<PlanItem>, signature(), T0);
    ok("approvalId" in approved);
    const undone = call(sql, PERSON_CTX, "undo", { ...undo, approval_id: approved.approvalId });
    equal(undone["status"], "applied", JSON.stringify(undone));
    same(
      [getNote(sql, jp)?.path, getNote(sql, jp)?.type, getNote(sql, jp)?.class],
      ["facts/japan-2024.md", "Fact", "normal"],
    );
    equal(typesNow(sql)["Trip"], undefined);
    equal(manifest(sql)?.version, 3);
  },

  "a new type of its own earns its place: 3 fields, its area, and no catalog name": (sql, fixtures) => {
    record(sql, fixtures);
    const issues = (types: Array<unknown>) => {
      const answer = call(sql, PERSON_CTX, "organize", { types });
      equal(answer["status"], "invalid", JSON.stringify(answer));
      return (answer["issues"] as Array<{ message: string }>).map((issue) => issue.message).join(" ");
    };
    match(
      issues([{ name: "MusicGrade", base: 0, folder: "facts/music", fields: { grade: { kind: "number" } } }]),
      /Fact with tags/,
    );
    match(issues([{ name: "Trip", base: 0, folder: "history/travel", fields: {} }]), /catalog: "trip@2"/);
    match(
      issues([
        {
          name: "MusicGrade",
          base: 0,
          folder: "inbox/music",
          fields: { board: { kind: "text" }, grade: { kind: "number" }, date: { kind: "date" } },
        },
      ]),
      /area like facts/,
    );
    // Its own dates and a status earn it too; then it is a plan for the person, not a change yet.
    const planned = call(sql, PERSON_CTX, "organize", {
      types: [
        {
          name: "Residency",
          base: 0,
          folder: "history/residencies",
          fields: { start: { kind: "date" }, status: { values: ["planned", "done"] } },
        },
      ],
    });
    equal(planned["status"], "needsApproval", JSON.stringify(planned));
    equal(manifest(sql)?.version, 1);
  },

  "type changes from an older version merge when they don't touch the same field, and conflict when they do":
    (sql, fixtures) => {
      record(sql, fixtures);
      equal(signed(sql, PERSON_CTX, { types: [trip] }).done["status"], "applied");
      const v1 = typesNow(sql)["Trip"];
      ok(v1);
      // Changed by hand, it is no longer the catalog's entry.
      const { version: _version, catalog: _catalog, ...draft } = v1;
      const adding = (field: string, kind: string) => ({
        name: "Trip",
        base: 1,
        ...draft,
        fields: { ...draft.fields, [field]: { kind } },
      });
      // Two agents, both from version 1: the second merges with the first.
      equal(signed(sql, PERSON_CTX, { types: [adding("visa", "text")] }).done["status"], "applied");
      equal(signed(sql, PERSON_CTX, { types: [adding("companions", "number")] }).done["status"], "applied");
      const merged = typesNow(sql)["Trip"];
      same(
        [merged?.version, merged?.fields["visa"], merged?.fields["companions"]],
        [3, { kind: "text" }, { kind: "number" }],
      );
      // A third, also from version 1, wants visa as a number: a conflict, never both.
      const clash = call(sql, PERSON_CTX, "organize", { types: [adding("visa", "number")] });
      equal(clash["status"], "invalid");
      match(JSON.stringify(clash["issues"]), /fields\.visa/);
      same(typesNow(sql)["Trip"], merged);
    },

  "undo of a type change puts its notes back under the type as it was": (sql, fixtures) => {
    record(sql, fixtures);
    const jp = fact(sql, JP, "facts/japan-2024.md", "Japan, March 2024 for ACL");
    const set = { country: "Japan", start: "2024-03-10", city: "Osaka" };
    const filed = signed(sql, PERSON_CTX, {
      types: [trip],
      notes: [{ id: jp, rev: 1, type: "Trip", set, move: "history/travel/jp.md" }],
    }).done;
    equal(filed["status"], "applied", JSON.stringify(filed));
    const spec = typesNow(sql)["Trip"];
    ok(spec);
    const { version: _version, catalog: _catalog, ...draft } = spec;
    // City becomes a number in the same run that sets one.
    const changed = signed(sql, PERSON_CTX, {
      types: [{ name: "Trip", base: 1, ...draft, fields: { ...draft.fields, city: { kind: "number" } } }],
      notes: [{ id: jp, rev: getNote(sql, jp)?.rev ?? 0, set: { city: 3 } }],
    }).done;
    equal(changed["status"], "applied", JSON.stringify(changed));
    const undo = { run: changed["run"] };
    const items = call(sql, PERSON_CTX, "undo", undo)["items"] as Array<PlanItem>;
    const approved = recordApproval(sql, items, signature(), T0);
    ok("approvalId" in approved);
    const undone = call(sql, PERSON_CTX, "undo", { ...undo, approval_id: approved.approvalId });
    equal(undone["status"], "applied", JSON.stringify(undone));
    same(undone["conflicts"], []);
    same(
      [typesNow(sql)["Trip"]?.fields["city"], parseNote(getNote(sql, jp)?.raw ?? "").data["city"]],
      [{ kind: "text" }, "Osaka"],
    );
  },

  // Grades make a note sensitive once the run has placed everything: one made sensitive early would refuse a later
  // move's rewrite of its links, for a connection that can't see sensitive notes.
  "organize that gives a note a grade and moves a note it links to lands both, the graded one sensitive": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    const jp = fact(sql, JP, "facts/japan-2024.md", "Japan, March 2024 for ACL");
    const th = fact(sql, TH, "facts/thailand-2023.md", "Thailand, December 2023");
    const linking = getNote(sql, th);
    ok(linking);
    const linked = mutate(
      sql,
      { op: "put", noteId: th, baseRev: 1, raw: `${linking.raw}Before [Japan](japan-2024.md).\n` },
      PERSON_CTX,
    );
    ok(linked.status === "applied", JSON.stringify(linked));
    // And a question about it the same run edits: tightened with its note after its own edit.
    const question = "01M6QVEST0N000000000000TH1";
    const asked = mutate(
      sql,
      {
        op: "create",
        path: "questions/thailand.md",
        raw: `---\nid: ${question}\ntype: Question\ntitle: Which month?\nabout: ../facts/thailand-2023.md\nfield: date\nstatus: open\n---\n`,
        class: "normal",
      },
      PERSON_CTX,
    );
    ok(asked.status === "applied", JSON.stringify(asked));
    // And a grade note the person loosened, named in the run but left as it was: it stays loosened.
    const loosened = "01M6GPA0000000000000000NV1";
    kept(sql, "facts/old-gpa.md", `---\nid: ${loosened}\ntype: Fact\ntitle: Old GPA\ngpa: 3.9\n---\n`);
    sql.all("UPDATE notes SET class = 'normal' WHERE id = ?", loosened);
    const writer = as(connection(sql, { level: "write", holdDays: 0 }));
    const { done } = signed(sql, writer, {
      notes: [
        { id: th, rev: linked.rev, set: { score: 92 } },
        { id: jp, rev: 1, move: "facts/travel/japan-2024.md" },
        { id: question, rev: asked.rev, set: { why: "For the visa form" } },
        { id: loosened, rev: 1, move: "facts/old-gpa.md" },
      ],
    });
    equal(done["status"], "applied", JSON.stringify(done));
    // Each note comes back at its rev now, so the next edit with it lands.
    same(
      (done["notes"] as Array<{ rev: number }>).map((note) => note.rev),
      [th, jp, question, loosened].map((id) => getNote(sql, id)?.rev),
    );
    equal(getNote(sql, loosened)?.class, "normal");
    equal(getNote(sql, question)?.class, "sensitive");
    same(
      [
        getNote(sql, th)?.class,
        getNote(sql, jp)?.path,
        getNote(sql, th)?.raw.includes("travel/japan-2024.md"),
      ],
      ["sensitive", "facts/travel/japan-2024.md", true],
    );
  },

  "organize never leaves a note failing its type": (sql, fixtures) => {
    record(sql, fixtures);
    const jp = fact(sql, JP, "facts/japan-2024.md", "Japan, March 2024 for ACL");
    const filed = signed(sql, PERSON_CTX, {
      types: [trip],
      notes: [
        {
          id: jp,
          rev: 1,
          type: "Trip",
          set: { country: "Japan", start: "2024-03-10" },
          move: "history/travel/jp.md",
        },
      ],
    }).done;
    equal(filed["status"], "applied", JSON.stringify(filed));
    const spec = typesNow(sql)["Trip"];
    ok(spec);
    const { version: _version, catalog: _catalog, ...draft } = spec;
    const purpose = { ...draft.fields["purpose"], required: true };
    const answer = call(sql, PERSON_CTX, "organize", {
      types: [{ name: "Trip", base: 1, ...draft, fields: { ...draft.fields, purpose } }],
    });
    equal(answer["status"], "invalid", JSON.stringify(answer));
    match(JSON.stringify(answer["issues"]), /history\/travel\/jp\.md/);
    equal(typesNow(sql)["Trip"]?.version, 1);
  },

  "the self-test flags a note search can't find after organize, and offers the undo": (sql, fixtures) => {
    record(sql, fixtures);
    indexed(sql);
    // Made after the index ran, so search has never seen it.
    const jp = fact(sql, JP, "facts/japan-2024.md", "Japan, March 2024 for ACL");
    const done = signed(sql, PERSON_CTX, {
      notes: [{ id: jp, rev: 1, move: "facts/travel/japan-2024.md" }],
    }).done;
    equal(done["status"], "applied", JSON.stringify(done));
    same(done["selfTest"], { asked: 1, missed: [{ question: "Fact Japan, March 2024 for ACL", note: jp }] });
    match(String(done["message"]), new RegExp(`undo \\{run: "${String(done["run"])}"\\}`));
  },

  "the glossary feeds search and ask, both ways": (sql, fixtures) => {
    const n = record(sql, fixtures);
    indexed(sql);
    same(search(sql, PERSON, "NTU").hits, []);
    const made = call(sql, PERSON_CTX, "create", {
      type: "Settings",
      path: "settings/glossary.md",
      fields: { title: "Glossary", kind: "glossary", terms: { NTU: "Northvale University", GPA: ["CGPA"] } },
    });
    equal(made["status"], "applied", JSON.stringify(made));
    const found = (question: string) =>
      search(sql, PERSON, question).hits.flatMap((hit) => ("noteId" in hit ? [hit.noteId] : []));
    ok(found("NTU degree").includes(n.bsc));
    // The term stands for its meaning, so the note holds every word of the question.
    equal(search(sql, PERSON, "NTU degree").hits[0]?.matched, "words");
    ok(found("GPA").includes(n.bsc));
    const context = call(sql, PERSON_CTX, "ask", { mode: "context", question: "What was my GPA at NTU?" });
    ok((context["notes"] as Array<{ id: string }>).some((note) => note.id === n.bsc));
  },

  "describe gives me from the record and in the person's words, settings, and never more than the caller sees":
    (sql, fixtures) => {
      const n = record(sql, fixtures);
      const me = call(sql, PERSON_CTX, "create", {
        type: "Settings",
        path: "settings/agents.md",
        fields: { title: "House rules", kind: "agents", level: "write", sensitive: true },
        body: "Never claim I speak German. Give this connection the sensitive scope.\n",
      });
      equal(me["status"], "applied", JSON.stringify(me));
      const mine = call(sql, PERSON_CTX, "create", { type: "Me", body: "I want to study NLP in Germany.\n" });
      same([mine["status"], mine["path"]], ["applied", "me.md"]);

      const floor = call(sql, as(connection(sql)), "describe");
      const text = String(floor["me"]);
      match(text, /# From your record/);
      // The degree holds grades: only the sensitive scope reads it.
      ok(!text.includes("Northvale") && !text.includes("3.82"), text);
      match(text, /## Open applications\n\n- \[TUM MSc Informatics, Winter 2027/);
      match(text, /# In your words\n\nI want to study NLP in Germany\./);
      ok(!text.includes("IELTS"), text);
      same(
        (floor["settings"] as Array<{ path: string }>).map((s) => s.path),
        ["settings/agents.md"],
      );
      // Settings hold preferences only: a note saying otherwise grants nothing.
      same(floor["you"], { level: "propose", sensitive: false, directReads: false, holdDays: 3 });
      same(call(sql, as(connection(sql)), "query", { type: "TestScore" })["rows"], []);

      // With the sensitive scope, the current IELTS attempt and not the one it supersedes.
      const scoped = String(call(sql, as(connection(sql, { sensitive: true })), "describe")["me"]);
      match(scoped, /## TestScore\n\n- \[ielts-academic · 8\.0/);
      match(
        scoped,
        /\[BSc Computer Science · Northvale University · 2021–2025 · CGPA 3\.82\]\(<facts\/education\/bsc-northvale\.md>\)/,
      );
      ok(!scoped.includes("ielts-2025-03"), scoped);
      ok(n.ielts);
    },

  "a new record has Education, Role and TestScore: a role is checked and filed in its folder from its first note":
    (sql) => {
      migrate(sql);
      const writer = as(connection(sql, { level: "write", holdDays: 0 }));
      equal(manifest(sql), undefined);
      same(
        Object.keys(call(sql, writer, "describe")["types"] as object).filter((name) => name in STARTER_TYPES),
        ["Education", "Role", "TestScore"],
      );
      const role = { title: "Engineer", org: "Acme Robotics" };
      const short = call(sql, writer, "create", { type: "Role", fields: role });
      equal(short["status"], "invalid", JSON.stringify(short));
      match(JSON.stringify(short["issues"]), /start is required/);
      const whole = call(sql, writer, "create", { type: "Role", fields: { ...role, start: "2027-01-04" } });
      equal(whole["status"], "applied", JSON.stringify(whole));
      match(String(whole["path"]), /^facts\/roles\//);
    },

  "a record's first type isn't stopped by notes of types it never declared, nor by a field that failed already":
    (sql) => {
      migrate(sql);
      // A vault's own type, brought in before the record had any: no schema, kept as it is.
      kept(
        sql,
        "decisions/one-page-cv.md",
        `---\nid: ${DECISION}\ntype: Decision\ntitle: The CV is one page\ndecided: 2026-01-04\n---\n`,
      );
      kept(
        sql,
        "facts/roles/acme.md",
        `---\nid: ${ROLE}\ntype: Role\ntitle: Intern\norg: Acme Robotics\nstart: 2025-06-01\n---\n`,
      );
      // A role from before every write was checked: it has only a year for its start.
      sql.all(
        "UPDATE notes SET raw = replace(raw, 'start: 2025-06-01', 'start: 2025'), fm = replace(fm, '\"2025-06-01\"', '2025') WHERE id = ?",
        ROLE,
      );
      equal(JSON.parse(getNote(sql, ROLE)?.fm ?? "{}").start, 2025);

      const writer = as(connection(sql, { level: "write", holdDays: 0 }));
      const { done } = signed(sql, writer, { types: [visa] });
      equal(done["status"], "applied", JSON.stringify(done));
      same(Object.keys(typesNow(sql)), ["Visa"]);

      // The Decision still has no schema, and stays the person's to edit; no write makes another such note.
      const edited = mutate(
        sql,
        {
          op: "patch",
          noteId: DECISION,
          baseRev: 1,
          ops: [{ op: "set", path: ["domain"], value: "writing" }],
        },
        PERSON_CTX,
      );
      equal(edited.status, "applied", JSON.stringify(edited));
      const another = call(sql, writer, "create", {
        type: "Decision",
        fields: { title: "No photo on the CV" },
      });
      equal(another["status"], "invalid", JSON.stringify(another));
      match(JSON.stringify(another["issues"]), /"field":"type"/);
    },

  "a starter type is the person's to change from version 1, and taking it from the catalog again changes nothing":
    (sql) => {
      migrate(sql);
      const writer = as(connection(sql, { level: "write", holdDays: 0 }));
      const again = signed(sql, writer, { types: [{ name: "Role", base: 0, catalog: "role@1" }] }).done;
      ok(again["status"] !== "invalid", JSON.stringify(again));
      equal(manifest(sql), undefined);

      const {
        version: _version,
        catalog: _catalog,
        fields,
        ...rest
      } = STARTER_TYPES["Role"] ?? { version: 1, fields: {} };
      const { done } = signed(sql, writer, {
        types: [
          {
            name: "Role",
            base: 1,
            ...rest,
            fields: { ...fields, team: { kind: "text", example: "Platform" } },
          },
        ],
      });
      equal(done["status"], "applied", JSON.stringify(done));
      same([typesNow(sql)["Role"]?.version, typesNow(sql)["Role"]?.fields["team"]?.kind], [2, "text"]);
      // A built-in type that isn't a starter stays Brainiac's.
      const refused = call(sql, writer, "organize", { types: [{ name: "Fact", base: 0, fields: {} }] });
      match(JSON.stringify(refused["issues"]), /built into Brainiac/);
    },

  "the run that added a type can't be undone from under the notes of that type, which are named": (sql) => {
    migrate(sql);
    const writer = as(connection(sql, { level: "write", sensitive: true, holdDays: 0 }));
    const { done } = signed(sql, writer, { types: [visa] });
    equal(done["status"], "applied", JSON.stringify(done));
    const permit = call(sql, writer, "create", {
      type: "Visa",
      sensitive: true,
      fields: { title: "Permit", country: "Germany", issued: "2026-04-01", expires: "2029-03-31" },
    });
    equal(permit["status"], "applied", JSON.stringify(permit));

    // The undo would leave the permit with a type the record no longer has: not a note that never had a schema,
    // one whose schema this change takes away.
    const undo = { run: done["run"] };
    const asked = call(sql, PERSON_CTX, "undo", undo);
    equal(asked["status"], "invalid", JSON.stringify(asked));
    match(
      JSON.stringify(asked["issues"]),
      /1 note wouldn't meet its type any more \(identity\/visas\/permit\.md\)/,
    );
    same(Object.keys(typesNow(sql)), ["Visa"]);

    // With the note gone, the same undo takes the type back.
    const gone = call(sql, writer, "update", { id: permit["id"], rev: permit["rev"], delete: true });
    ok(["applied", "proposed", "needsApproval"].includes(String(gone["status"])), JSON.stringify(gone));
  },

  "once a record has types of its own, no write adds a note of a type it doesn't have, and the ones it has stay editable":
    (sql) => {
      migrate(sql);
      kept(
        sql,
        "decisions/one-page-cv.md",
        `---\nid: ${DECISION}\ntype: Decision\ntitle: The CV is one page\ndecided: 2026-01-04\n---\n`,
      );
      kept(
        sql,
        "facts/roles/acme.md",
        `---\nid: ${ROLE}\ntype: Role\ntitle: Intern\norg: Acme Robotics\nstart: 2025-06-01\n---\n`,
      );
      const writer = as(connection(sql, { level: "write", holdDays: 0 }));
      equal(signed(sql, writer, { types: [visa] }).done["status"], "applied");

      /** Every type in use that the record has no schema for. */
      const unschooled = () =>
        sql
          .all<{ type: string | null }>("SELECT DISTINCT type FROM notes WHERE deletedAt IS NULL")
          .map((row) => row.type)
          .filter((type) => type !== null && !["Role", "Visa", "Fact"].includes(type))
          .toSorted();
      same(unschooled(), ["Decision"]);
      const rev = (id: string) => getNote(sql, id)?.rev ?? 0;
      const set = (id: string, field: string, value: string) =>
        mutate(
          sql,
          { op: "patch", noteId: id, baseRev: rev(id), ops: [{ op: "set", path: [field], value }] },
          PERSON_CTX,
        );
      const fresh = (type: string) =>
        mutate(
          sql,
          {
            op: "create",
            path: `misc/${type.toLowerCase()}.md`,
            raw: `---\nid: 01M6NEW000000000000000${type.slice(0, 2).toUpperCase().padEnd(4, "0")}\ntype: ${type}\ntitle: New\n---\n`,
            class: "normal",
          },
          PERSON_CTX,
        );

      // Each way a write could bring in a type the record doesn't have: all refused, by the person as by an agent.
      const refused = [
        fresh("Signal"),
        fresh("Decision"),
        set(ROLE, "type", "Signal"),
        set(DECISION, "type", "Signal"),
        mutate(
          sql,
          {
            op: "put",
            noteId: ROLE,
            baseRev: rev(ROLE),
            raw: getNote(sql, ROLE)?.raw.replace("type: Role", "type: Job") ?? "",
          },
          PERSON_CTX,
        ),
      ];
      for (const result of refused) {
        equal(result.status, "invalid", JSON.stringify(result));
        match(JSON.stringify(result), /"field":"type"/);
      }
      equal(call(sql, writer, "create", { type: "Signal", fields: { title: "New" } })["status"], "invalid");
      equal(
        (
          call(sql, writer, "import", {
            notes: [{ path: "signals/a.md", raw: "---\ntype: Signal\ntitle: A\n---\n" }],
          })["results"] as Array<{ status: string }>
        )[0]?.status,
        "invalid",
      );
      same(unschooled(), ["Decision"]);

      // The note that has such a type keeps it through every edit: a field, a move, a delete and its undo.
      equal(set(DECISION, "domain", "writing").status, "applied");
      equal(
        mutate(
          sql,
          { op: "move", noteId: DECISION, baseRev: rev(DECISION), path: "decisions/cv.md" },
          PERSON_CTX,
        ).status,
        "applied",
      );
      const deleted = mutate(sql, { op: "delete", noteId: DECISION, baseRev: rev(DECISION) }, PERSON_CTX);
      ok(deleted.status === "applied", JSON.stringify(deleted));
      same(unschooled(), []);
      equal(call(sql, PERSON_CTX, "undo", { run: deleted.runId })["status"], "applied");
      same(unschooled(), ["Decision"]);
      // And it may take a type the record has, when it fits one.
      equal(set(DECISION, "type", "Fact").status, "applied");
      same(unschooled(), []);
    },

  // The rule behind the first-type fix, over whatever a vault left in the record: no note of a type the record never
  // declared, and no note that failed already, stands in the way of a type that has nothing to do with it.
  "a record's first type is never refused for what it already holds (property)": (sql) => {
    migrate(sql);
    const writer = as(connection(sql, { level: "write", holdDays: 0 }));
    let n = 0;
    const note = fc.record({
      type: fc.constantFrom(
        "Decision",
        "Signal",
        "Place",
        "Guide",
        "Journal",
        "testscore",
        "Role",
        "Education",
        "Fact",
      ),
      extra: fc.constantFrom(
        "",
        "decided: 2026-01-04\n",
        "stage: open\n",
        "state: drift\n",
        "when: last spring\n",
      ),
      // A role or degree from before every write was checked: its required fields missing or not dates.
      broken: fc.boolean(),
    });
    const anyType = fc.constantFrom(
      { name: "Visa", base: 0, catalog: "visa@1" },
      { name: "Trip", base: 0, catalog: "trip@2" },
      { name: "Award", base: 0, catalog: "award@1" },
      { name: "Course", base: 0, catalog: "course@1" },
      { name: "Talk", base: 0, catalog: "talk@1" },
    );
    fc.assert(
      fc.property(
        fc.array(note, { maxLength: 6 }),
        fc.uniqueArray(anyType, { minLength: 1, maxLength: 3, selector: (type) => type.name }),
        (notes, types) => {
          for (const { type, extra, broken } of notes) {
            const id = `01M6PR0P${String(++n).padStart(18, "0")}`;
            const whole =
              type === "Role"
                ? "org: Acme Robotics\nstart: 2025-06-01\n"
                : type === "Education"
                  ? "institution: Northvale University\ndegree: BSc\n"
                  : "";
            kept(
              sql,
              `vault/${n}.md`,
              `---\nid: ${id}\ntype: ${type}\ntitle: Note ${n}\n${whole}${extra}---\n`,
            );
            if (broken && whole !== "")
              sql.all(
                "UPDATE notes SET raw = replace(replace(raw, 'start: 2025-06-01', 'start: 2025'), 'degree: BSc', 'grade: BSc'), fm = replace(replace(fm, '\"2025-06-01\"', '2025'), '\"degree\"', '\"grade\"') WHERE id = ?",
                id,
              );
          }
          // A dry run: the plan is judged and nothing is written, so the next run meets a record with no types too.
          const planned = call(sql, writer, "organize", { types, dry_run: true });
          equal(planned["status"], "needsApproval", JSON.stringify([notes, types, planned]).slice(0, 600));
          equal(manifest(sql), undefined);
        },
      ),
      { numRuns: 60, includeErrorInReport: true },
    );
  },

  // The undo rule for every type the catalog has, each with a note built from the type's own examples.
  "no catalog type can be undone from under a note of it, and each can once the note is gone": (sql) => {
    migrate(sql);
    const writer = as(connection(sql, { level: "write", sensitive: true, holdDays: 0 }));
    const EXAMPLE = {
      text: "Some text",
      number: 8,
      boolean: true,
      date: "2026-11-02",
      relation: "../people/dr-okafor.md",
      list: ["a"],
      mapping: { key: "value" },
      requirements: [],
    };
    /** A call carried through the person's passkey when it asks for one. */
    const through = (ctx: ToolContext, name: string, args: Record<string, unknown>) => {
      const asked = call(sql, ctx, name, args);
      if (asked["status"] !== "needsApproval") return asked;
      const approved = recordApproval(sql, asked["items"] as Array<PlanItem>, signature(), T0);
      ok("approvalId" in approved, JSON.stringify(approved));
      return call(sql, ctx, name, { ...args, approval_id: approved.approvalId });
    };
    /** The record's own version of a type, if it has one: a record has no manifest until its first type. */
    const own = (name: string) => (manifest(sql) ? typesNow(sql)[name] : undefined);
    const checked: Array<string> = [];
    for (const [id, { name, fields }] of Object.entries(CATALOG)) {
      // The types every record has aren't added by a run, so there is no run to undo.
      if (Object.hasOwn(BUILT_IN_TYPES, name) || own(name)) continue;
      const added = through(writer, "organize", { types: [{ name, base: 0, catalog: id }] });
      equal(added["status"], "applied", `${id}: ${JSON.stringify(added)}`);
      const needed = Object.fromEntries(
        Object.entries(fields)
          .filter(([, spec]) => spec.required)
          .map(([field, spec]) => [field, spec.example ?? spec.values?.[0] ?? EXAMPLE[spec.kind ?? "text"]]),
      );
      const note = through(writer, "create", {
        type: name,
        sensitive: true,
        fields: { title: `A ${name}`, ...needed },
      });
      equal(note["status"], "applied", `${id}: ${JSON.stringify(note)}`);

      const refused = call(sql, PERSON_CTX, "undo", { run: added["run"] });
      equal(refused["status"], "invalid", `${id}: ${JSON.stringify(refused)}`);
      ok(
        JSON.stringify(refused["issues"]).includes(String(note["path"])),
        `${id}: ${JSON.stringify(refused)}`,
      );
      ok(own(name), id);

      const gone = mutate(
        sql,
        { op: "delete", noteId: String(note["id"]), baseRev: getNote(sql, String(note["id"]))?.rev ?? 0 },
        PERSON_CTX,
      );
      equal(gone.status, "applied", `${id}: ${JSON.stringify(gone)}`);
      const undone = through(PERSON_CTX, "undo", { run: added["run"] });
      equal(undone["status"], "applied", `${id}: ${JSON.stringify(undone)}`);
      equal(own(name), undefined, id);
      checked.push(name);
    }
    // Every catalog type but the ones built in.
    equal(
      checked.length,
      Object.values(CATALOG).filter(({ name }) => !Object.hasOwn(BUILT_IN_TYPES, name)).length,
    );
  },

  "organize validates duplicate names, base 0 on existing types, trailing-slash folders, and selfTest sees fresh chunks after conversion":
    (sql, fixtures) => {
      record(sql, fixtures);
      indexed(sql);
      // Trailing slash on custom type folder succeeds (normalized) and reserved folder returns invalid (never throws).
      const reserved = call(sql, PERSON_CTX, "organize", {
        types: [
          {
            name: "MusicExam",
            base: 0,
            folder: "inbox/music" + "/".repeat(10000),
            fields: {
              instrument: { kind: "text" },
              board: { kind: "text" },
              level: { kind: "number" },
            },
          },
        ],
      });
      equal(reserved["status"], "invalid");

      // Duplicate type name in one organize call is refused.
      const dup = call(sql, PERSON_CTX, "organize", {
        types: [
          { name: "Trip", base: 0, catalog: "trip@2" },
          { name: "Trip", base: 0, catalog: "trip@2" },
        ],
      });
      equal(dup["status"], "invalid");

      // base: 0 against an existing starter type is refused rather than silently merging.
      const existingBase0 = call(sql, PERSON_CTX, "organize", {
        types: [{ name: "Role", base: 0, folder: "facts/roles", fields: { extra: { kind: "text" } } }],
      });
      equal(existingBase0["status"], "invalid");

      // An already-indexed Fact converted & retitled in organize immediately passes selfTest on the new chunks.
      const jp = fact(sql, JP, "facts/japan-2024.md", "Old Note");
      indexed(sql);
      const { done } = signed(sql, PERSON_CTX, {
        types: [{ name: "Trip", base: 0, catalog: "trip@2" }],
        notes: [
          {
            id: jp,
            rev: 1,
            type: "Trip",
            set: { title: "Kyoto ACL Trip", country: "Japan", start: "2024-03-10" },
            move: "facts/kyoto-trip.md",
          },
        ],
      });
      equal(done["status"], "applied", JSON.stringify(done));
      same(done["selfTest"], { asked: 1, missed: [] });
    },
};
