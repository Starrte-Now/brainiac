import type { Scenario } from "./scenario.ts";

// Stored Question notes stay hidden from the record browser (desktop tree, phone drawer, and ⌘K palette)
// before and after answering, even when moved out of questions/, while non-Question notes in questions/ stay
// visible, pending questions remain answerable on /questions, and MCP still retrieves the saved history.
const ORDINARY_PATH = "facts/roles/acme-intern-2025.md";
const ORDINARY_TITLE = "Robotics Intern at Acme Robotics";
const IN_QUESTIONS_PATH = "questions/interview-prep.md";
const IN_QUESTIONS_TITLE = "Interview preparation notes";
const OPEN_QUESTION = "Which intake semester are you targeting?";
const MOVED_QUESTION = "Did you attend the Berlin workshop?";
const MOVED_PATH = "facts/roles/moved-question.md";
const ANSWER_TEXT = "Winter 2027";
/** Generated Question ids per run tag, so parallel runs don't share state. */
const runs = new Map<string, { readonly openId: string; readonly movedId: string }>();

export default {
  empty: true,
  next: "/",
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "her agent files ordinary notes and queues two questions, moving one out of questions/",
      run: async (page, { agent, tag }) => {
        const ordinary = await agent.call("create", {
          type: "Fact",
          path: ORDINARY_PATH,
          fields: { title: ORDINARY_TITLE },
          body: "Summer robotics internship in Munich.\n",
        });
        if (!ordinary.ok) throw new Error(`create ordinary note answered ${JSON.stringify(ordinary)}`);

        const sibling = await agent.call("create", {
          type: "Fact",
          path: IN_QUESTIONS_PATH,
          fields: { title: IN_QUESTIONS_TITLE },
          body: "Common technical interview topics.\n",
        });
        if (!sibling.ok) throw new Error(`create sibling note answered ${JSON.stringify(sibling)}`);

        const open = await agent.call("request_info", {
          question: OPEN_QUESTION,
          why: "Needed to confirm application deadlines.",
        });
        const openId = questionIdOf(open);

        const moved = await agent.call("request_info", {
          question: MOVED_QUESTION,
          why: "Clarifies an optional profile line.",
        });
        const movedId = questionIdOf(moved);

        const movedRev = revOf(await agent.call("get", { ids: [movedId] }), movedId);
        const relocated = await agent.call("update", { id: movedId, rev: movedRev, move: MOVED_PATH });
        if (!relocated.ok) throw new Error(`move question answered ${JSON.stringify(relocated)}`);

        // Wait until the synced record has both ordinary notes and the two waiting questions.
        await page.getByRole("treeitem", { name: "acme-intern-2025.md" }).waitFor();
        await page.getByRole("treeitem", { name: "interview-prep.md" }).waitFor();
        await page.locator("p.waiting").getByRole("link", { name: "2 questions", exact: true }).waitFor();

        runs.set(tag, { openId, movedId });
      },
    },
    {
      name: "stored Question notes stay out of the record tree and command palette before answering",
      run: async (page, { tag }) => {
        const { openId } = idsOf(tag);
        const openFile = `${openId.toLowerCase()}.md`;

        if ((await page.getByRole("treeitem", { name: openFile }).count()) !== 0)
          throw new Error(`open Question note ${openFile} appeared in the record tree`);
        if ((await page.getByRole("treeitem", { name: "moved-question.md" }).count()) !== 0)
          throw new Error("moved Question note appeared in the record tree");

        await page.getByRole("button", { name: "Go to a note" }).click();
        await page.getByRole("option", { name: "Questions", exact: true }).waitFor();
        await page.getByRole("option", { name: new RegExp(IN_QUESTIONS_TITLE) }).waitFor();
        if ((await page.getByRole("option", { name: new RegExp(OPEN_QUESTION) }).count()) !== 0)
          throw new Error("open Question note appeared in the command palette");
        if ((await page.getByRole("option", { name: new RegExp(MOVED_QUESTION) }).count()) !== 0)
          throw new Error("moved Question note appeared in the command palette");
        await page.keyboard.press("Escape");
      },
    },
    {
      name: "she answers and marks them on Questions and they leave the pending list",
      run: async (page, { tag }) => {
        const { openId, movedId } = idsOf(tag);
        await page.getByRole("link", { name: "Questions", exact: true }).click();
        const openInput = page.getByLabel(OPEN_QUESTION);
        await openInput.waitFor();
        await openInput.fill(ANSWER_TEXT);
        await page
          .getByRole("listitem")
          .filter({ has: page.getByText(OPEN_QUESTION) })
          .getByRole("button", { name: "Save" })
          .click();
        await openInput.waitFor({ state: "detached" });

        const movedCard = page.getByRole("listitem").filter({ has: page.getByText(MOVED_QUESTION) });
        await movedCard.waitFor();
        await movedCard.getByRole("button", { name: "Not applicable" }).click();
        await movedCard.waitFor({ state: "detached" });
        await page.getByText("Nothing missing that Brainiac can find.").waitFor();

        // Wait until the sync client confirms both optimistic answers landed in the record before querying MCP.
        for (const id of [openId, movedId]) {
          await page.goto(new URL(`/n/${id}`, page.url()).toString());
          await page.getByRole("status").filter({ hasText: "Saved" }).waitFor();
        }
        await page.goto(new URL("/questions", page.url()).toString());
        await page.getByText("Nothing missing that Brainiac can find.").waitFor();
      },
    },
    {
      name: "after answering, Question notes stay hidden on desktop and phone while MCP still retrieves them",
      run: async (page, { agent, tag }) => {
        const { openId, movedId } = idsOf(tag);
        runs.delete(tag);
        const openFile = `${openId.toLowerCase()}.md`;

        // Desktop tree and command palette remain clean after answering.
        await page.getByRole("treeitem", { name: "acme-intern-2025.md" }).waitFor();
        await page.getByRole("treeitem", { name: "interview-prep.md" }).waitFor();
        if ((await page.getByRole("treeitem", { name: openFile }).count()) !== 0)
          throw new Error(`answered Question note ${openFile} appeared in the desktop tree`);
        if ((await page.getByRole("treeitem", { name: "moved-question.md" }).count()) !== 0)
          throw new Error("not-applicable moved Question note appeared in the desktop tree");

        await page.getByRole("button", { name: "Go to a note" }).click();
        await page.getByRole("option", { name: new RegExp(ORDINARY_TITLE) }).waitFor();
        if ((await page.getByRole("option", { name: new RegExp(OPEN_QUESTION) }).count()) !== 0)
          throw new Error("answered Question note appeared in the command palette");
        if ((await page.getByRole("option", { name: new RegExp(MOVED_QUESTION) }).count()) !== 0)
          throw new Error("moved Question note appeared in the command palette");
        await page.keyboard.press("Escape");

        // Phone drawer shows ordinary notes and hides both Question notes.
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Your notes" }).click();
        await page.getByRole("treeitem", { name: "acme-intern-2025.md" }).waitFor();
        await page.getByRole("treeitem", { name: "interview-prep.md" }).waitFor();
        if ((await page.getByRole("treeitem", { name: openFile }).count()) !== 0)
          throw new Error(`answered Question note ${openFile} appeared in the phone drawer`);
        if ((await page.getByRole("treeitem", { name: "moved-question.md" }).count()) !== 0)
          throw new Error("moved Question note appeared in the phone drawer");

        // Authorized MCP query, get, and search still retrieve the stored Question history and answer.
        const queried = await agent.call("query", { type: "Question" });
        const rows = fieldArray(queried, "rows");
        const answeredRow = rows.find((row) => fieldOf(row, "id") === openId);
        const naRow = rows.find((row) => fieldOf(row, "id") === movedId);
        if (fieldOf(fieldOf(answeredRow, "fields"), "status") !== "answered")
          throw new Error(`query did not retain answered question: ${JSON.stringify(queried)}`);
        if (fieldOf(fieldOf(naRow, "fields"), "status") !== "not-applicable")
          throw new Error(`query did not retain not-applicable question: ${JSON.stringify(queried)}`);

        const got = await agent.call("get", { ids: [openId, movedId] });
        const notes = fieldArray(got, "notes");
        const savedOpen = notes.find((note) => fieldOf(note, "id") === openId);
        if (fieldOf(fieldOf(savedOpen, "fields"), "answer") !== ANSWER_TEXT)
          throw new Error(`get did not return saved answer: ${JSON.stringify(got)}`);

        await agent.waitForIndex(openId, revOf(got, openId));
        const searched = await agent.call("search", { text: ANSWER_TEXT });
        const hits = fieldArray(searched, "hits");
        if (!hits.some((hit) => fieldOf(hit, "id") === openId))
          throw new Error(`search did not find answered question: ${JSON.stringify(searched)}`);
      },
    },
  ],
} satisfies Scenario;

function idsOf(tag: string) {
  const ids = runs.get(tag);
  if (!ids) throw new Error(`missing generated question ids for ${tag}`);
  return ids;
}

function questionIdOf(answer: { readonly ok: boolean; readonly value?: unknown }): string {
  const id = answer.ok ? fieldOf(answer.value, "question") : undefined;
  if (typeof id !== "string") throw new Error(`request_info answered ${JSON.stringify(answer)}`);
  return id;
}

function revOf(answer: { readonly ok: boolean; readonly value?: unknown }, id: string): number {
  const note = fieldArray(answer, "notes").find((item) => fieldOf(item, "id") === id);
  const rev = fieldOf(note, "rev");
  if (typeof rev !== "number") throw new Error(`get answered ${JSON.stringify(answer)}`);
  return rev;
}

function fieldOf(value: unknown, key: string): unknown {
  return value && typeof value === "object" && key in value
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;
}

function fieldArray(
  answer: { readonly ok: boolean; readonly value?: unknown },
  key: string,
): ReadonlyArray<unknown> {
  const list = answer.ok ? fieldOf(answer.value, key) : undefined;
  if (!Array.isArray(list)) throw new Error(`tool answered without ${key}: ${JSON.stringify(answer)}`);
  return list;
}
