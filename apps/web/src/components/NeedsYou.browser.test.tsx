import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { useRecord } from "../record.ts";
import type { ProposalItem } from "../record.ts";
import { NeedsYou, useNeed } from "./NeedsYou.tsx";

vi.mock(import("../record.ts"), async (original) => ({ ...(await original()), useRecord: vi.fn() }));

const change = (id: string, by: string): ProposalItem => ({
  id,
  kind: "change",
  by,
  from: `connection:${by}`,
  autoApplyAt: null,
  items: [{ noteId: id, path: `facts/${id}.md`, baseRev: 0, class: "normal", patch: { fields: {} } }],
});

function Shown() {
  const need = useNeed(false);
  return need && <NeedsYou need={need} here="files" />;
}

it.each([
  [
    [change("a", "MacBook"), change("b", "MacBook"), change("c", "Claude")],
    "2 changes to your record",
    "/proposals",
  ],
  [[change("a", "MacBook"), change("c", "Claude")], "A change to your record", "/today"],
])("counts what one sender suggests, and leads several to the list", async (proposals, said, to) => {
  vi.mocked(useRecord).mockReturnValue({
    client: tab().client,
    status: "offline",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals,
  });
  await using screen = await render(<Shown />);
  await expect.element(screen.getByText(said)).toBeVisible();
  await expect.element(screen.getByRole("link", { name: /^See/ })).toHaveAttribute("href", to);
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
  await using screen = await render(<Shown />);
  await expect.element(screen.getByText("Delete transcript.md")).toBeVisible();
});
