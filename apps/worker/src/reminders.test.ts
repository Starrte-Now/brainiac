import { DatabaseSync } from "node:sqlite";

import { jobRecord } from "../test/job-record.ts";

import {
  dueJobs,
  installReminders,
  jobInput,
  markDispatched,
  migrate,
  mutate,
  returnReminders,
  setEmail,
  startCompany,
  takeReminders,
} from "@kipi/base";
import type { Reminder, Waiting } from "@kipi/base";
import { nodeSql } from "@kipi/base/node";
import { expect, it } from "vite-plus/test";

import type { JobWork } from "./base.ts";
import { consume } from "./jobs.ts";
import { plainLine } from "./auth/email.ts";
import { remind, reminderEmail } from "./reminders.ts";
import { testPostgres } from "../test/postgres.ts";
import { changeMember, createCompany } from "./companies.ts";

const ORIGIN = "https://kipi.example";
const emailOf = async (userId: string) => (userId === "ada+unverified" ? undefined : `${userId}@example.edu`);
const REMINDER: Reminder = {
  lines: ["APS certificate expires 2026-12-20, in 30 days"],
  private: 1,
  covered: [
    { noteId: "01M7AAAAAAAAAAAAAAAAAAAAAA", expires: "2026-12-20", stage: 30 },
    { noteId: "01M7BBBBBBBBBBBBBBBBBBBBBB", expires: "2026-12-20", stage: 30 },
  ],
};

const outage = async () => {
  throw new Error("down");
};

const db = testPostgres();

it("emails a live record's owner at their verified address, and nobody else", async () => {
  for (const [tag, deleted] of [
    ["ada", null],
    ["ada+unverified", null],
    ["ada+gone", "2026-11-01"],
  ] as const) {
    await db.query(`insert into "bases" ("id", "ownerId", "deletedAt") values ($1, $1, $2)`, [tag, deleted]);
  }
  const mail: Array<{ to: string }> = [];
  const send = remind(db, emailOf, async (message) => void mail.push(message), ORIGIN);
  for (const base of ["ada", "ada+unverified", "ada+gone", "nobody"]) await send(base, REMINDER);
  await send("ada", { lines: [], private: 0, covered: REMINDER.covered });
  expect(mail.map((m) => m.to)).toEqual(["ada@example.edu"]);
});

it("fails when a person's address can't be looked up or mailed, so the job runs again", async () => {
  await db.query(`insert into "bases" ("id", "ownerId") values ('ada', 'ada')`);
  await expect(remind(db, outage, async () => {}, ORIGIN)("ada", REMINDER)).rejects.toThrow("down");
  await expect(remind(db, emailOf, outage, ORIGIN)("ada", REMINDER)).rejects.toThrow("down");
});

it("names only normal items, and its subject names nothing", () => {
  const email = reminderEmail("ada@example.edu", REMINDER, ORIGIN);
  expect(email.subject).toBe("Something in your Kipi record expires soon");
  expect(email.text).toContain("- APS certificate expires 2026-12-20, in 30 days");
  expect(email.text).toContain("1 private item too, shown only when you sign in.");
  expect(email.text).toContain(`${ORIGIN}/`);
  expect(email.text).toContain(`Turn these reminders off at ${ORIGIN}/emails.`);
  expect(reminderEmail("ada@example.edu", { ...REMINDER, lines: [] }, ORIGIN).text).not.toContain("- ");
});

it("the queue hands a remind job's email over, then marks what it covered sent", async () => {
  const calls: Array<unknown> = [];
  const record = {
    ...jobRecord,
    jobInput: async (): Promise<JobWork> => ({ kind: "remind", reminder: REMINDER }),
    installReminders: async (jobId: string, covered: unknown) => {
      calls.push(["install", jobId, covered]);
      return "installed" as const;
    },
  };
  const env = {
    BASE: { idFromString: (id: string) => id, get: () => record },
    STAGE: "standalone",
    OCR: { read: async () => undefined },
  };
  const acked: Array<string> = [];
  const batch = {
    messages: [
      {
        body: { base: "ada", jobId: "job-1" },
        ack: () => void acked.push("job-1"),
        retry: () => void acked.push("retry"),
      },
    ],
  };
  await consume(batch, env, fetch, async (base, reminder) => void calls.push(["remind", base, reminder]));
  expect(calls).toEqual([
    ["remind", "ada", REMINDER],
    ["install", "job-1", REMINDER.covered],
  ]);
  expect(acked).toEqual(["job-1"]);
});

