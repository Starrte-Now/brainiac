import { parseNote } from "@kipi/core";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { reviewBase, saveReviewed, useRecord } from "../record.ts";
import { openSession } from "../review.ts";
import { Review } from "./Review.tsx";
import { Values } from "./Values.tsx";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  reviewBase: vi.fn(),
  saveReviewed: vi.fn(),
  useRecord: vi.fn(),
}));
vi.mock(import("../review.ts"), async (original) => ({ ...(await original()), openSession: vi.fn() }));

const fact = (id: string, title: string) => ({
  id,
  path: `facts/${title.toLowerCase()}.md`,
  raw: `---\nid: ${id}\ntype: Fact\ntitle: ${title}\n---\nPassed.\n`,
});
const NOTES = [
  fact("01M6AFACT0P1AN0GRADE8NNNN1", "Cello"),
  fact("01M6AFACT0P1AN0GRADE8NNNN2", "Flute"),
  fact("01M6AFACT0P1AN0GRADE8NNNN3", "Piano"),
];

function withRecord() {
  const { client } = tab(...NOTES);
  vi.mocked(reviewBase).mockImplementation((id) => client.state.remote.get(id));
  vi.mocked(openSession).mockReset().mockResolvedValue("nonce");
  vi.mocked(saveReviewed)
    .mockReset()
    .mockImplementation(async (_id, edit, _review, from) => ({ rev: from.rev + 1, raw: edit(from.raw) }));
  vi.mocked(useRecord).mockReturnValue({
    client,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
}

it("lists every value to check, each leading to its own card", async () => {
  withRecord();
  await using screen = await render(<Values />);
  for (const { id, raw } of NOTES)
    await expect
      .element(screen.getByRole("link", { name: /title: (.*)/.exec(raw)?.[1] ?? "" }))
      .toHaveAttribute("href", `/review?from=${id}`);
});

it("starts review at the one picked, with the others still to come", async () => {
  withRecord();
  await using screen = await render(<Review from={NOTES[1]?.id} />);
  await expect.element(screen.getByRole("heading", { level: 1, name: "Flute" })).toBeVisible();
  await expect.element(screen.getByText("2 more after this")).toBeVisible();
});

it("checks a line where it stands, and takes it back", async () => {
  withRecord();
  await using screen = await render(<Values />);
  const flute = screen.getByRole("checkbox", { name: "Flute is correct" });
  await userEvent.click(flute);
  await expect.element(flute).toBeChecked();
  await expect.element(screen.getByText("1 of 3 checked")).toBeVisible();
  const [id, edit, , from] = vi.mocked(saveReviewed).mock.calls[0]!;
  expect(id).toBe(NOTES[1]?.id);
  expect(parseNote(edit(from.raw)).data["verified"]).toMatchObject({ by: "human", fields: [], body: true });
  await userEvent.click(flute);
  await expect.element(flute).not.toBeChecked();
  const [, undo, , after] = vi.mocked(saveReviewed).mock.calls[1]!;
  expect(undo(after.raw)).toBe(from.raw);
});

it("asks for the passkey once when it is put away, however many lines were pressed", async () => {
  withRecord();
  const { promise, resolve: answer } = Promise.withResolvers<{ error: string }>();
  vi.mocked(openSession).mockReturnValue(promise);
  await using screen = await render(<Values />);
  for (const name of ["Cello", "Flute", "Piano"])
    await userEvent.click(screen.getByRole("checkbox", { name: `${name} is correct` }));
  answer({ error: "No passkey answered." });
  await expect.element(screen.getByRole("alert")).toHaveTextContent("No passkey answered.");
  await expect.element(screen.getByText("0 of 3 checked")).toBeVisible();
  expect(openSession).toHaveBeenCalledOnce();
  expect(saveReviewed).not.toHaveBeenCalled();
});
