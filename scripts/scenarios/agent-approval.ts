import type { Again, Agent, ToolAnswer } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

interface Held {
  readonly id: string;
  readonly rev: number;
  readonly approvalId: string;
  readonly link: string;
}

async function notes(agent: Agent): Promise<Array<{ id: string; rev: number }>> {
  const listed = await agent.call("query", {});
  const rows: unknown =
    listed.ok && listed.value && typeof listed.value === "object" && "rows" in listed.value
      ? listed.value.rows
      : undefined;
  if (!Array.isArray(rows)) throw new Error(`query answered ${JSON.stringify(listed)}`);
  return rows.flatMap((row: unknown) =>
    row &&
    typeof row === "object" &&
    "id" in row &&
    "rev" in row &&
    typeof row.id === "string" &&
    typeof row.rev === "number"
      ? [{ id: row.id, rev: row.rev }]
      : [],
  );
}

const statusOf = (answer: ToolAnswer) =>
  answer.ok && answer.value && typeof answer.value === "object" && "status" in answer.value
    ? answer.value.status
    : undefined;

const remove = (agent: Agent, { id, rev }: { id: string; rev: number }, approvalId?: string) =>
  agent.call("update", { id, rev, delete: true, ...(approvalId && { approval_id: approvalId }) });

function stillHeld(answer: ToolAnswer, why: string) {
  if (statusOf(answer) !== "needsApproval") throw new Error(`${why}: ${JSON.stringify(answer)}`);
}

async function held(agent: Agent, note: { id: string; rev: number }): Promise<Held> {
  const answer = await remove(agent, note);
  const value: unknown = answer.ok ? answer.value : undefined;
  if (
    statusOf(answer) !== "needsApproval" ||
    !value ||
    typeof value !== "object" ||
    !("approval_id" in value && "link" in value) ||
    typeof value.approval_id !== "string" ||
    typeof value.link !== "string"
  )
    throw new Error(`the delete wasn't held for her: ${JSON.stringify(answer)}`);
  return { ...note, approvalId: value.approval_id, link: value.link };
}

const isLive = async (agent: Agent, id: string) => (await notes(agent)).some((note) => note.id === id);

let sixth: Held | undefined;
let seventh: Held | undefined;

export default {
  empty: true,
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "her agent deletes five notes, and the sixth waits for her passkey",
      run: async (_page, { agent }) => {
        for (let i = 1; i <= 7; i++) {
          const made = await agent.call("create", { type: "Fact", fields: { title: `Fixture note ${i}` } });
          if (statusOf(made) !== "applied") throw new Error(`create didn't land: ${JSON.stringify(made)}`);
        }
        const all = await notes(agent);
        if (all.length < 7) throw new Error(`the agent sees ${all.length} notes; the scenario needs seven`);
        for (const note of all.slice(0, 5)) {
          const answer = await remove(agent, note);
          if (statusOf(answer) !== "applied")
            throw new Error(`a delete didn't land: ${JSON.stringify(answer)}`);
        }
        const [, , , , , six] = all;
        if (!six) throw new Error("no sixth note");
        sixth = await held(agent, six);
        if (!(await isLive(agent, six.id))) throw new Error("the sixth note went before she approved");
      },
    },
    {
      name: "she approves it on its page, and the agent's same call lands once",
      run: async (page, { agent }) => {
        if (!sixth) throw new Error("the step before left no held delete");
        stillHeld(
          await remove(agent, sixth, sixth.approvalId),
          "the delete got past an approval she hadn't given",
        );
        await page.goto(sixth.link);
        await page.getByRole("button", { name: "Approve with your passkey" }).click();
        await page.getByText(/^Approved\. Go back to /).waitFor();
        const landed = await remove(agent, sixth, sixth.approvalId);
        if (statusOf(landed) !== "applied")
          throw new Error(`the approved delete didn't land: ${JSON.stringify(landed)}`);
        if (await isLive(agent, sixth.id)) throw new Error("the approved note is still there");
        const [next] = await notes(agent);
        if (!next) throw new Error("no note left to delete");
        stillHeld(await remove(agent, next, sixth.approvalId), "a used approval let another delete through");
        seventh = await held(agent, next);
      },
    },
    {
      name: "she turns the next one down, and it never lands",
      run: async (page, { agent }) => {
        if (!seventh) throw new Error("the step before left no held delete");
        await page.goto(seventh.link);
        await page.getByRole("button", { name: "Reject" }).click();
        await page.getByText("Rejected. Nothing changed.").waitFor();
        const again = await remove(agent, seventh, seventh.approvalId);
        if (statusOf(again) !== "forbidden")
          throw new Error(
            `a delete she turned down got through, or asked her again: ${JSON.stringify(again)}`,
          );
        if (!(await isLive(agent, seventh.id))) throw new Error("the note she kept is gone");
      },
    },
    {
      name: "in a chat that opens links, she approves one inside the call that asked, and it lands",
      run: async (page, { agent }) => {
        const [note] = await notes(agent);
        if (!note) throw new Error("no note left to delete");
        const change = { id: note.id, rev: note.rev, delete: true };
        const first = await agent.callInChat("update", change);
        if (first.asks === undefined) throw new Error(`the chat wasn't asked: ${JSON.stringify(first)}`);
        const again: Again = {
          requestState: first.state,
          inputResponses: { approve: { action: "accept" } },
        };
        const early = await agent.callInChat("update", change, again);
        if (early.asks !== undefined || early.answer.ok)
          throw new Error(`Continue alone got it through, or asked twice: ${JSON.stringify(early)}`);
        await page.goto(first.asks);
        await page.getByRole("button", { name: "Approve with your passkey" }).click();
        await page.getByText(/^Approved\. Go back to /).waitFor();
        const landed = await agent.callInChat("update", change, again);
        if (landed.asks !== undefined || statusOf(landed.answer) !== "applied")
          throw new Error(`the approved delete didn't land: ${JSON.stringify(landed)}`);
        if (await isLive(agent, note.id)) throw new Error("the approved note is still there");
      },
    },
  ],
} satisfies Scenario;
