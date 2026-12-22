import { deepStrictEqual as same, equal, match, ok } from "node:assert/strict";

import { parseNote } from "@kipi/core";

import { callTool, connect, getNoteByPath, listNotes, mutate, repoKey, syncRepos } from "../src/index.ts";
import type { Repo, Sql } from "../src/index.ts";
import type { Case } from "./cases.ts";
import { as, call, connection, record } from "./tool-cases.ts";

const T0 = Date.UTC(2026, 11, 20);
const human = { actor: "human", now: T0 };
const REPO = "git@github.com:Nadia/BusKoi.git";
const month = (name: string, ...did: Array<string>) => ({ month: name, commits: did.length, days: 1, did });

const turnOn = (sql: Sql, more = "") =>
  equal(
    mutate(
      sql,
      {
        op: "create",
        path: "settings/diary.md",
        raw: `---\nid: 01M6AM78G0STS7TB29G7A10HRG\ntype: Settings\ntitle: Work diary\nkind: diary\nstatus: on\n${more}---\n`,
        class: "normal",
      },
      human,
    ).status,
    "applied",
  );
const logs = (sql: Sql) => listNotes(sql, { type: "WorkLog" }).filter((note) => note.deletedAt === null);
const bodyOf = (sql: Sql) => parseNote(logs(sql)[0]?.raw ?? "").body;

const githubRepo = (id: string, name: string, more: Partial<Repo> = {}): Repo => ({
  id,
  name: `nadia/${name}`,
  url: `https://github.com/nadia/${name}`,
  private: false,
  archived: false,
  stars: 1,
  language: "Kotlin",
  pushed: "2026-12-01",
  ...more,
});

