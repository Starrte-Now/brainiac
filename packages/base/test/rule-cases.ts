import { deepStrictEqual as same, equal, match, ok } from "node:assert/strict";

import { detect, parseNote, splitNote, ulid } from "@kipi/core";

import {
  callTool,
  decide,
  getNote,
  listNotes,
  migrate,
  mutate,
  syncRepos,
  releaseDue,
} from "../src/index.ts";
import type { MutationResult, Sql, ToolContext } from "../src/index.ts";
import type { Case } from "./cases.ts";
import { as, connection } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 10, 15);
const human = { actor: "human", now: T0 };
const NEVER = "[CEH, {say: Certified Ethical Hacker, unless: Team Matrix, because: it is a course}]";

let made = 0;
function create(sql: Sql, path: string, fields: string, body = ""): string {
  const id = ulid(T0 + ++made);
  const raw = `---\nid: ${id}\n${fields}---\n${body}`;
  const result = mutate(sql, { op: "create", path, raw, class: "normal" }, human);
  equal(result.status, "applied", JSON.stringify(result));
  return id;
}

const withRules = (sql: Sql, never = NEVER) => {
  migrate(sql);
  return create(sql, "settings/agents.md", `type: Settings\nkind: agents\nnever: ${never}\n`, "Be brief.\n");
};

const writer = (sql: Sql, grants: Parameters<typeof connection>[1] = {}) =>
  as(connection(sql, { level: "write", holdDays: 0, ...grants }));

const set = (sql: Sql, noteId: string, field: string, value: string, ctx: ToolContext) =>
  mutate(
    sql,
    {
      op: "patch",
      noteId,
      baseRev: getNote(sql, noteId)?.rev ?? 0,
      ops: [{ op: "set", path: [field], value }],
    },
    ctx,
  );

const why = (result: MutationResult) => {
  ok(result.status === "invalid", JSON.stringify(result));
  return result.issues.map(({ message }) => message).join(" ");
};

const flags = (sql: Sql) =>
  detect(
    listNotes(sql).map((note) => ({
      id: note.id,
      path: note.path,
      data: parseNote(note.raw).data,
      body: splitNote(note.raw).body,
    })),
    null,
    T0,
  ).flatMap(({ detector, noteId, field }) => (detector === "rule" ? [[noteId, field]] : []));

