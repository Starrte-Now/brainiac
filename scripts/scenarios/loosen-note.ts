import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Page } from "playwright";

import type { Agent, ToolAnswer } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

// A Role given a pay `grade` turns sensitive, hiding it from a default connection (#242). On the site, the note's
// page says why it is sensitive and lets the person make it normal with their passkey, after which a default
// connection reads it again and later edits leave it normal unless a new grade field is added.

const ROLE_PATH = "facts/roles/acme-intern-2025.md";
const ROLE_RAW = readFileSync(join(import.meta.dirname, "../../fixtures/nadia", ROLE_PATH), "utf8");
const ROLE_ID = ROLE_RAW.match(/^id:\s*(\S+)/m)?.[1] ?? "";
if (!ROLE_ID) throw new Error(`missing id in ${ROLE_PATH}`);

/** Whether the default connection can read `id` via `get`. */
async function readNote(agent: Agent, id: string): Promise<Record<string, unknown> | "missing"> {
  const answer: ToolAnswer = await agent.call("get", { ids: [id] });
  if (!answer.ok || !answer.value || typeof answer.value !== "object")
    throw new Error(`get answered ${JSON.stringify(answer)}`);
  const { value } = answer;
  if ("missing" in value && Array.isArray(value.missing) && value.missing.includes(id)) return "missing";
  const notes = "notes" in value && Array.isArray(value.notes) ? value.notes : [];
  const note = notes[0];
  if (!note || typeof note !== "object") throw new Error(`unexpected get result: ${JSON.stringify(answer)}`);
  return note as Record<string, unknown>;
}

const privacyRail = (page: Page) => page.getByRole("region", { name: "Privacy" });

/** Saves raw text for the Role through the site's authenticated API (same origin as the page). */
async function saveRole(page: Page, raw: string, baseRev: number): Promise<number> {
  const url = new URL(`/api/notes/${ROLE_ID}`, page.url());
  const res = await page.request.post(url.toString(), {
    headers: { origin: url.origin, "content-type": "application/json" },
    data: { raw, baseRev },
  });
  const body = (await res.json()) as { rev?: number; error?: string };
  if (!res.ok() || typeof body.rev !== "number")
    throw new Error(`saving role answered ${res.status()}: ${JSON.stringify(body)}`);
  return body.rev;
}

const withGrade = ROLE_RAW.replace("\n---", "\ngrade: L5\n---");
let revAfterGrade = 0;

export default {
  next: `/n/${ROLE_ID}`,
  steps: [
    {
      name: "adding a pay grade makes the Role sensitive and hides it from a default connection",
      run: async (page, { agent }) => {
        await page.getByText(ROLE_PATH).waitFor();
        // Starts normal and readable by a default connection.
        if ((await readNote(agent, ROLE_ID)) === "missing")
          throw new Error("default connection could not read the normal Role");

        revAfterGrade = await saveRole(page, withGrade, 1);
        await page.locator(".badge.sensitive").waitFor();
        if ((await readNote(agent, ROLE_ID)) !== "missing")
          throw new Error("default connection still read the Role after it gained a grade field");
      },
    },
    {
      name: "the note's page says why it is sensitive, and her passkey makes it normal so the agent reads it",
      run: async (page, { agent }) => {
        const rail = privacyRail(page);
        await rail.getByText("Holds grade field").waitFor();
        await rail.getByText("grade", { exact: true }).waitFor();

        await rail.getByRole("button", { name: "Make normal" }).click();
        await rail.getByRole("button", { name: "Approve with your passkey" }).waitFor();
        await rail.getByRole("button", { name: "Approve with your passkey" }).click();

        await page.locator(".badge.sensitive").waitFor({ state: "detached" });
        const seen = await readNote(agent, ROLE_ID);
        if (seen === "missing")
          throw new Error("default connection could not read the Role after she made it normal");
      },
    },
    {
      name: "an edit afterwards leaves it normal, while adding a new grade field turns it sensitive again",
      run: async (page, { agent }) => {
        const edited = withGrade.replace(
          "title: Software Engineering Intern, Acme Robotics",
          "title: Senior Intern, Acme Robotics",
        );
        const revAfterEdit = await saveRole(page, edited, revAfterGrade + 1);
        await page.getByRole("heading", { name: "Senior Intern, Acme Robotics" }).waitFor();
        if (await page.locator(".badge.sensitive").isVisible())
          throw new Error("editing the loosened Role turned it sensitive again");
        const seen = await readNote(agent, ROLE_ID);
        if (seen === "missing" || !JSON.stringify(seen).includes("Senior Intern, Acme Robotics"))
          throw new Error(`default connection did not see the edited Role: ${JSON.stringify(seen)}`);

        // Adding a new grade field re-tightens it.
        const withGpa = edited.replace("\n---", "\ngpa: 3.91\n---");
        await saveRole(page, withGpa, revAfterEdit);
        await page.locator(".badge.sensitive").waitFor();
        await privacyRail(page).getByText("gpa", { exact: true }).waitFor();
        if ((await readNote(agent, ROLE_ID)) !== "missing")
          throw new Error("default connection still read the Role after a new gpa field was added");
      },
    },
  ],
} satisfies Scenario;
