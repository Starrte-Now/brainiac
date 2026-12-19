import { parseNote } from "@brainiac/core";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { reviewBase, saveReviewed, useRecord } from "../record.ts";
import { openSession } from "../review.ts";
import { Review } from "./Review.tsx";
import "../styles.css";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  reviewBase: vi.fn(),
  saveReviewed: vi.fn(),
  useRecord: vi.fn(),
}));
vi.mock(import("../review.ts"), async (original) => ({
  ...(await original()),
  openSession: vi.fn(),
}));

/** A fictional `Fact` of the fixture student's with no value fields: all it says is in its body. */
const piano = (verified = "", body = "Passed the Grade 8 piano exam with distinction in June 2024.\n") => ({
  id: "01M6AFACT0P1AN0GRADE8NNNNN",
  path: "facts/piano-grade-8.md",
  raw: `---\nid: 01M6AFACT0P1AN0GRADE8NNNNN\ntype: Fact\ntitle: Grade 8 piano, distinction\ntags: [music]\n${verified}---\n${body}`,
});

/** Review over one tab holding `note`, the record live and its schema loaded. */
function reviewing(note: ReturnType<typeof piano>) {
  const { client } = tab(note);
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
  vi.mocked(saveReviewed)
    .mockClear()
    .mockImplementation(async (_id, edit, _review, from) => ({
      rev: from.rev + 1,
      raw: edit(from.raw),
    }));
}

const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

it("a note with no value fields shows its body, and Correct checks that body", async () => {
  reviewing(piano());
  await using screen = await render(<Review />);
  const body = screen.getByRole("region", { name: "body" });
  await expect
    .element(body.getByText("Passed the Grade 8 piano exam with distinction in June 2024."))
    .toBeVisible();
  await expect.element(body.getByRole("img", { name: "checked" })).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: /Correct/ }));
  const [call] = vi.mocked(saveReviewed).mock.calls;
  expect(call).toBeDefined();
  const [, edit, , from] = call!;
  expect(parseNote(edit(from.raw)).data["verified"]).toMatchObject({
    by: "human",
    rev: 3,
    fields: [],
    body: true,
  });
});

it("a checked body that has gained a value field shows both, since Correct renews the body's check", async () => {
  reviewing(
    piano(`date: 2024-06-20\nverified: {by: human, at: ${isoDay(-400)}, rev: 3, fields: [], body: true}\n`),
  );
  await using screen = await render(<Review />);
  await expect.element(screen.getByText("2024-06-20")).toBeVisible();
  await expect
    .element(screen.getByRole("region", { name: "body" }).getByRole("img", { name: "checked" }))
    .toBeInTheDocument();
  await expect.element(screen.getByText(/Correct checks every value and the body shown/)).toBeVisible();
});

it("an all-checked record shows the empty review state", async () => {
  reviewing(piano(`verified: {by: human, at: ${isoDay()}, rev: 3, fields: [], body: true}\n`));
  await using screen = await render(<Review />);
  await expect
    .element(screen.getByText("Nothing to review. Everything your Claude filed is checked."))
    .toBeVisible();
});

it("a note with neither value fields nor a body isn't offered Correct", async () => {
  reviewing(piano("", ""));
  await using screen = await render(<Review />);
  await expect.element(screen.getByText(/Nothing here to check but its title/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Correct/ })).toBeDisabled();
  // The key goes around the button: it says so and saves nothing.
  await userEvent.keyboard("y");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Nothing here to check but its title. Add what it says with e.");
  expect(saveReviewed).not.toHaveBeenCalled();
});

it("keeps the review card while comparing an earlier body and returns focus on Back", async () => {
  const citation = piano().id + "#body@2";
  reviewing(piano(`sources: ["${citation}"]\n`));
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ raw: piano("", "Started piano lessons.").raw }));
  try {
    await using screen = await render(<Review />);
    const open = screen.getByRole("button", { name: citation });
    await userEvent.click(open);
    const dialog = screen.getByRole("dialog");
    await expect.element(dialog.getByText("Started piano lessons.")).toBeVisible();
    await expect.element(dialog.getByText(/Value changed/)).toBeVisible();
    await userEvent.keyboard("sy");
    await userEvent.click(dialog.getByRole("button", { name: "Back" }));
    await expect.element(open).toHaveFocus();
    expect(saveReviewed).not.toHaveBeenCalled();
  } finally {
    fetcher.mockRestore();
  }
});
