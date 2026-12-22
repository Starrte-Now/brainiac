#!/usr/bin/env node
// `vp run struggles --stage <stage>`: where people and their agents get stuck, from "Help improve Kipi" events
// (Neon `usage_events`, apps/worker/src/usage.ts). Ranked by how many people hit each problem, so one person's bad
// day doesn't outrank something everyone trips on.
//   --since 7d       how far back (default 7d)
//   --user <who>     one person's events in order: their email, or the start of their record's id
//   --emails         name people by email, from Clerk (default: the start of their record's id)
//   --limit 15       how many rows a section holds (default 15)
//   --json           the summary, or the person's events, as JSON for an agent
// Events hold no note content, but reports and messages are people's and agents' own words, so keep this output out
// of public issues.
import * as S from "effect/Schema";
import { parseArgs } from "node:util";

import { agentWork, workSections } from "./agent-work.ts";
import { dopplerConfig, secret, sinceMs } from "./logs.ts";
import { queryStage } from "./neon.ts";

export interface Event {
  readonly baseId: string;
  readonly ownerId: string;
  readonly at: number;
  readonly source: "site" | "agent" | "person";
  readonly name: string;
  readonly session: string | null;
  readonly data: S.JsonObject;
}

const isObject = S.is(S.JsonObject);

/** Whether a row Neon gave back is an event, checked rather than trusted. */
const isEvent = (row: unknown): row is Event =>
  isObject(row) &&
  ["baseId", "ownerId", "name"].every((key) => typeof row[key] === "string") &&
  typeof row["at"] === "number" &&
  typeof row["source"] === "string" &&
  ["site", "agent", "person"].includes(row["source"]) &&
  (row["session"] === null || typeof row["session"] === "string") &&
  isObject(row["data"]);

export const parseEvents = (rows: ReadonlyArray<unknown>): Array<Event> => rows.filter(isEvent);

const word = (value: unknown) =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";

/** What went wrong in an event, as one line two people's same problem share; undefined when nothing did. */
export function problemOf({ name, data }: Event): string | undefined {
  const page = word(data["page"]);
  switch (name) {
    case "rage":
      return `clicked over and over: ${word(data["at"])} on ${page}`;
    case "dead":
      return `click did nothing: ${word(data["at"])} on ${page}`;
    case "alert":
      return `error shown: ${word(data["at"])} on ${page}`;
    case "crash":
      return `crash: ${word(data["error"])} ${word(data["message"])} ${word(data["at"])} on ${page}`;
    case "abandon":
      return `form left: ${word(data["form"])} at ${word(data["last"])} on ${page}`;
    case "field":
      return `field ${word(data["problem"])}: ${word(data["field"])}`;
    case "passkey":
      return data["outcome"] === "signed" ? undefined : `passkey ${word(data["outcome"])} on ${page}`;
    case "sync":
      return data["state"] === "back" ? undefined : `edit not synced (${word(data["state"])}) on ${page}`;
    case "find":
      return data["results"] === 0 ? "go to a note found nothing" : undefined;
    case "request": {
      const status = Number(data["status"]);
      const what = `${word(data["method"])} ${word(data["path"])}`;
      // 409 with a plan to sign is how an approval starts, not a failure.
      if (status === 409) return undefined;
      return status === 0
        ? `request never answered: ${what}`
        : status >= 400
          ? `request ${status}: ${what}`
          : `slow request: ${what}`;
    }
    default:
      return undefined;
  }
}

/** Outcomes of an agent's call that mean it didn't get what it asked for. */
const FAILED = new Set(["error", "invalid", "conflict", "forbidden", "crashed"]);
const failedCall = (event: Event) => FAILED.has(word(event.data["outcome"]));

export interface Problem {
  readonly what: string;
  readonly people: number;
  readonly times: number;
}

function ranked(found: ReadonlyArray<{ readonly what: string; readonly baseId: string }>): Array<Problem> {
  return [...Map.groupBy(found, ({ what }) => what)]
    .map(([what, all]) => ({ what, people: new Set(all.map((one) => one.baseId)).size, times: all.length }))
    .toSorted((a, b) => b.people - a.people || b.times - a.times);
}

/** Three or more calls in a row to one tool on one connection, each failing: an agent that can't get past it. */
function loops(calls: ReadonlyArray<Event>): Array<{ readonly what: string; readonly baseId: string }> {
  return [...Map.groupBy(calls, (event) => `${event.baseId}:${event.session}`).values()].flatMap((own) => {
    const found: Array<{ what: string; baseId: string }> = [];
    let run = 0;
    let tool = "";
    for (const event of own.toSorted((a, b) => a.at - b.at)) {
      const called = word(event.data["tool"]);
      run = failedCall(event) ? (called === tool ? run + 1 : 1) : 0;
      tool = called;
      if (run === 3) found.push({ what: `stuck on ${called}`, baseId: event.baseId });
    }
    return found;
  });
}

