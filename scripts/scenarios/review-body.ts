import type { Agent } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

// A note with no value fields (a Fact that is all prose) can be checked from review (#221). Her agent files one;
// the review card shows its body as written, Correct checks that body with her passkey (the dev session's stand-in,
// apps/worker/src/dev.ts), and the overview marks it checked. From then on her agent can't change the body
// without her passkey.
const TITLE = "Grade 8 piano, distinction";
const BODY =
  "Passed the Grade 8 piano exam with distinction in June 2024, examined at the Northvale music centre.\n";

/** The Fact her agent filed, as the agent reads it now. */
async function factOf(agent: Agent, id: string) {
  const got = await agent.call("get", { ids: [id] });
  const notes: unknown =
    got.ok && got.value && typeof got.value === "object" && "notes" in got.value
      ? got.value.notes
      : undefined;
  const [note]: Array<unknown> = Array.isArray(notes) ? notes : [];
  if (!note || typeof note !== "object" || !("rev" in note) || typeof note.rev !== "number")
    throw new Error(`get answered ${JSON.stringify(got)}`);
  return { rev: note.rev, bodyVerified: "bodyVerified" in note && note.bodyVerified === true };
}

// What one step leaves for the next. One run of the scenario per process, so module scope is this run's.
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
        await page.getByRole("link", { name: TITLE }).waitFor();
      },
    },
    {
      name: "its review card shows the body",
      run: async (page) => {
        await page.goto(new URL("/review", page.url()).toString());
        const heading = page.getByRole("heading", { level: 1 });
        // Review walks worst first, so step past the fixture's other items to the Fact. A skipped card leaves
        // before the next one is the only heading.
        for (let shown = await heading.textContent(), skipped = 0; shown !== TITLE; skipped++) {
          if (shown === null || skipped > 30) throw new Error("review never reached the fact");
          await page.getByRole("button", { name: /^Skip/ }).click();
          await page
            .getByRole("heading", { level: 1, name: shown, exact: true })
            .waitFor({ state: "detached" });
          shown = await heading.textContent();
        }
        await page.getByRole("region", { name: "body" }).getByText(BODY.trim()).waitFor();
      },
    },
    {
      name: "Correct checks the body, and the overview marks it checked",
      run: async (page, { agent }) => {
        await page.getByRole("button", { name: /^Correct/ }).click();
        await page.getByText("Marked correct").first().waitFor();
        if (!(await factOf(agent, factId)).bodyVerified)
          throw new Error("the record didn't keep the body check");
        await page.goto(new URL("/", page.url()).toString());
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
