import { ok, partialDeepStrictEqual } from "node:assert/strict";
import type { Scenario } from "./scenario.ts";

export default {
  empty: true,
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "Two clients see competing BusKoi decisions, a resolution and its undo",
      run: async (page, { agent, freshAgent }) => {
        const ids: Array<string> = [];
        for (const [path, summary] of [
          ["bus", "Decision: Use operator GPS."],
          ["riders", "Decision: Use rider reports."],
        ] as const) {
          const result = await agent.call("create", {
            type: "Project",
            duplicate_ok: true,
            path: `facts/projects/${path}.md`,
            fields: { title: "BusKoi", summary },
          });
          ok(
            result.ok &&
              result.value &&
              typeof result.value === "object" &&
              "id" in result.value &&
              typeof result.value.id === "string",
            JSON.stringify(result),
          );
          ids.push(result.value.id);
        }
        await page.goto(new URL("/review", page.url()).href);
        await page.getByRole("heading", { name: "BusKoi" }).waitFor();
        const phone = await page.context().newPage();
        await phone.setViewportSize({ width: 390, height: 844 });
        await phone.goto(page.url());
        await phone.getByRole("heading", { name: "BusKoi" }).waitFor();
        const action = { name: "Keep this one and mark the other superseded" };
        await phone.getByRole("button", action).waitFor();
        const read = () => freshAgent().call("get", { ids });
        const conflict = (rev: number) => ({
          id: ids[0],
          rev,
          review: [{ detector: "conflict", citations: [`${ids[0]}#summary@${rev}`, `${ids[1]}#summary@1`] }],
        });
        partialDeepStrictEqual(await read(), { ok: true, value: { notes: [conflict(1)] } });
        await page.getByRole("button", action).click();
        await phone.getByRole("button", action).waitFor({ state: "detached" });
        partialDeepStrictEqual(await read(), {
          ok: true,
          value: {
            notes: [
              { id: ids[0], rev: 2, fields: { supersedes: ids[1] } },
              { id: ids[1], supersededBy: ids[0] },
            ],
          },
        });
        await page.getByRole("button", { name: /^Undo/ }).click();
        await phone.getByRole("button", action).waitFor();
        partialDeepStrictEqual(await read(), { ok: true, value: { notes: [conflict(3)] } });
        await page.getByRole("button", action).click();
        await phone.getByRole("button", action).waitFor({ state: "detached" });
        const changed = await agent.call("update", {
          id: ids[1],
          rev: 1,
          set: { summary: "Decision: Use bus sensors." },
        });
        partialDeepStrictEqual(changed, { ok: true, value: { status: "applied" } });
        const confirm = { name: "Confirm superseded revision" };
        await phone.getByRole("button", confirm).waitFor();
        await page.getByRole("button", confirm).click();
        await phone.getByRole("button", confirm).waitFor({ state: "detached" });
        await page.getByRole("button", { name: /^Undo/ }).click();
        await phone.getByRole("button", confirm).waitFor();
        partialDeepStrictEqual(await read(), {
          ok: true,
          value: { notes: [{ rev: 6, review: [{ field: "supersedes" }] }] },
        });
        // A newer decision replaces the project while the original edge still needs review.
        const latest = await agent.call("create", {
          type: "Project",
          duplicate_ok: true,
          path: "facts/projects/arrival.md",
          fields: { title: "BusKoi", summary: "Decision: Use timetables." },
        });
        partialDeepStrictEqual(latest, { ok: true, value: { status: "applied" } });
        await page.reload();
        await page.getByText("Decision: Use timetables.", { exact: true }).waitFor();
        await page.getByRole("button", action).click();
        await page.getByRole("button", confirm).click();
        await page
          .getByRole("link", { name: "Open facts/projects/riders.md" })
          .waitFor({ state: "detached" });
        partialDeepStrictEqual(await read(), {
          ok: true,
          value: { notes: [{ id: ids[0], rev: 7, fields: { supersedes_rev: 2 } }] },
        });
        await page.getByRole("button", confirm).click();
        await page.getByRole("button", confirm).waitFor({ state: "detached" });
        await phone.close();
      },
    },
  ],
} satisfies Scenario;