/** What each laptop's latest report (apps/cli health.ts) says is wrong with its sync now. */
function laptopTrouble(
  events: ReadonlyArray<Event>,
): Array<{ readonly what: string; readonly baseId: string }> {
  const laptops = Map.groupBy(
    events.filter((event) => event.name === "laptop"),
    (event) => `${event.baseId}:${event.session}`,
  );
  return [...laptops.values()].flatMap((own) => {
    const last = own.toSorted((a, b) => b.at - a.at)[0];
    if (!last) return [];
    const { baseId, data } = last;
    return [
      ...(data["paused"] === "no" ? [] : [`sync paused: ${word(data["paused"])}`]),
      ...(Number(data["late"] ?? 0) > 0 ? ["saves the system never reported"] : []),
      ...Object.keys(data).flatMap((key) => (key.startsWith("held.") ? [`not synced: ${key.slice(5)}`] : [])),
    ].map((what) => ({ what: `${what} (${word(data["platform"])})`, baseId }));
  });
}

const STEPS = ["tour", "connect", "add", "check", "reuse"] as const;

/** Everything the report prints, from the events of a period. */
export function summarize(events: ReadonlyArray<Event>) {
  const people = Map.groupBy(events, (event) => event.baseId);
  const calls = events.filter((event) => event.name === "call");
  const said = (name: string) =>
    events.filter((event) => event.name === name).toSorted((a, b) => b.at - a.at);
  const steps = events.filter((event) => event.name === "steps");
  return {
    people: people.size,
    events: events.length,
    setup: STEPS.map((step) => ({
      step,
      people: new Set(
        steps.flatMap((event) => (word(event.data["done"]).split(",").includes(step) ? [event.baseId] : [])),
      ).size,
      of: new Set(steps.map((event) => event.baseId)).size,
    })),
    site: ranked(
      events.flatMap((event) => {
        const what = event.source === "site" ? problemOf(event) : undefined;
        return what === undefined ? [] : [{ what, baseId: event.baseId }];
      }),
    ),
    tools: [...Map.groupBy(calls, (event) => word(event.data["tool"]))]
      .map(([tool, all]) => ({
        tool,
        calls: all.length,
        failed: all.filter(failedCall).length,
        empty: all.filter((event) => event.data["outcome"] === "empty").length,
      }))
      .toSorted((a, b) => b.failed - a.failed || b.calls - a.calls),
    agents: ranked([
      ...calls.filter(failedCall).map(({ baseId, data }) => ({
        baseId,
        what: [data["tool"], data["outcome"], data["why"]].map(word).filter(Boolean).join(": "),
      })),
      ...loops(calls),
    ]),
    work: agentWork(events),
    laptops: ranked(laptopTrouble(events)),
    reports: said("report"),
    feedback: said("feedback"),
    struggling: [...people]
      .map(([baseId, own]) => ({
        baseId,
        ownerId: own[0]?.ownerId ?? "",
        problems: own.filter(
          (event) => problemOf(event) !== undefined || (event.name === "call" && failedCall(event)),
        ).length,
        events: own.length,
        last: Math.max(...own.map((event) => event.at)),
      }))
      .toSorted((a, b) => b.problems - a.problems),
  };
}

const time = (at: number) => new Date(at).toISOString().slice(0, 16);

/** An event as one line of a person's timeline. */
const line = ({ at, source, name, data }: Event) =>
  `${time(at)} ${source.padEnd(6)} ${name.padEnd(8)} ${Object.entries(data)
    .map(([key, value]) => `${key}=${typeof value === "object" ? JSON.stringify(value) : word(value)}`)
    .join(" ")}`;

const problemLine = ({ what, people, times }: Problem) =>
  `${people} ${people === 1 ? "person" : "people"}, ${times}x  ${what}`;

/** The summary as text, each section led by what most people hit. */
export function lines(
  summary: ReturnType<typeof summarize>,
  limit: number,
  who: (person: { readonly baseId: string; readonly ownerId: string }) => string,
): Array<string> {
  const section = (title: string, rows: ReadonlyArray<string>) =>
    rows.length === 0 ? [] : ["", title, ...rows.slice(0, limit).map((row) => `  ${row}`)];
  return [
    `${summary.people} people, ${summary.events} events`,
    ...section(
      "Setup: how many finished each step",
      summary.setup[0]?.of ? summary.setup.map(({ step, people, of }) => `${step}: ${people} of ${of}`) : [],
    ),
    ...section("On the site", summary.site.map(problemLine)),
    ...section("Agents: what failed", summary.agents.map(problemLine)),
    ...section(
      "Agents: by tool",
      summary.tools.map((t) => `${t.tool}: ${t.calls} calls, ${t.failed} failed, ${t.empty} found nothing`),
    ),
    ...workSections(summary.work).flatMap(({ title, rows }) => section(title, rows)),
    ...section("Laptops: what isn't syncing now", summary.laptops.map(problemLine)),
    ...section(
      "Agents: reports",
      summary.reports.map(
        ({ at, baseId, ownerId, data }) =>
          `${time(at)} ${who({ baseId, ownerId })} ${word(data["client"])} ${word(data["kind"])}${data["blocked"] === true ? " (blocked)" : ""} ${word(data["tool"])}: ${word(data["goal"])} | ${word(data["happened"])}${data["wish"] ? ` | wish: ${word(data["wish"])}` : ""}`,
      ),
    ),
    ...section(
      "People: messages",
      summary.feedback.map(
        ({ at, baseId, ownerId, data }) =>
          `${time(at)} ${who({ baseId, ownerId })} on ${word(data["page"])}: ${word(data["text"])}`,
      ),
    ),
    ...section(
      "People: who hit the most",
      summary.struggling
        .filter(({ problems }) => problems > 0)
        .map((p) => `${who(p)}: ${p.problems} problems in ${p.events} events, last seen ${time(p.last)}`),
    ),
  ];
}

