import * as S from "effect/Schema";

import type { Agent } from "./agent.ts";
import type { Scenario } from "./scenario.ts";

const GRE = "GRE for 16 January, 9:00";
const Rows = S.Struct({ rows: S.Array(S.Struct({ id: S.String, rev: S.Number })) });
const Made = S.Struct({ id: S.String });

async function did(agent: Agent, tool: string, args: S.JsonObject) {
  const answer = await agent.call(tool, args);
  if (!answer.ok) throw new Error(`${tool} answered ${answer.error}`);
  return answer.value;
}

export default {
  next: "/diary",
  agent: { level: "write", sensitive: true, hold: "0" },
  steps: [
    {
      name: "she writes what happened, and it stays as she typed it",
      run: async (page) => {
        const line = page.getByRole("textbox", { name: "What happened today?" });
        await line.fill(`Booked the ${GRE}. Need the passport.`);
        await line.press("Enter");
        await page.getByText("Need the passport.").first().waitFor();
        await page.waitForFunction("document.querySelector('.diary-write textarea').value === ''");
        await line.fill("Dr Okafor said yes.");
        await line.press("Enter");
        await page.getByText("Dr Okafor said yes.").waitFor();
        await page.waitForFunction("document.querySelector('.diary-write textarea').value === ''");
        await page.getByRole("heading", { name: "Today" }).waitFor();
      },
    },
    {
      name: "her agent takes what matters, and her words show where it went",
      run: async (page, { agent }) => {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.getByRole("button", { name: "Give it to Claude" }).click();
        await page.getByRole("button", { name: "Just copy" }).click();
        await page.getByText("Copied. Paste it to your agent.").first().waitFor();
        await did(agent, "describe", {});
        const { rows } = S.decodeUnknownSync(Rows)(await did(agent, "query", { type: "Diary" }));
        const [day, ...others] = rows;
        if (!day || others.length > 0) throw new Error(`one day became ${rows.length} notes`);
        const { id } = S.decodeUnknownSync(Made)(
          await did(agent, "create", { type: "Fact", fields: { title: "GRE General, booked" }, body: GRE }),
        );
        await did(agent, "update", {
          id: day.id,
          rev: day.rev,
          set: { took: [{ line: GRE, note: id, said: "test on 16 January" }] },
        });
        await page.locator("mark").getByText(GRE, { exact: true }).waitFor();
        await page.getByRole("link", { name: "GRE General, booked" }).waitFor();
        await page.getByRole("button", { name: "Give it to Claude" }).waitFor({ state: "detached" });
      },
    },
    {
      name: "what she writes after that waits for the next time",
      run: async (page) => {
        const line = page.getByRole("textbox", { name: "What happened today?" });
        await line.fill("Paid the fee.");
        await line.press("Enter");
        await page.getByText("Paid the fee.").waitFor();
        await page.getByText("One day hasn't been gone through yet.").waitFor();
        await page.getByRole("link", { name: "GRE General, booked" }).click();
        await page.waitForURL(/\/n\//);
      },
    },
  ],
} satisfies Scenario;
