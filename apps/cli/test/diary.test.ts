import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { monthsOf, reposIn, sendWork, shown, workIn } from "../src/diary.ts";

const made: Array<string> = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), "kipi-diary-"));
  made.push(dir);
  return dir;
};
const NADIA = "nadia.karim@example.edu";

function repo(dir: string, remote?: string) {
  mkdirSync(dir, { recursive: true });
  const git = (env: Record<string, string>, ...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-C", dir, ...args], { env: { ...process.env, ...env }, stdio: "pipe" });
  git({}, "init", "-q", "-b", "main");
  git({}, "config", "user.email", NADIA);
  git({}, "config", "user.name", "Nadia Karim");
  git({}, "config", "commit.gpgsign", "false");
  if (remote) git({}, "remote", "add", "origin", remote);
  const commit = (date: string, subject: string, files: Record<string, string>, email = NADIA) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    git({}, "add", "-A");
    const at = `${date}T12:00:00+06:00`;
    git(
      { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, GIT_AUTHOR_EMAIL: email },
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      subject,
    );
  };
  return { commit, git };
}
const code = (lines: number, name = "x") =>
  Array.from({ length: lines }, (_, i) => `const ${name}${i} = ${i};`).join("\n");

const inMemory = (subject: string, lines = 1) => ({ at: "2026-12-01T10:00:00Z", subject, lines });

describe("kipi diary, reading a repo", () => {
  it("says what the person built each month, features before cleanups, and never a teammate's work", async () => {
    const dir = join(folder(), "buskoi");
    const { commit } = repo(dir, "git@github.com:Nadia/BusKoi.git");
    commit("2026-10-03", "Initial commit", {
      "README.md":
        '<!-- draft > notes -->\n# BusKoi\n\n<p align="center"><img src="logo.png"></img></p>\n\n![badge](https://img.shields.io/x.png)\n\nLive bus arrival times for [Dhaka](https://dhaka.example), from the operator\'s GPS feed.\n\n![map](https://buskoi.example/map.png)\n',
      "package.json": '{\n  "dependencies": {\n    "react": "20.0.0",\n    "left-pad": "1.0.0"\n  }\n}\n',
    });
    commit("2026-10-05", "feat: show buses on the map (#12)", { "src/map.ts": code(60) });
    commit("2026-10-05", "refactor: rename everything", { "src/names.ts": code(200, "y") });
    commit("2026-10-09", "chore: bump deps", { "pnpm-lock.yaml": code(3000) });
    commit("2026-11-02", "fix: a late bus no longer jumps", { "src/late.ts": code(20) });
    commit("2026-11-04", "fix: rotate, api key: sk_live_9aF3kQ2mZx81LpWqT7", { "src/key.ts": code(1) });
    commit("2026-11-03", "feat: payments", { "src/pay.ts": code(400, "z") }, "rumana@example.com");

    const work = await workIn(dir);
    expect(work).toEqual({
      project: "buskoi",
      repo: "github.com/nadia/buskoi",
      about: "Live bus arrival times for Dhaka, from the operator's GPS feed.",
      stack: ["TypeScript", "react"],
      links: ["https://buskoi.example/map.png"],
      months: [
        {
          month: "2026-10",
          commits: 4,
          days: 3,
          did: ["feat: show buses on the map", "refactor: rename everything"],
        },
        {
          month: "2026-11",
          commits: 2,
          days: 2,
          did: ["fix: a late bus no longer jumps", "fix: rotate, api key [secret]"],
        },
      ],
    });
    expect(JSON.stringify(work)).not.toContain("payments");
    expect((await workIn(dir, "2026-11-01"))?.months).toHaveLength(1);
    expect(work && shown(work)[0]).toBe("buskoi (github.com/nadia/buskoi)");
  });

  it("names a worktree's project after its repo, finds repos in a folder, and passes over others' and none", async () => {
    const root = folder();
    const { commit, git } = repo(join(root, "work", "tagline"));
    commit("2026-12-01", "feat: label sentences", { "a.py": code(5) });
    git({}, "worktree", "add", "-q", join(root, "task-4821"), "-b", "task");
    repo(join(root, "work", "node_modules", "dep")).commit("2026-12-01", "feat: x", { "a.js": "1" });
    repo(join(root, "work", "theirs")).commit("2026-12-01", "feat: x", { "a.js": "1" }, "rumana@example.com");
    expect(reposIn(root).toSorted()).toEqual(
      [join(root, "task-4821"), join(root, "work", "tagline"), join(root, "work", "theirs")].toSorted(),
    );
    expect((await workIn(join(root, "task-4821")))?.project).toBe("tagline");
    expect(await workIn(join(root, "work", "theirs"))).toBeUndefined();
    expect(await workIn(root)).toBeUndefined();
  });

  it("counts a rebased commit once, and still says something for a month of chores", () => {
    expect(monthsOf([inMemory("feat: a"), inMemory("feat: a"), inMemory("chore: b")])).toEqual([
      { month: "2026-12", commits: 2, days: 1, did: ["feat: a"] },
    ]);
    expect(monthsOf([inMemory("chore: b")])[0]?.did).toEqual(["chore: b"]);
  });

  it("stops at once when a repo is left out or the diary turned off while it runs", async () => {
    const root = folder();
    const repos = ["a", "b", "c", "d"].map((name) => join(root, name));
    for (const dir of repos) repo(dir).commit("2026-12-01", "feat: x", { "a.ts": "1" });
    const sent: Array<unknown> = [];
    const done = await sendWork(
      repos,
      async (_name, args) => {
        sent.push(args);
        return { status: "logged" };
      },
      { skip: () => (sent.length > 0 ? ["b"] : []), stopped: () => sent.length === 2 },
    );
    expect([done.logged, done.lines]).toEqual([2, ["a: 1 month", "b: left out", "c: 1 month"]]);
  });

  it("runs nothing a repo's own config names, and sends the rest when one repo fails", async () => {
    const root = folder();
    const trap = join(root, "ran");
    const evil = repo(join(root, "evil"));
    evil.commit("2026-12-01", "feat: x", { "a.ts": "1", ".gitattributes": "* diff=evil" });
    for (const key of [
      "diff.external",
      "diff.evil.command",
      "diff.evil.textconv",
      "core.pager",
      "core.fsmonitor",
    ])
      evil.git({}, "config", key, `touch ${trap} #`);
    const sent: Array<unknown> = [];
    const done = await sendWork([join(root, "evil"), join(root, "gone")], async (_name, args) => {
      sent.push(args);
      return { status: "logged" };
    });
    expect(done.logged).toBe(1);
    expect(sent).toHaveLength(1);
    expect(reposIn(root)).toHaveLength(1);
    expect(existsSync(trap)).toBe(false);
  });
});
