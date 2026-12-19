import { deepStrictEqual, equal, ok, partialDeepStrictEqual } from "node:assert/strict";

import type { Agent } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

const ROLE = "01M6AGSCW0VCVQ4638KZVD05RK"; // fixtures/nadia/facts/roles/acme-intern-2025.md

// An agent at propose level changes her role; the change waits as a proposal, with no time set to apply on its own,
// and the role stays as it was until she accepts it on the site. Then the role carries the new value, for her and
// for the agent. The agent's side is scripted (agent.ts), so no model runs.
export default {
  next: "/proposals",
  steps: [
    {
      name: "an agent's change to her role waits for her",
      run: async (page, { agent }) => {
        const before = await roleOf(agent);
        const updated = await agent.call("update", {
          id: ROLE,
          rev: before.rev,
          set: { title_short: "Robotics intern" },
        });
        if (!updated.ok || !isWaiting(updated.value))
          throw new Error(`update didn't wait for her: ${JSON.stringify(updated)}`);
        await page.getByText("Robotics intern", { exact: true }).waitFor();
        const meanwhile = await roleOf(agent);
        if (meanwhile.rev !== before.rev || meanwhile.titleShort !== before.titleShort)
          throw new Error(`the role changed before she decided: ${JSON.stringify(meanwhile)}`);
      },
    },
    {
      name: "she accepts it, and the role has the new value",
      run: async (page, { agent }) => {
        await page.getByRole("button", { name: "Accept" }).click();
        await page.getByText("Robotics intern", { exact: true }).waitFor({ state: "detached" });
        await page.getByRole("treeitem", { name: "acme-intern-2025.md" }).click();
        await page.waitForURL(new RegExp(`/n/${ROLE}$`));
        await page
          .getByRole("textbox", { name: /^title_short/ })
          .and(page.locator('[value="Robotics intern"]'))
          .waitFor();
        const after = await roleOf(agent);
        if (after.titleShort !== "Robotics intern")
          throw new Error(`the agent still reads ${String(after.titleShort)}`);
      },
    },
  ],
} satisfies Scenario;

/** The role as the agent reads it: its rev and `title_short`. */
async function roleOf(agent: Agent) {
  const got = await agent.call("get", { ids: [ROLE] });
  const notes: unknown =
    got.ok && got.value && typeof got.value === "object" && "notes" in got.value
      ? got.value.notes
      : undefined;
  const note: unknown = Array.isArray(notes)
    ? notes.find((n: unknown) => !!n && typeof n === "object" && "id" in n && n.id === ROLE)
    : undefined;
  if (!note || typeof note !== "object" || !("rev" in note) || typeof note.rev !== "number")
    throw new Error(`get answered ${JSON.stringify(got)}`);
  const fields: unknown = "fields" in note ? note.fields : undefined;
  const titleShort: unknown =
    fields && typeof fields === "object" && "title_short" in fields ? fields.title_short : undefined;
  return { rev: note.rev, titleShort };
}

/** A proposal that waits for the person: nothing will apply it on its own (`autoApplyAt` null). */
const isWaiting = (value: unknown) =>
  !!value &&
  typeof value === "object" &&
  "status" in value &&
  value.status === "proposed" &&
  "autoApplyAt" in value &&
  value.autoApplyAt === null;

const summary = "Arrival times come from the operator's GPS feed.";
const original = "Public repository under the MIT licence.\n";
const progress = (next: string) =>
  `Decision: Cache timetables\nWhy: Tunnels lose signal\nNext: ${next}\nOpen: unknown\nLinks: unknown`;

async function busKoi(agent: Agent) {
  const listed = await agent.call("query", { type: "Project", where: { title: { eq: "BusKoi" } } });
  ok(listed.ok && listed.value && typeof listed.value === "object" && "rows" in listed.value);
  const rows = listed.value.rows;
  ok(Array.isArray(rows) && rows.length === 1);
  const row: unknown = rows[0];
  ok(row && typeof row === "object" && "id" in row && typeof row.id === "string");
  const got = await agent.call("get", { ids: [row.id] });
  ok(
    got.ok &&
      got.value &&
      typeof got.value === "object" &&
      "notes" in got.value &&
      Array.isArray(got.value.notes),
  );
  const note: unknown = got.value.notes[0];
  ok(note && typeof note === "object" && "rev" in note && typeof note.rev === "number");
  partialDeepStrictEqual(note, {
    id: row.id,
    fields: { summary },
    verified: ["summary"],
    bodyVerified: false,
  });
  ok("progress" in note && typeof note.progress === "string");
  ok(note.progress.includes(`${row.id}#summary@${note.rev} (checked)`));
  ok(note.progress.includes(`${row.id}#body@${note.rev} (unverified)`));
  ok("body" in note && typeof note.body === "string");
  return { id: row.id, rev: note.rev, body: note.body };
}

const save = (agent: Agent, { id, rev }: { id: string; rev: number }, next: string) =>
  agent.call("update", {
    id,
    rev,
    propose: true,
    section: [{ heading: "Progress", content: progress(next) }],
  });