export const ruleCases: Record<string, Case> = {
  "no agent writes what the person's rules never allow, at any level, and is told which rule and why": (
    sql,
  ) => {
    withRules(sql);
    const fact = create(sql, "facts/course.md", "type: Fact\ntitle: Security course\n");
    const before = getNote(sql, fact)?.raw;
    for (const level of ["write", "propose"] as const) {
      const agent = writer(sql, { level });
      match(
        why(set(sql, fact, "title", "CEH", agent)),
        /^title says "CEH", which the person's rules never allow\. /,
      );
      match(why(set(sql, fact, "title", "certified ethical hacker", agent)), /\(it is a course\)/);
    }
    equal(getNote(sql, fact)?.raw, before);
    same(sql.all("SELECT id FROM proposals"), []);

    const agent = writer(sql);
    equal(set(sql, fact, "title", "Certified Ethical Hacker program, Team Matrix", agent).status, "applied");
    const draft = callTool(
      sql,
      "create",
      {
        type: "Draft",
        path: "applications/cv-v1.md",
        fields: { title: "CV", kind: "cv" },
        body: "CEH certified.",
      },
      agent,
    );
    ok(draft.ok && JSON.stringify(draft.value).includes("The text says"), JSON.stringify(draft));
    equal(listNotes(sql, { type: "Draft" }).length, 0);
  },

  "the person writes what they like and review flags it, and an agent may still edit the rest of that note": (
    sql,
  ) => {
    withRules(sql);
    const fact = create(sql, "facts/course.md", "type: Fact\ntitle: CEH\n");
    same(flags(sql), [[fact, "title"]]);
    equal(set(sql, fact, "date", "2026-10-02", writer(sql)).status, "applied");
    equal(set(sql, fact, "title", "Security course", writer(sql)).status, "applied");
    same(flags(sql), []);
  },

  "an agent adds a rule, but only the person takes one away or weakens it, whatever the agent's level": (
    sql,
  ) => {
    const settings = withRules(sql);
    const agent = writer(sql);
    const never = (value: ReadonlyArray<string | Record<string, string>>) =>
      mutate(
        sql,
        {
          op: "patch",
          noteId: settings,
          baseRev: getNote(sql, settings)?.rev ?? 0,
          ops: [{ op: "set", path: ["never"], value }],
        },
        agent,
      );
    const hacker = { say: "Certified Ethical Hacker", unless: "Team Matrix" };
    equal(never(["CEH", hacker, "guru"]).status, "applied");
    const weaker = [
      never(["CEH", "guru"]),
      never(["CEH", { ...hacker, unless: "a" }, "guru"]),
      mutate(sql, { op: "delete", noteId: settings, baseRev: getNote(sql, settings)?.rev ?? 0 }, agent),
    ];
    for (const result of weaker) {
      ok(result.status === "proposed", JSON.stringify(result));
      equal(result.autoApplyAt, null);
    }
    const [first] = weaker;
    ok(first?.status === "proposed");
    equal(decide(sql, first.proposalId, "accept", human).status, "applied");
    same(parseNote(getNote(sql, settings)?.raw ?? "").data["never"], ["CEH", "guru"]);
  },

  "a rule that can't be read is refused, so none is quietly skipped": (sql) => {
    const settings = withRules(sql);
    const result = mutate(
      sql,
      {
        op: "patch",
        noteId: settings,
        baseRev: 1,
        ops: [{ op: "set", path: ["never"], value: [{ unless: "x" }] }],
      },
      human,
    );
    match(why(result), /entry 1 isn't a rule/);
  },

  "why a rule is there stays with whoever can read the rules": (sql) => {
    const settings = withRules(sql);
    const fact = create(sql, "facts/course.md", "type: Fact\ntitle: Security course\n");
    const hidden = mutate(sql, { op: "classify", noteId: settings, baseRev: 1, class: "sensitive" }, human);
    equal(hidden.status, "applied");
    const told = why(set(sql, fact, "title", "Certified Ethical Hacker", writer(sql)));
    ok(told.includes('"Certified Ethical Hacker"') && !/course\)|Team Matrix/.test(told), told);
    const text = "I am a Certified Ethical Hacker.";
    const answer = callTool(sql, "ask", { mode: "verify", text, claims: [] }, writer(sql));
    ok(answer.ok && "forbidden" in answer.value, JSON.stringify(answer));
    same(answer.value.forbidden, ['"Certified Ethical Hacker"']);
  },

  "verify calls a text with forbidden words unfinished, and a draft carries the list to the agent": (sql) => {
    withRules(sql);
    const agent = writer(sql);
    const asked = (text: string) => {
      const answer = callTool(sql, "ask", { mode: "verify", text, claims: [] }, agent);
      ok(answer.ok && "status" in answer.value, JSON.stringify(answer));
      return answer.value;
    };
    const bad = asked("I am CEH certified.");
    same([bad.status, "forbidden" in bad && bad.forbidden], ["fix", ['"CEH"']]);
    equal(asked("I finished a security course.").status, "ok");
    const draft = callTool(sql, "draft", { kind: "resume", role: "Security engineer" }, agent);
    ok(draft.ok && "house_rules" in draft.value, JSON.stringify(draft));
    same(draft.value.house_rules[0]?.never, [
      { say: "CEH" },
      { say: "Certified Ethical Hacker", unless: "Team Matrix", because: "it is a course" },
    ]);
  },

  "a held change that breaks a rule made since doesn't apply by itself: it stays for the person": (sql) => {
    migrate(sql);
    const fact = create(sql, "facts/course.md", "type: Fact\ntitle: Security course\n");
    const held = set(sql, fact, "title", "CEH", writer(sql, { holdDays: 3 }));
    ok(held.status === "proposed" && held.autoApplyAt !== null, JSON.stringify(held));
    create(sql, "settings/agents.md", `type: Settings\nkind: agents\nnever: ${NEVER}\n`);
    releaseDue(sql, T0 + 4 * 24 * 60 * 60_000);
    equal(getNote(sql, fact)?.title, "Security course");
    same(sql.all("SELECT status, autoApplyAt FROM proposals"), [{ status: "open", autoApplyAt: null }]);
    equal(decide(sql, held.proposalId, "accept", human).status, "applied");
  },

  "a connector still brings a repo whatever it is called": (sql) => {
    withRules(sql);
    const repo = {
      id: "R_ceh",
      name: "nadia-karim/ceh",
      url: "https://github.com/nadia-karim/ceh",
      private: false,
      archived: false,
      stars: 0,
      language: null,
      pushed: null,
    };
    same(syncRepos(sql, [repo], T0), { proposed: 1, refreshed: 0 });
  },
};
