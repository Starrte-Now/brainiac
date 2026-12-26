import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { FirstNeed } from "./NeedsYou.tsx";

vi.mock(import("../record.ts"), async (original) => ({ ...(await original()), useRecord: vi.fn() }));

const change = (id: string, by: string): ProposalItem => ({
  id,
  kind: "change",
  by,
  from: `connection:${by}`,
  autoApplyAt: null,
  items: [{ noteId: id, path: `facts/${id}.md`, baseRev: 0, class: "normal", patch: { fields: {} } }],
});

it("counts everything that waits as the bar does, whoever sent it", async () => {
  vi.mocked(useRecord).mockReturnValue({
    client: tab().client,
    status: "offline",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [change("a", "MacBook"), change("b", "MacBook"), change("c", "Claude")],
  });
  await using screen = await render(<FirstNeed />);
  await expect.element(screen.getByText("3 things wait for your answer")).toBeVisible();
  await expect.element(screen.getByText("3 suggestions")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Answer them" })).toHaveAttribute("href", "/today");
});

it("says a delete is one, and of what", async () => {
  const gone: ProposalItem = {
    ...change("a", "Claude"),
    items: [
      {
        noteId: "a",
        path: "facts/transcript.md",
        baseRev: 2,
        class: "normal",
        patch: { fields: {}, live: { before: true, after: false } },
      },
    ],
  };
  vi.mocked(useRecord).mockReturnValue({
    client: tab().client,
    status: "offline",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [gone],
  });
  await using screen = await render(<FirstNeed />);
  await expect.element(screen.getByText("Delete transcript.md")).toBeVisible();
});
