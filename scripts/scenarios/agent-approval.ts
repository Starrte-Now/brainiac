import type { Agent, ToolAnswer } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

// An agent she let write deletes her notes one at a time. Five go through; the sixth in a day is a bulk delete,
// which always takes her passkey (contract §4), so the record holds it and gives the agent a link for her. She
// approves it there, and the agent's same call then lands, once. The next one she turns down, and it never lands.
// The agent's side is scripted (agent.ts); her passkey check is the dev session's stand-in (apps/worker/src/dev.ts).

/** A delete the record held: what the agent got back to hand her, and the call to send again. */
interface Held {
  readonly id: string;
  readonly rev: number;
  readonly approvalId: string;
  readonly link: string;
}

/** The notes the agent can see, as `query` lists them. */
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

const statusOf = (answer: ToolAnswer): unknown =>
  answer.ok && answer.value && typeof answer.value === "object" && "status" in answer.value
    ? answer.value.status
    : undefined;

const remove = (agent: Agent, { id, rev }: { id: string; rev: number }, approvalId?: string) =>
  agent.call("update", { id, rev, delete: true, ...(approvalId && { approval_id: approvalId }) });

/** Throws unless `answer` says the delete is still held for her: `why` is what it would mean if it weren't. */
function stillHeld(answer: ToolAnswer, why: string) {
  if (statusOf(answer) !== "needsApproval") throw new Error(`${why}: ${JSON.stringify(answer)}`);
}

/** Deletes `note`, which must come back held for her passkey. */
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

// What one step leaves for the next. One run of the scenario per process, so module scope is this run's.
let sixth: Held | undefined;
let seventh: Held | undefined;

export default {
  empty: true,
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "her agent deletes five notes, and the sixth waits for her passkey",
      run: async (_page, { agent }) => {
        // Seeded Papers and Profiles get connector updates in the background, which can invalidate a delete's
        // revision. These plain notes keep the scenario about bulk-delete approval, with no outside writers.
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
        // Sending it again with the approval's id does nothing while she hasn't approved.
        stillHeld(
          await remove(agent, sixth, sixth.approvalId),
          "the delete got past an approval she hadn't given",
        );
        await page.goto(sixth.link);
        await page.getByRole("button", { name: "Approve with your passkey" }).click();
        await page.getByText(/^Approved\. Tell your agent/).waitFor();
        const landed = await remove(agent, sixth, sixth.approvalId);
        if (statusOf(landed) !== "applied")
          throw new Error(`the approved delete didn't land: ${JSON.stringify(landed)}`);
        if (await isLive(agent, sixth.id)) throw new Error("the approved note is still there");
        // Spent: her approval was for that note, and the next delete is held like the last.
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
        await page.getByRole("button", { name: "Turn down" }).click();
        await page.getByText("Turned down. Nothing changed.").waitFor();
        stillHeld(await remove(agent, seventh, seventh.approvalId), "a delete she turned down got through");
        if (!(await isLive(agent, seventh.id))) throw new Error("the note she kept is gone");
      },
    },
  ],
} satisfies Scenario;
