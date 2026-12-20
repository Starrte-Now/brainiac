import { deepStrictEqual as same, equal, ok } from "node:assert/strict";

import {
  DAY_MS,
  digest,
  dueJobs,
  emails,
  getNote,
  installReminders,
  jobInput,
  markDispatched,
  MAX_ATTEMPTS,
  migrate,
  mutate,
  nextReminder,
  nextWake,
  reminderWork,
  setEmail,
} from "../src/index.ts";
import type { Context, Sql } from "../src/index.ts";
import type { Case, Fixture } from "./cases.ts";

const day = (d: string) => Date.parse(`${d}T00:00:00Z`);
const T0 = day("2026-11-15") + 9 * 3_600_000;
const human = (now = T0): Context => ({ actor: "human", now });

const note = (id: string, type: string, title: string, expires: string, extra: ReadonlyArray<string> = []) =>
  ["---", `id: ${id}`, `type: ${type}`, `title: ${title}`, `expires: ${expires}`, ...extra, "---", ""].join(
    "\n",
  );

function record(sql: Sql, fixtures: ReadonlyArray<Fixture>) {
  migrate(sql);
  const manifest = fixtures.find((f) => f.path === "okf-base.yaml");
  ok(manifest);
  sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", manifest.raw);
  const create = (path: string, raw: string, cls: "normal" | "sensitive") => {
    const created = mutate(sql, { op: "create", path, raw, class: cls }, human());
    ok(created.status === "applied", JSON.stringify(created));
    return created.noteId;
  };
  const certificate = create(
    "documents/aps-certificate.md",
    note("01M7AAAAAAAAAAAAAAAAAAAAAA", "Document", "APS certificate", "2026-12-20", ["kind: certificate"]),
    "normal",
  );
  const passport = create(
    "identity/passport-uto.md",
    note("01M7BBBBBBBBBBBBBBBBBBBBBB", "IdDocument", "Passport, Utopia", "2026-12-20", [
      "kind: passport",
      "issuer: UTO",
    ]),
    "sensitive",
  );
  sql.all("DELETE FROM jobs");
  return { certificate, passport };
}

function send(sql: Sql, now: number) {
  const job = dueJobs(sql, now).find((j) => j.kind === "remind");
  ok(job, "no remind job");
  markDispatched(sql, [job.id], now);
  ok(jobInput(sql, job.id), "the remind job went stale");
  return { id: job.id, reminder: reminderWork(sql, now) };
}

const reminds = (sql: Sql, now: number) => dueJobs(sql, now).filter((j) => j.kind === "remind");

const set = (sql: Sql, id: string, expires: string, now: number) => {
  const rev = getNote(sql, id)?.rev ?? 0;
  const result = mutate(
    sql,
    { op: "patch", noteId: id, baseRev: rev, ops: [{ op: "set", path: ["expires"], value: expires }] },
    human(now),
  );
  ok(result.status === "applied", JSON.stringify(result));
  sql.all("DELETE FROM jobs WHERE kind = 'index'");
};