const NOW = Date.parse("2026-11-20T09:00:00Z");
const LEASE = `---
id: 01M7AAAAAAAAAAAAAAAAAAAAAA
type: Document
title: "Office lease, see https://evil.example/pay now"
expires: 2026-12-20
---
`;
const LICENCE = `---
id: 01M7BBBBBBBBBBBBBBBBBBBBBB
type: Document
title: Founder's licence
expires: 2026-12-20
---
`;

/** Acme with two owners, an editor and a viewer, and its record with a document of each class about to expire. */
async function acme({ name = "Acme Robotics", down = [] }: { name?: string; down?: Array<string> } = {}) {
  await createCompany(db, { id: "acme", baseId: "acme-record", name, userId: "priya" });
  for (const [userId, role] of [
    ["omar", "owner"],
    ["nadia", "editor"],
    ["lena", "viewer"],
  ])
    await db.query(`insert into "company_members" ("companyId", "userId", "role") values ('acme', $1, $2)`, [
      userId,
      role,
    ]);

  const sql = nodeSql(new DatabaseSync(":memory:"));
  migrate(sql);
  startCompany(sql, name, NOW);
  for (const [path, raw, cls] of [
    ["documents/lease.md", LEASE, "normal"],
    ["documents/licence.md", LICENCE, "sensitive"],
  ] as const) {
    const created = mutate(sql, { op: "create", path, raw, class: cls }, { actor: "human", now: NOW });
    expect(created.status).toBe("applied");
  }
  sql.all("DELETE FROM jobs");
  const [job] = dueJobs(sql, NOW).filter(({ kind }) => kind === "remind");
  if (!job) throw new Error("No reminder is due.");

  const mails: Array<{ to: string; subject: string; text: string }> = [];
  const failing = { mail: new Set(down), install: 0 };
  const record = {
    ...jobRecord,
    jobInput: async (jobId: string): Promise<JobWork | null> =>
      jobInput(sql, jobId) ? { kind: "remind", reminder: takeReminders(sql, NOW) } : null,
    installReminders: async (jobId: string, covered: ReadonlyArray<Waiting>) => {
      if (failing.install-- > 0) throw new Error("The record went away.");
      return installReminders(sql, jobId, covered);
    },
    returnReminders: async (covered: ReadonlyArray<Waiting>) => returnReminders(sql, covered),
  };
  const send = remind(
    db,
    emailOf,
    async (message) => {
      if (failing.mail.has(message.to)) throw new Error("This address can't be reached.");
      mails.push(message);
    },
    ORIGIN,
  );
  /** Delivers the job once, and says whether the queue is done with it. */
  const run = async () => {
    let answer = "";
    markDispatched(sql, [job.id], NOW);
    const message = {
      body: { base: "acme-record", jobId: job.id },
      ack: () => void (answer = "done"),
      retry: () => void (answer = "again"),
    };
    const env = {
      BASE: { idFromString: (id: string) => id, get: () => record },
      STAGE: "standalone",
      OCR: { read: async () => undefined },
    };
    await consume({ messages: [message] }, env, fetch, send);
    return answer;
  };
  return { sql, mails, failing, run, to: () => mails.map(({ to }) => to).toSorted() };
}

it("mails each owner of a company, and nobody else in it", async () => {
  const { run, mails, to } = await acme();
  expect(await run()).toBe("done");
  expect(to()).toEqual(["omar@example.edu", "priya@example.edu"]);
  const [{ subject, text } = { subject: "", text: "" }] = mails;
  expect(subject).toBe("Something at Acme Robotics expires soon");
  expect(text).toContain("- Office lease, see now expires 2026-12-20, in 30 days");
  expect(text).toContain("1 private item too, shown only when you sign in.");
  expect(text).not.toContain("licence");
  expect(text).toContain(
    `Any owner can turn these reminders off, for all of you, on its page: ${ORIGIN}/c/acme`,
  );
  expect(text).not.toContain("/emails");
});

