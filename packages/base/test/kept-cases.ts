import { deepStrictEqual as same, equal, ok, throws } from "node:assert/strict";

import { must, parseNote, ulid } from "@kipi/core";
import type { YamlValue } from "@kipi/core";

import {
  decide,
  dueJobs,
  getNote,
  getNoteByPath,
  hearProject,
  jobInput,
  keeping,
  keepProject,
  listNotes,
  migrate,
  mutate,
  partIn,
  pending,
  PERSON,
  projectLine,
  reindex,
  startCompany,
  takeSeat,
  unkeep,
} from "../src/index.ts";
import type { ProjectLine, Sql } from "../src/index.ts";
import type { Case } from "./cases.ts";

const T0 = Date.UTC(2026, 11, 23);
const ACME = { id: "acme", name: "Acme Robotics" };
const PROJECT = "01KD5QA1ZK8M3V5X6Y7Z8A9BCD";
const person = { actor: "human", now: T0 };

const at = (rev: number, line: ProjectLine | null, company = ACME) => ({
  company,
  project: PROJECT,
  rev,
  line,
});
const GRIPPER = { title: "Gripper v2", summary: "Pick soft fruit" };
const keep = (sql: Sql, part = {}) => keepProject(sql, { ...at(1, GRIPPER), line: GRIPPER }, part, T0);
const hear = (sql: Sql, rev: number, line: ProjectLine | null) => hearProject(sql, at(rev, line), T0 + rev);

/** What waits for the person: whose it is, and each value it would set. */
const waiting = (sql: Sql) =>
  pending(sql, PERSON).map(({ by, items }) => ({
    by,
    sets: Object.fromEntries(
      items.flatMap((item) =>
        Object.entries(item.patch.fields).flatMap(([key, { after }]) => (key === "id" ? [] : [[key, after]])),
      ),
    ),
  }));
const answer = (sql: Sql, decision: "accept" | "reject") => {
  const [first, ...more] = pending(sql, PERSON);
  equal(more.length, 0);
  const { status } = decide(sql, must(first, "a proposal").id, decision, person);
  equal(status, decision === "accept" ? "applied" : "rejected");
};
const kept = (sql: Sql) => {
  const { id: _id, ...fields } = parseNote(must(listNotes(sql)[0], "the kept note").raw).data;
  return fields;
};
const accepted = (sql: Sql, part = {}) => {
  migrate(sql);
  same(keep(sql, part), { state: "waiting" });
  answer(sql, "accept");
};

const write = (sql: Sql, path: string, fields: Readonly<Record<string, YamlValue>>, sensitive = false) => {
  const raw = `---\n${JSON.stringify({ id: ulid(T0), ...fields })}\n---\nPriya Nair wrote this.\n`;
  const made = mutate(sql, { op: "create", path, raw, class: sensitive ? "sensitive" : "normal" }, person);
  ok(made.status === "applied", JSON.stringify(made));
  return must(getNote(sql, made.noteId), "the note");
};

