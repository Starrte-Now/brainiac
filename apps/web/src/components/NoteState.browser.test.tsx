import { parseNote } from "@kipi/core";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { reviewBase, saveReviewed, useRecord } from "../record.ts";
import { openSession } from "../review.ts";
import { Toasts } from "../toast.tsx";
import { NotePane } from "./NotePane.tsx";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  api: async () => Response.json({ connected: false, allowed: false }),
  reviewBase: vi.fn(),
  saveReviewed: vi.fn(),
  useRecord: vi.fn(),
}));
vi.mock(import("../review.ts"), async (original) => ({ ...(await original()), openSession: vi.fn() }));

const FLUTE = {
  id: "01M6AFACT0P1AN0GRADE8NNNN2",
  path: "facts/flute.md",
  raw: "---\nid: 01M6AFACT0P1AN0GRADE8NNNN2\ntype: Fact\ntitle: Flute\n---\nPassed.\n",
};

it("says a note isn't checked where it stands, and one press says it's right and can be taken back", async () => {
  const { client } = tab(FLUTE);
  vi.mocked(useRecord).mockReturnValue({
    client,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  vi.mocked(reviewBase).mockImplementation((id) => client.state.remote.get(id));
  vi.mocked(openSession).mockResolvedValue("nonce");
  vi.mocked(saveReviewed).mockImplementation(async (_id, edit, _review, from) => ({
    rev: from.rev + 1,
    raw: edit(from.raw),
  }));
  await using screen = await render(
    <>
      <NotePane noteId={FLUTE.id} />
      <Toasts />
    </>,
  );
  await expect.element(screen.getByText("Not checked")).toBeVisible();
  await screen.getByRole("button", { name: "It's right" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await vi.waitFor(() => expect(saveReviewed).toHaveBeenCalledTimes(2));
  const [right, back] = vi.mocked(saveReviewed).mock.calls;
  if (!right || !back) throw new Error("nothing was saved");
  const [, edit, , from] = right;
  const [, undo, , after] = back;
  expect(parseNote(edit(from.raw)).data["verified"]).toMatchObject({ by: "human", body: true });
  expect(undo(after.raw)).toBe(from.raw);
});