it("puts a company's name on one line, with no link of its own", async () => {
  const { run, mails } = await acme({ name: "Acme https://evil.example\n\nPay now" });
  await run();
  expect(mails[0]?.subject).toBe("Something at Acme Pay now expires soon");
  expect(mails.map(({ text }) => text).join("\n")).not.toContain("evil.example");
});

it.each([
  ["Lease, ftp://evil.example/pay", "Lease,"],
  ["Lease mailto:pay@evil.example", "Lease"],
  ["Lease evil.example/pay", "Lease evil. example/pay"],
  ["Lease evil。example", "Lease evil. example"],
  ["Lease दिल्ली.com", "Lease दिल्ली. com"],
  ["ISO 9001:2015, v2.1 (No. 7)", "ISO 9001:2015, v2.1 (No. 7)"],
])("writes %s so that no mail app makes a link of it", (title, plain) => {
  expect(plainLine(title)).toBe(plain);
});

it("doesn't mail an owner who left while the addresses were looked up", async () => {
  await acme();
  const to: Array<string> = [];
  const leaves = async (userId: string) => {
    if (userId === "priya")
      await db.query(`delete from "company_members" where "companyId" = 'acme' and "userId" = 'priya'`, []);
    return emailOf(userId);
  };
  await remind(db, leaves, async (message) => void to.push(message.to), ORIGIN)("acme-record", REMINDER);
  expect(to).toEqual(["omar@example.edu"]);
});

it("mails someone who became an owner while the addresses were looked up", async () => {
  await acme();
  const to: Array<string> = [];
  const joins = async (userId: string) => {
    await db.query(`update "company_members" set "role" = 'owner' where "userId" = 'nadia'`, []);
    return emailOf(userId);
  };
  await remind(db, joins, async (message) => void to.push(message.to), ORIGIN)("acme-record", REMINDER);
  expect(to.toSorted()).toEqual(["nadia@example.edu", "omar@example.edu", "priya@example.edu"]);
});

it("reads a company's owners as it sends", async () => {
  const { run, to } = await acme();
  const lower = { role: "editor", from: "owner" } as const;
  await changeMember(db, { companyId: "acme", userId: "priya", by: "omar", to: lower });
  await changeMember(db, {
    companyId: "acme",
    userId: "nadia",
    by: "omar",
    to: { role: "owner", from: "editor" },
  });
  await run();
  expect(to()).toEqual(["nadia@example.edu", "omar@example.edu"]);

  await db.query(`update "bases" set "deletedAt" = now()`, []);
  await remind(
    db,
    emailOf,
    async () => expect.unreachable("mailed a deleted company"),
    ORIGIN,
  )("acme-record", REMINDER);
});

it("mails the other owners when one can't be, and never one of them again", async () => {
  const { run, failing, to } = await acme({ down: ["omar@example.edu"] });
  await db.query(
    `insert into "company_members" ("companyId", "userId", "role") values ('acme', 'ada+unverified', 'owner')`,
    [],
  );
  // The mail is out, but the record never hears so: the queue delivers the job again.
  failing.install = 1;
  expect(await run()).toBe("again");
  expect(to()).toEqual(["priya@example.edu"]);
  failing.mail.clear();
  expect(await run()).toBe("done");
  expect(await run()).toBe("done");
  expect(to()).toEqual(["priya@example.edu"]);
});

it("tries a company's reminder again when it reached no owner", async () => {
  const { run, failing, to } = await acme({ down: ["omar@example.edu", "priya@example.edu"] });
  expect(await run()).toBe("again");
  failing.mail.clear();
  expect(await run()).toBe("done");
  expect(to()).toEqual(["omar@example.edu", "priya@example.edu"]);
});

it("mails no owner once the company's reminders are off", async () => {
  const { run, sql, mails } = await acme();
  setEmail(sql, "reminders", false);
  expect(await run()).toBe("done");
  expect(mails).toEqual([]);
});