/** Clerk's users matching `query`, as user id to email. */
async function clerkUsers(stage: string, query: URLSearchParams): Promise<Map<string, string>> {
  const key = secret("CLERK_SECRET_KEY", dopplerConfig(stage));
  if (!key) throw new Error(`Couldn't read CLERK_SECRET_KEY from Doppler ${dopplerConfig(stage)}.`);
  const res = await fetch(`https://api.clerk.com/v1/users?${query.toString()}`, {
    headers: { authorization: `Bearer ${key}` },
  });
  if (!res.ok) throw new Error(`Clerk answered ${res.status}.`);
  const users: unknown = await res.json();
  if (!Array.isArray(users)) throw new Error("Clerk answered without a list of users.");
  return new Map(
    users.flatMap((user: unknown): Array<[string, string]> => {
      if (!isObject(user) || typeof user["id"] !== "string") return [];
      const { id, email_addresses: addresses } = user;
      const first: unknown = Array.isArray(addresses) ? addresses[0] : undefined;
      return [
        [id, isObject(first) && typeof first["email_address"] === "string" ? first["email_address"] : id],
      ];
    }),
  );
}

const MOST = 50_000;

/** A stage's events from the last `since`, newest first: everyone's, or one person's by record or user id. */
export async function readEvents(stage: string, since: string, person = ""): Promise<Array<Event>> {
  const rows = await queryStage(
    stage,
    `select e."baseId", b."ownerId", (extract(epoch from e."createdAt") * 1000)::float8 as "at",
            e."source", e."name", e."session", e."data"
     from "usage_events" e join "bases" b on b."id" = e."baseId"
     where e."createdAt" > now() - make_interval(secs => $1)
       and ($2 = '' or starts_with(e."baseId", $2) or b."ownerId" = $2)
     order by e."createdAt" desc limit ${MOST}`,
    [Math.round(sinceMs(since) / 1000), person],
  );
  const events = parseEvents(rows);
  if (rows.length === MOST) console.warn(`Only the newest ${MOST} events: narrow it with --since.`);
  if (events.length < rows.length)
    console.warn(`Skipped ${rows.length - events.length} rows it couldn't read.`);
  return events;
}

async function main() {
  const { values } = parseArgs({
    options: {
      stage: { type: "string" },
      since: { type: "string", default: "7d" },
      user: { type: "string" },
      emails: { type: "boolean", default: false },
      limit: { type: "string", default: "15" },
      json: { type: "boolean", default: false },
    },
  });
  const { stage, user } = values;
  if (!stage) throw new Error("Pass --stage, e.g. --stage prod.");
  let person = user;
  if (user?.includes("@")) {
    [person] = (await clerkUsers(stage, new URLSearchParams({ email_address: user }))).keys();
    if (!person) throw new Error("Nobody signed up with that address.");
  }
  const events = await readEvents(stage, values.since, person);
  if (person !== undefined) {
    const own = events.toReversed();
    console.log(values.json ? JSON.stringify(own, null, 2) : own.map(line).join("\n"));
    return;
  }
  const summary = summarize(events);
  const owners = summary.struggling.map(({ ownerId }) => ownerId);
  const emails = new Map<string, string>();
  // Clerk takes 100 ids a request.
  if (values.emails)
    for (let at = 0; at < owners.length; at += 100)
      for (const [id, email] of await clerkUsers(
        stage,
        new URLSearchParams([
          ["limit", "100"],
          ...owners.slice(at, at + 100).map((owner): [string, string] => ["user_id", owner]),
        ]),
      ))
        emails.set(id, email);
  const who = ({ baseId, ownerId }: { readonly baseId: string; readonly ownerId: string }) =>
    emails.get(ownerId) ?? baseId.slice(0, 8);
  console.log(
    values.json ? JSON.stringify(summary, null, 2) : lines(summary, Number(values.limit), who).join("\n"),
  );
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