export const remindersCases: Record<string, Case> = {
  "an expiring item is reminded once at each of 60, 30, 7 and 0 days, in one email, naming only normal notes":
    (sql, fixtures) => {
      const { certificate } = record(sql, fixtures);
      equal(nextWake(sql, T0), T0);
      const first = send(sql, T0);
      same(first.reminder.lines, ["APS certificate expires 2026-12-20, in 35 days"]);
      equal(first.reminder.private, 1);
      equal(first.reminder.covered.length, 2);
      equal(installReminders(sql, first.id, first.reminder.covered), "installed");
      same(reminds(sql, T0 + 1), []);
      equal(nextWake(sql, T0 + 1), day("2026-11-20"));
      same(reminds(sql, day("2026-11-20") - 1), []);
      const thirty = send(sql, day("2026-11-20"));
      same(thirty.reminder.lines, ["APS certificate expires 2026-12-20, in 30 days"]);
      equal(installReminders(sql, thirty.id, thirty.reminder.covered), "installed");
      for (const [at, line] of [
        ["2026-12-13", "APS certificate expires 2026-12-20, in 7 days"],
        ["2026-12-20", "APS certificate expires 2026-12-20, today"],
      ] as const) {
        equal(nextReminder(sql, day(at) - DAY_MS), day(at));
        const sent = send(sql, day(at));
        same(sent.reminder.lines, [line]);
        installReminders(sql, sent.id, sent.reminder.covered);
      }
      equal(nextReminder(sql, day("2026-12-20") + 1), undefined);
      same(reminds(sql, day("2026-12-25")), []);

      set(sql, certificate, "2027-12-20", day("2026-12-21"));
      same(reminds(sql, day("2026-12-21")), []);
      set(sql, certificate, "2026-12-26", day("2026-12-21"));
      const late = send(sql, day("2026-12-21"));
      same(late.reminder.lines, ["APS certificate expires 2026-12-26, in 5 days"]);
    },

  "a superseded item is never named, and a send that fails every attempt waits a day": (sql, fixtures) => {
    const { certificate } = record(sql, fixtures);
    const first = send(sql, T0);
    equal(installReminders(sql, first.id, first.reminder.covered), "installed");
    const newer = mutate(
      sql,
      {
        op: "create",
        path: "documents/aps-certificate-2027.md",
        raw: note("01M7CCCCCCCCCCCCCCCCCCCCCC", "Document", "APS certificate, renewed", "2027-01-10", [
          "supersedes: aps-certificate.md",
        ]),
        class: "normal",
      },
      human(day("2026-11-19")),
    );
    ok(newer.status === "applied");
    sql.all("DELETE FROM jobs WHERE kind = 'index'");
    const second = send(sql, day("2026-11-20"));
    same(second.reminder.lines, [
      "APS certificate, renewed expires 2027-01-10, in 51 days",
      // The passport's 30-day reminder, counted.
    ]);
    equal(second.reminder.private, 1);
    ok(second.reminder.covered.some((row) => row.noteId === certificate));

    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++)
      markDispatched(sql, [second.id], day("2026-11-20") + attempt);
    const failedAt = day("2026-11-20") + MAX_ATTEMPTS * 60 * 60_000;
    same(reminds(sql, failedAt), []);
    equal(sql.all<{ status: string }>("SELECT status FROM jobs WHERE kind = 'remind'")[0]?.status, "failed");
    const retry = (nextWake(sql, failedAt) ?? 0) - day("2026-11-20");
    ok(retry > 0 && retry <= DAY_MS + MAX_ATTEMPTS, `retries after ${retry} ms`);
    const again = send(sql, day("2026-11-21") + MAX_ATTEMPTS);
    equal(again.reminder.covered.length, second.reminder.covered.length);
    equal(installReminders(sql, again.id, again.reminder.covered), "installed");
    same(reminds(sql, day("2026-11-21") + MAX_ATTEMPTS + 1), []);
  },

  "turning reminders off stops them and leaves the weekly email on, and the reverse": (sql, fixtures) => {
    record(sql, fixtures);
    setEmail(sql, "reminders", false);
    same(emails(sql), { questions: true, reminders: false });
    same(reminds(sql, T0), []);
    equal(nextReminder(sql, T0 + 1), day("2026-11-20"));

    setEmail(sql, "reminders", true);
    same(reminds(sql, T0 + 1), []);
    const thirty = send(sql, day("2026-11-20"));
    same(thirty.reminder.lines, ["APS certificate expires 2026-12-20, in 30 days"]);
    equal(thirty.reminder.private, 1);
    setEmail(sql, "reminders", false);
    same(reminderWork(sql, day("2026-11-20")), { lines: [], private: 0, covered: thirty.reminder.covered });
    equal(installReminders(sql, thirty.id, thirty.reminder.covered), "installed");
    same(reminds(sql, day("2026-11-20") + 1), []);

    setEmail(sql, "reminders", true);
    setEmail(sql, "questions", false);
    same(emails(sql), { questions: false, reminders: true });
    equal(digest(sql, day("2026-12-13")), undefined);
    const seven = send(sql, day("2026-12-13"));
    same(seven.reminder.lines, ["APS certificate expires 2026-12-20, in 7 days"]);
  },
};
