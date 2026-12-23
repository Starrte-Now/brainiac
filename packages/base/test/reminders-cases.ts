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
  returnReminders,
  setEmail,
  startCompany,
  takeReminders,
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

const DOCS = {
  lease: "01M7DDDDDDDDDDDDDDDDDDDDDD",
  insurance: "01M7EEEEEEEEEEEEEEEEEEEEEE",
  permit: "01M7FFFFFFFFFFFFFFFFFFFFFF",
} as const;

/** A company with a document at each of the 60, 30 and 7 day marks, its permit for owners only. */
function company(sql: Sql) {
  migrate(sql);
  startCompany(sql, "Acme Robotics", T0);
  for (const [path, id, title, expires, cls] of [
    ["documents/lease.md", DOCS.lease, "Office lease", "2027-01-10", "normal"],
    ["documents/insurance.md", DOCS.insurance, "Insurance", "2026-12-10", "normal"],
    ["documents/permit.md", DOCS.permit, "Work permit", "2026-11-20", "sensitive"],
  ] as const) {
    const raw = note(id, "Document", title, expires);
    const created = mutate(sql, { op: "create", path, raw, class: cls }, human());
    ok(created.status === "applied", JSON.stringify(created));
  }
  sql.all("DELETE FROM jobs");
}

const unsent = (sql: Sql) => sql.all("SELECT noteId FROM reminders WHERE sent = 0").length;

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

  "a company's reminder goes to one run of its job, and comes back only when that run reached nobody": (
    sql,
  ) => {
    company(sql);
    const [job] = reminds(sql, T0);
    ok(job);
    markDispatched(sql, [job.id], T0);
    const taken = takeReminders(sql, T0);
    same(taken.lines.toSorted(), [
      "Insurance expires 2026-12-10, in 25 days",
      "Office lease expires 2027-01-10, in 56 days",
    ]);
    equal(taken.private, 1);
    // The run died after mailing, or two runs came at once: the other has nothing to mail.
    same(takeReminders(sql, T0 + 1), { lines: [], private: 0, covered: [] });

    returnReminders(sql, taken.covered);
    same(takeReminders(sql, T0 + 2), taken);
    // One that came due since is mailed alone, not with what went out.
    const late = note("01M7GGGGGGGGGGGGGGGGGGGGGG", "Document", "Domain name", "2026-11-18");
    const added = mutate(
      sql,
      { op: "create", path: "documents/domain.md", raw: late, class: "normal" },
      human(),
    );
    ok(added.status === "applied");
    same(reminds(sql, T0 + 3), []);
    same(takeReminders(sql, T0 + 3).lines, ["Domain name expires 2026-11-18, in 3 days"]);
    equal(installReminders(sql, job.id, taken.covered), "installed");
    same(reminds(sql, T0 + 4), []);
    equal(nextReminder(sql, T0 + 4), day("2026-11-18"));
  },

  "a company's reminder nobody got goes again a day after its job gave up": (sql) => {
    company(sql);
    const [job] = reminds(sql, T0);
    ok(job);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      markDispatched(sql, [job.id], T0 + attempt);
      returnReminders(sql, takeReminders(sql, T0 + attempt).covered);
    }
    same(reminds(sql, T0 + 60 * 60_000), []);
    equal(reminds(sql, T0 + DAY_MS + MAX_ATTEMPTS).length, 1);
    equal(takeReminders(sql, T0 + DAY_MS + MAX_ATTEMPTS).lines.length, 2);
  },

  "what a person's job took is still theirs to get until it is sent": (sql, fixtures) => {
    record(sql, fixtures);
    const { id } = send(sql, T0);
    const taken = takeReminders(sql, T0);
    same(takeReminders(sql, T0), taken);
    equal(installReminders(sql, id, taken.covered), "installed");
    // A second run of the job that failed after the first one sent it puts nothing back.
    returnReminders(sql, taken.covered);
    equal(unsent(sql), 0);
  },

  "what came due while companies got no reminders isn't mailed once they do, only its next stage": (sql) => {
    company(sql);
    // As before companies had them: the job worked out what was due, mailed nobody and marked it sent.
    const before = send(sql, T0);
    equal(before.reminder.covered.length, 3);
    equal(installReminders(sql, before.id, before.reminder.covered), "installed");
    equal(unsent(sql), 0);

    same(reminds(sql, T0 + DAY_MS), []);
    same(takeReminders(sql, T0 + DAY_MS), { lines: [], private: 0, covered: [] });
    equal(nextReminder(sql, T0 + DAY_MS), day("2026-11-20"));
    equal(reminds(sql, day("2026-11-20")).length, 1);
    const next = takeReminders(sql, day("2026-11-20"));
    same([next.lines, next.private], [[], 1]);
  },

  "a company's reminders turned off mail nobody, and turned on again don't catch up": (sql) => {
    company(sql);
    setEmail(sql, "reminders", false);
    same(reminds(sql, T0), []);
    setEmail(sql, "reminders", true);
    same(reminds(sql, T0 + 1), []);
    equal(reminds(sql, day("2026-11-20")).length, 1);
  },
};