export const keptCases: Record<string, Case> = {
  "a company's project reaches a person's record as one proposal, with their own part and dates": (sql) => {
    migrate(sql);
    same(keeping(sql, "acme", PROJECT), { state: "no" });
    same(keep(sql, { role: "Lead", start: "2026-03" }), { state: "waiting" });
    same(keep(sql), { state: "waiting" });
    same(listNotes(sql), []);
    const sets = { type: "Project", ...GRIPPER, role: "Lead", start: "2026-03" };
    same(waiting(sql), [{ by: "Acme Robotics", sets }]);
    answer(sql, "accept");
    same(kept(sql), sets);
    equal(keeping(sql, "acme", PROJECT).state, "kept");
    ok(getNoteByPath(sql, "facts/projects/gripper-v2.md"));
    // Another company's project with the same id is another project.
    same(keeping(sql, "globex", PROJECT), { state: "no" });
    hearProject(sql, at(9, { title: "Taken over" }, { id: "globex", name: "Globex" }), T0);
    same(waiting(sql), []);
  },

  "a later change is a proposal of what changed, one at a time, and never applies itself": (sql) => {
    accepted(sql, { role: "Lead" });
    hear(sql, 2, GRIPPER);
    same(waiting(sql), []);
    hear(sql, 3, { ...GRIPPER, summary: "Pick tomatoes" });
    hear(sql, 4, { title: "Gripper v3", summary: "Pick peaches" });
    same(waiting(sql), [{ by: "Acme Robotics", sets: { title: "Gripper v3", summary: "Pick peaches" } }]);
    // An older word that comes late, and the same one twice.
    hear(sql, 3, { ...GRIPPER, summary: "Pick tomatoes" });
    hear(sql, 4, { title: "Gripper v3", summary: "Pick peaches" });
    equal(waiting(sql).length, 1);
    equal(kept(sql)["title"], "Gripper v2");
    answer(sql, "accept");
    same(kept(sql), { type: "Project", title: "Gripper v3", role: "Lead", summary: "Pick peaches" });

    // Taken back before the person looked: there is nothing left to decide.
    hear(sql, 5, { title: "Gripper v4", summary: "Pick peaches" });
    hear(sql, 6, { title: "Gripper v3", summary: "Pick peaches" });
    same(waiting(sql), []);
  },

  "a change turned down is not offered again with the next one, and the person's own words stay": (sql) => {
    accepted(sql);
    const note = must(listNotes(sql)[0], "the kept note");
    const mine = { op: "set", path: ["summary"], value: "I built the gripper" } as const;
    equal(mutate(sql, { op: "patch", noteId: note.id, baseRev: 1, ops: [mine] }, person).status, "applied");
    hear(sql, 2, { ...GRIPPER, title: "Gripper Pro" });
    same(waiting(sql), [{ by: "Acme Robotics", sets: { title: "Gripper Pro" } }]);
    answer(sql, "reject");
    hear(sql, 3, { title: "Gripper Pro", summary: "Pick peaches" });
    same(waiting(sql), [{ by: "Acme Robotics", sets: { summary: "Pick peaches" } }]);
    answer(sql, "reject");
    same(kept(sql), { type: "Project", title: "Gripper v2", summary: "I built the gripper" });
  },

  "one not decided yet takes the company's newest words and keeps the person's": (sql) => {
    migrate(sql);
    keep(sql, { role: "Lead", end: "2026" });
    hear(sql, 2, { ...GRIPPER, title: "Gripper Pro" });
    const sets = {
      type: "Project",
      title: "Gripper Pro",
      summary: "Pick soft fruit",
      role: "Lead",
      end: "2026",
    };
    same(waiting(sql), [{ by: "Acme Robotics", sets }]);
    // For owners only now, so nothing of it waits here until it isn't.
    hear(sql, 3, null);
    same(waiting(sql), []);
    hear(sql, 4, { ...GRIPPER, title: "Gripper Pro" });
    same(waiting(sql), [{ by: "Acme Robotics", sets }]);
    answer(sql, "accept");
    same(kept(sql), sets);
  },

  "one taken back before it was accepted is as if never asked for, and an accepted one stays": (sql) => {
    migrate(sql);
    keep(sql);
    same(unkeep(sql, "acme", PROJECT, T0), { state: "no" });
    same(waiting(sql), []);
    hear(sql, 2, { title: "Gripper Pro" });
    same(waiting(sql), []);
    // Also when the company's word that it is for owners only came first.
    same(keep(sql), { state: "waiting" });
    hear(sql, 2, null);
    same(unkeep(sql, "acme", PROJECT, T0), { state: "no" });
    hear(sql, 3, GRIPPER);
    same(waiting(sql), []);
    same(keep(sql), { state: "waiting" });
    answer(sql, "accept");
    hear(sql, 2, { ...GRIPPER, title: "Gripper Pro" });
    equal(unkeep(sql, "acme", PROJECT, T0).state, "kept");
    same(waiting(sql), [{ by: "Acme Robotics", sets: { title: "Gripper Pro" } }]);
    hear(sql, 3, { ...GRIPPER, title: "Gripper Max" });
    same(waiting(sql), [{ by: "Acme Robotics", sets: { title: "Gripper Max" } }]);
  },

  "one turned down or deleted hears no more, and can be asked for again": (sql) => {
    migrate(sql);
    keep(sql);
    answer(sql, "reject");
    hear(sql, 2, { title: "Gripper Pro" });
    same(waiting(sql), []);
    same(keeping(sql, "acme", PROJECT), { state: "no" });
    same(keep(sql), { state: "waiting" });
    answer(sql, "accept");
    const note = must(listNotes(sql)[0], "the kept note");
    equal(mutate(sql, { op: "delete", noteId: note.id, baseRev: note.rev }, person).status, "applied");
    hear(sql, 3, { title: "Gripper Pro" });
    same(waiting(sql), []);
    same(keeping(sql, "acme", PROJECT), { state: "no" });
  },

  "a change the record can't hold is passed over, and the next one it can is offered": (sql) => {
    accepted(sql);
    sql.all(
      "INSERT INTO schema (version, manifest) VALUES (1, ?)",
      "schema_version: 1\ntypes:\n  Project:\n    version: 1\n    folder: facts/projects\n    fields:\n      summary: { values: [Pick soft fruit, Pick peaches] }\n",
    );
    hear(sql, 2, { ...GRIPPER, title: "Gripper Pro" });
    equal(waiting(sql).length, 1);
    // Nothing old is left waiting in its place, and an older word that comes late doesn't return.
    hear(sql, 4, { title: "Gripper Pro", summary: "Pick tomatoes" });
    same(waiting(sql), []);
    hear(sql, 3, { ...GRIPPER, title: "Gripper Max" });
    same(waiting(sql), []);
    hear(sql, 5, { title: "Gripper Pro", summary: "Pick peaches" });
    same(waiting(sql), [{ by: "Acme Robotics", sets: { title: "Gripper Pro", summary: "Pick peaches" } }]);
  },

  "a project leaves the company as its name and what it is for, and never with anyone's name": (sql) => {
    migrate(sql);
    startCompany(sql, "Acme Robotics", T0);
    const seat = must(takeSeat(sql, { userId: "nadia", role: "viewer", rev: 1 }, T0), "a seat");
    write(sql, "team/priya-nair.md", {
      type: "TeamMember",
      title: "Priya Nair",
      email: "priya@acme.example",
    });
    write(sql, "team/will-de-jong.md", { type: "TeamMember", title: "Will de Jong" });
    write(sql, "team/ai-mcdonald.md", { type: "TeamMember", title: "Ai McDonald" });
    write(sql, "team/zoe.md", { type: "TeamMember", title: "ZO\u00cb" });
    const nadia = write(sql, "team/nadia-karim.md", {
      type: "TeamMember",
      title: "Nadia Karim",
      position: "Mechanical engineer",
      account: seat.id,
    });
    const project = (fields: Readonly<Record<string, YamlValue>>, sensitive = false) =>
      write(sql, `projects/${ulid()}.md`, { type: "Project", status: "active", ...fields }, sensitive);
    const all = { lead: "../team/nadia-karim.md", due: "2027-03-31", sources: ["../documents/deck.pdf"] };
    const gripper = project({ ...GRIPPER, ...all });
    same(projectLine(sql, gripper), GRIPPER);
    const fleet = project({ title: "Fleet" });
    equal(partIn(sql, gripper, seat.id, seat), "Lead");
    equal(partIn(sql, fleet, seat.id, seat), "Mechanical engineer");
    equal(partIn(sql, gripper, "nobody", seat), undefined);

    for (const summary of [
      "Priya's plan for soft fruit",
      "Pick fruit, with De Jong",
      "Ask PR: fruit@acme.example",
      "By Priya Nair",
      "By priya nair",
      "Ask PRIYA",
      "Mcdonald's plan for soft fruit",
      "Pick fruit, by Zoe\u0308",
      `${"Soft fruit ".repeat(90)}and with Priya`,
    ])
      same(projectLine(sql, project({ title: "Fleet", summary })), { title: "Fleet" }, summary);
    // Words that are also part of a name, written as words.
    for (const summary of ["It will pick fruit de luxe", "It WILL pick fruit with AI"])
      same(projectLine(sql, project({ title: "Fleet", summary })), { title: "Fleet", summary });
    same(projectLine(sql, project({ title: "Nadia's arm", summary: "Lifts" })), { summary: "Lifts" });
    equal(projectLine(sql, project(GRIPPER, true)), null);
    throws(() => keep(sql), /own record/);

    // Once the note about her is for owners only, she isn't told what it says of her.
    const hide = { op: "classify", noteId: nadia.id, baseRev: 1, class: "sensitive" } as const;
    equal(mutate(sql, hide, person).status, "applied");
    for (const note of [gripper, fleet]) equal(partIn(sql, note, seat.id, seat), undefined);
    // An owner sees it.
    equal(partIn(sql, fleet, seat.id, undefined), "Mechanical engineer");
  },

  "only a company tells of its projects, each time one changes": (sql) => {
    migrate(sql);
    const told = () =>
      dueJobs(sql, T0).flatMap((job) => {
        const input = job.kind === "project" ? jobInput(sql, job.id) : undefined;
        return input && "note" in input ? [`${input.note.title} ${input.note.rev}`] : [];
      });
    write(sql, "facts/projects/mine.md", { type: "Project", title: "Mine" });
    same(told(), []);
    sql.all("DELETE FROM notes");
    startCompany(sql, "Acme Robotics", T0);
    same(told(), []);
    const note = write(sql, "projects/gripper.md", { type: "Project", status: "active", ...GRIPPER });
    same(told(), ["Gripper v2 1"]);
    equal(
      mutate(sql, { op: "classify", noteId: note.id, baseRev: 1, class: "sensitive" }, person).status,
      "applied",
    );
    // A search upgrade makes the other jobs again. This one it leaves waiting.
    sql.all("DELETE FROM meta WHERE key = 'index'");
    ok(reindex(sql));
    same(told(), ["Gripper v2 2"]);
  },
};