export const diaryCases: Record<string, Case> = {
  "the diary writes nothing until the person turns it on, and leaves out what they name": (sql, fixtures) => {
    record(sql, fixtures);
    const agent = as(connection(sql, { level: "propose" }), T0);
    const off = call(sql, agent, "log", { project: "BusKoi", did: "Shipped the map." });
    equal(off.status, "off");
    equal(logs(sql).length, 0);
    turnOn(sql, "skip: [github.com/client/secret-app, Side Thing]\n");
    match(String(call(sql, agent, "describe", { sections: [] })["diary"]), /^on/);
    for (const args of [
      {
        project: "app",
        repo: "https://github.com/Client/secret-app.git",
        git: { months: [month("2026-12", "x")] },
      },
      { project: "Side Thing", did: "x" },
    ])
      equal(call(sql, agent, "log", args).status, "skipped");
    equal(logs(sql).length, 0);
  },

  "a project keeps one log however it was cloned, newest month first, and an old month stays as the person left it":
    (sql, fixtures) => {
      record(sql, fixtures);
      turnOn(sql);
      const agent = as(connection(sql, { level: "propose" }), T0);
      const send = (repo: string, ...months: Array<ReturnType<typeof month>>) =>
        call(sql, agent, "log", { project: "buskoi", repo, git: { about: "Live bus times.", months } });
      equal(send(REPO, month("2026-10", "feat: map"), month("2026-11", "feat: alerts")).status, "logged");
      const [log] = logs(sql);
      ok(log);
      equal(log.class, "sensitive", "nobody said the repo is public");
      same(
        [
          log.path,
          parseNote(log.raw).data["repo"],
          parseNote(log.raw).data["first"],
          parseNote(log.raw).data["last"],
        ],
        ["facts/projects/log/buskoi.md", "github.com/nadia/buskoi", "2026-10", "2026-11"],
      );
      const edited = log.raw.replace("- feat: map", "- The map, with Rumana");
      equal(
        mutate(sql, { op: "put", noteId: log.id, baseRev: log.rev, raw: edited }, human).status,
        "applied",
      );
      send(
        "https://github.com/nadia/buskoi",
        month("2026-10", "feat: map"),
        month("2026-11", "feat: alerts", "fix: GPS"),
        month("2026-12", "feat: offline"),
      );
      equal(logs(sql).length, 1);
      match(
        bodyOf(sql),
        /^Live bus times\.\n\n## 2026-12\n[\s\S]*## 2026-11\n[\s\S]*fix: GPS[\s\S]*## 2026-10\n[\s\S]*with Rumana/,
      );
      equal(send(REPO, month("2026-12", "feat: offline")).status, "logged");
      equal(send(REPO, { ...month("2026-12"), month: "December" }).status, "invalid");
    },

  "a clone address gives its host and path, never the token in it, and only the laptop sends git's months": (
    sql,
    fixtures,
  ) => {
    for (const [address, key] of [
      ["git@github.com:Nadia/BusKoi.git", "github.com/nadia/buskoi"],
      ["https://x-access-token:ghp_a@b@github.com/nadia/buskoi/?token=ghp_c#x", "github.com/nadia/buskoi"],
      ["ssh://git@git.example:2222/nadia/buskoi.git", "git.example:2222/nadia/buskoi"],
    ] as const)
      equal(repoKey(address), key);
    record(sql, fixtures);
    turnOn(sql);
    const made = connect(sql, { kind: "oauth", oauthClientId: "https://claude.ai/app" }, T0);
    const app = as(made, T0);
    const refused = callTool(sql, "log", { project: "x", git: { months: [month("2026-12", "x")] } }, app);
    ok(!refused.ok && /laptop/.test(refused.error));
    equal(call(sql, app, "log", { project: "x", did: "Gave a talk." }).status, "logged");
  },

  "an agent's line stays beside git's months, once, with secrets taken out": (sql, fixtures) => {
    record(sql, fixtures);
    turnOn(sql);
    const agent = as(connection(sql, { level: "write" }), T0);
    const did = "Ran the usability test. api key: sk_live_9aF3kQ2mZx81LpWq, write to rumana@example.com";
    call(sql, agent, "log", { project: "BusKoi", repo: REPO, did });
    call(sql, agent, "log", { project: "BusKoi", repo: REPO, did });
    call(sql, agent, "log", {
      project: "BusKoi",
      repo: REPO,
      git: { months: [month("2026-12", "feat: map")] },
    });
    const body = bodyOf(sql);
    equal(body.split("usability").length, 2);
    match(body, /## 2026-12, told by agents\n\n- Ran the usability test/);
    match(body, /## 2026-12\n\n1 commit on 1 day\.\n\n- feat: map/);
    ok(!/sk_live|rumana@/.test(body), body);
    const reader = as(connection(sql, { level: "read" }), T0);
    equal(call(sql, reader, "log", { project: "x", did: "y" }).status, "forbidden");
  },

  "a log the person deletes doesn't come back, and a CV gets each project's largest work": (
    sql,
    fixtures,
  ) => {
    record(sql, fixtures);
    turnOn(sql);
    const agent = as(connection(sql, { level: "write", sensitive: true }), T0);
    const years = Array.from({ length: 30 }, (_, i) =>
      month(
        `${2024 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`,
        `feat: part ${i} of the route planner for the city buses`,
        "b",
        "c",
        "d",
      ),
    );
    call(sql, agent, "log", { project: "Long", repo: "github.com/n/long", git: { months: years } });
    const cv = JSON.stringify(call(sql, agent, "draft", { kind: "cv" }));
    match(cv, /2026-06: feat: part 29 of the route planner for the city buses; b/);
    match(cv, /older months: get this note/);
    ok(!cv.includes("## 2024-01"));
    const log = getNoteByPath(sql, "facts/projects/log/long.md");
    ok(log);
    equal(mutate(sql, { op: "delete", noteId: log.id, baseRev: log.rev }, human).status, "applied");
    equal(
      call(sql, agent, "log", { project: "Long", repo: "github.com/n/long", git: { months: years } }).status,
      "skipped",
    );
  },

  "with the diary on a new GitHub repo is a project at once, and a fork still asks": (sql, fixtures) => {
    record(sql, fixtures);
    same(syncRepos(sql, [githubRepo("R1", "before")], T0), { proposed: 1, refreshed: 0 });
    turnOn(sql);
    syncRepos(
      sql,
      [
        githubRepo("R2", "buskoi", { description: "Live bus times.", topics: ["maps"] }),
        githubRepo("R3", "linux", { fork: true }),
        githubRepo("R4", "diary", { private: true }),
      ],
      T0,
    );
    const projects = listNotes(sql, { type: "Project" });
    same(Object.fromEntries(projects.map(({ title, class: of }) => [title, of])), {
      buskoi: "normal",
      diary: "sensitive",
    });
    match(projects.find(({ title }) => title === "buskoi")?.raw ?? "", /description: Live bus times\./);
    equal(sql.all("SELECT 1 FROM proposals WHERE status = 'open'").length, 2);
    const agent = as(connection(sql, { level: "propose" }), T0);
    call(sql, agent, "log", {
      project: "buskoi",
      repo: REPO,
      git: { months: [month("2026-12", "feat: map")] },
    });
    equal(logs(sql)[0]?.class, "normal", "a public repo's log is as open as its project");
    syncRepos(sql, [githubRepo("R2", "buskoi-app", { private: true })], T0);
    equal(logs(sql)[0]?.class, "sensitive", "a repo that turns private closes its log at once");
    syncRepos(sql, [githubRepo("R5", "tagger")], T0);
    syncRepos(sql, [githubRepo("R5", "tagger-pro", { private: true })], T0);
    call(sql, agent, "log", { project: "tagger", did: "Tagged a note." });
    const late = logs(sql).find(({ title }) => title === "tagger");
    equal(late?.class, "sensitive", "its project still waits for the person to close it");
    const byHand = `---\nid: 01M6AM78G0STS7TB29G7A10HRK\ntype: Project\ntitle: diary notes\nurl: https://github.com/nadia/diary\n---\n`;
    const written = mutate(
      sql,
      { op: "create", path: "facts/projects/dn.md", raw: byHand, class: "normal" },
      human,
    );
    equal(written.status, "applied");
    call(sql, agent, "log", { project: "diary notes", did: "Wrote it up." });
    const hand = logs(sql).find(({ title }) => title === "diary notes");
    equal(hand?.class, "sensitive", "a project written by hand names a private repo by its address");
  },
};
