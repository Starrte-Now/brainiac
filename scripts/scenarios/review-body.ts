import type { Agent } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

const TITLE = "Grade 8 piano, distinction";
const BODY =
  "Passed the Grade 8 piano exam with distinction in June 2024, examined at the Northvale music centre.\n";

async function factOf(agent: Agent, id: string) {
  const got = await agent.call("get", { ids: [id] });
  const notes: unknown =
    got.ok && got.value && typeof got.value === "object" && "notes" in got.value
      ? got.value.notes
      : undefined;
  const note: unknown = Array.isArray(notes) ? notes[0] : undefined;
  if (!note || typeof note !== "object" || !("rev" in note) || typeof note.rev !== "number")
    throw new Error(`get answered ${JSON.stringify(got)}`);
  return { rev: note.rev, bodyVerified: "bodyVerified" in note && note.bodyVerified === true };
}

let factId = "";

export default {
  next: "/",
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "her agent files a fact that is all body",
      run: async (page, { agent }) => {
        const made = await agent.call("create", {
          type: "Fact",
          fields: { title: TITLE, tags: ["music"] },
          body: BODY,
        });
        const value = made.ok ? made.value : undefined;
        if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string")
          throw new Error(`create answered ${JSON.stringify(made)}`);
        factId = value.id;
        await page.goto(new URL("/#Fact", page.url()).href);
        await page.getByRole("link", { name: TITLE }).waitFor();
      },
    },
    {
      name: "its review card shows the body",
      run: async (page) => {
        await page.goto(new URL("/review", page.url()).toString());
        const heading = page.getByRole("heading", { level: 1 });
        for (let shown = await heading.textContent(), skipped = 0; shown !== TITLE; skipped++) {
          if (shown === null || skipped > 30) throw new Error("review never reached the fact");
          await page.getByRole("button", { name: /^Later/ }).click();
          await page
            .getByRole("heading", { level: 1, name: shown, exact: true })
            .waitFor({ state: "detached" });
          shown = await heading.textContent();
        }
        await page.getByRole("region", { name: "body" }).getByText(BODY.trim()).waitFor();
      },
    },
    {
      name: "saying it's right checks the body, and the overview marks it checked",
      run: async (page, { agent }) => {
        await page.getByRole("button", { name: /^It's right/ }).click();
        await page.getByText("Checked", { exact: true }).first().waitFor();
        if (!(await factOf(agent, factId)).bodyVerified)
          throw new Error("the record didn't keep the body check");
        await page.goto(new URL("/#Fact", page.url()).href);
        await page
          .getByRole("listitem")
          .filter({ has: page.getByRole("link", { name: TITLE }) })
          .getByRole("img", { name: "Checked", exact: true })
          .waitFor();
      },
    },
    {
      name: "her agent can't change the checked body without her passkey",
      run: async (_page, { agent }) => {
        const { rev } = await factOf(agent, factId);
        const answer = await agent.call("update", {
          id: factId,
          rev,
          section: [{ heading: "Notes", content: "Merit, not distinction.\n" }],
        });
        const status =
          answer.ok && answer.value && typeof answer.value === "object" && "status" in answer.value
            ? answer.value.status
            : undefined;
        if (status !== "needsApproval")
          throw new Error(`the body change wasn't held: ${JSON.stringify(answer)}`);
        if ((await factOf(agent, factId)).rev !== rev)
          throw new Error("the body changed before she approved");
      },
    },
  ],
} satisfies Scenario;