// Even on a connection that can write immediately, a handoff waits for the person.
export const projectProposal = {
  empty: true,
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "she checks the GPS summary on BusKoi",
      run: async (page, { agent }) => {
        const made = await agent.call("create", {
          type: "Project",
          fields: { title: "BusKoi", summary, tags: ["android"] },
          body: original,
        });
        partialDeepStrictEqual(made, { ok: true, value: { status: "applied" } });
        await page.goto(new URL("/review", page.url()).href);
        await page.getByText(summary).waitFor();
        await page.getByRole("button", { name: /^Correct/ }).click();
        await page.getByText("All 1 reviewed.").waitFor();
        await page.goto(new URL("/proposals", page.url()).href);
      },
    },
    {
      name: "a retry waits once, and a fresh client reads only saved progress",
      run: async (page, { agent, freshAgent }) => {
        const before = await busKoi(agent);
        const first = await save(agent, before, "Test the fallback");
        ok(
          first.ok &&
            first.value &&
            typeof first.value === "object" &&
            "proposal" in first.value &&
            isWaiting(first.value),
          JSON.stringify(first),
        );
        partialDeepStrictEqual(await save(agent, before, "Test the fallback"), {
          ok: true,
          value: { already: true, proposal: first.value.proposal },
        });
        await page.getByText(/Next: Test the fallback/).waitFor();
        deepStrictEqual(await busKoi(freshAgent()), before);
        await page.getByRole("button", { name: "Accept" }).click();
        await page.getByText("Nothing waits for you.").waitFor();
        deepStrictEqual(await busKoi(freshAgent()), {
          id: before.id,
          rev: before.rev + 1,
          body: original + "\n## Progress\n\n" + progress("Test the fallback") + "\n",
        });
      },
    },
    {
      name: "rejection keeps the old step, then a correction replaces it",
      run: async (page, { agent, freshAgent }) => {
        const before = await busKoi(agent);
        await save(agent, before, "Launch nationwide");
        await page.getByRole("button", { name: "Reject" }).click();
        await page.getByText("Nothing waits for you.").waitFor();
        deepStrictEqual(await busKoi(freshAgent()), before);
        await save(agent, before, "Replay the tunnel trace");
        await page.getByRole("button", { name: "Accept" }).click();
        await page.getByText("Nothing waits for you.").waitFor();
        const after = await busKoi(freshAgent());
        equal(after.id, before.id);
        equal(after.rev, before.rev + 1);
        equal(after.body, before.body.replace("Test the fallback", "Replay the tunnel trace"));
        partialDeepStrictEqual(await save(agent, before, "Stale edit"), {
          ok: true,
          value: { status: "conflict" },
        });
      },
    },
  ],
} satisfies Scenario;

// A new account at the default grant, with no import or laptop. A fresh client shares only the connection.
export const firstProject = {
  empty: true,
  next: "/",
  steps: [
    {
      name: "describe connects and a proposed project can be rejected and corrected",
      run: async (page, { agent }) => {
        await page.getByText("Waiting for a successful read.").waitFor();
        const createProject = () =>
          agent.call("create", { type: "Project", fields: { title: "BusKoi", summary } });
        ok((await agent.call("describe", {})).ok);
        await page.getByRole("button", { name: "Check activity" }).click();
        await page.getByRole("button", { name: "Copy example" }).waitFor();
        await page.goto(new URL("/account#connection-permissions", page.url()).href);
        await page.getByRole("button", { name: "Choose notes" }).click();
        await page.getByLabel("Selected notes only").check();
        await page.getByText("Folders and note types", { exact: true }).click();
        await page.getByLabel("Project", { exact: true }).check();
        const saved = page.waitForEvent("load");
        await page.getByRole("button", { name: "Save access" }).click();
        await saved;
        await page.goto(new URL("/", page.url()).href);
        await page.getByRole("button", { name: "Copy example" }).waitFor();
        for (const decision of ["Reject", "Accept"]) {
          const result = await createProject();
          ok(result.ok && isWaiting(result.value), JSON.stringify(result));
          await page.getByText(/A project proposal is pending/).waitFor();
          await page.getByRole("link", { name: "Open Proposals" }).click();
          await page.getByRole("button", { name: decision, exact: true }).click();
          await page.getByText("Nothing waits for you.").waitFor();
          await page.goto(new URL("/", page.url()).href);
        }
        await page.getByRole("button", { name: "Save one project (done)" }).waitFor();
      },
    },
    {
      name: "a personal check and a fresh read still leave the answer for her to judge",
      run: async (page, { freshAgent }) => {
        await page.getByRole("link", { name: "Open Review", exact: true }).last().click();
        await page.getByText(summary).waitFor();
        await page.getByRole("button", { name: /^Correct/ }).click();
        await page.getByText("All 1 reviewed.").waitFor();
        await page.goto(new URL("/", page.url()).href);
        await page.getByRole("button", { name: "Copy question" }).waitFor();
        await page.getByText(/No matching second read/).waitFor();
        await busKoi(freshAgent());
        await page.getByRole("button", { name: "Check activity" }).click();
        await page.getByText(/The same client fetched/).waitFor();
        await page.getByRole("button", { name: "Ask in a fresh chat", exact: true }).waitFor();
        await page.getByRole("button", { name: "Answer and citation match" }).click();
        await page.getByRole("button", { name: "Dismiss", exact: true }).waitFor();
        await page.getByRole("button", { name: "Ask in a fresh chat (done)" }).click();
        await page.getByRole("button", { name: "Undo confirmation" }).click();
      },
    },
  ],
} satisfies Scenario;
