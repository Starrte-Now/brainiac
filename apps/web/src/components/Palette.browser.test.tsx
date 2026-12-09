import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { IELTS_2025, IELTS_2026, tab } from "../../test/tab.ts";
import { notesOf, useRecord } from "../record.ts";
import { NotePane } from "./NotePane.tsx";
import { Palette } from "./Palette.tsx";
import { Tree } from "./Tree.tsx";

const OPEN_QUESTION = {
  id: "01M6AQ00000000000000000001",
  path: "questions/01m6aq00000000000000000001.md",
  raw: "---\nid: 01M6AQ00000000000000000001\ntype: Question\ntitle: Confirm IELTS test centre\nstatus: open\n---\n",
};
const MOVED_QUESTION = {
  id: "01M6AQ00000000000000000002",
  path: "asked-only/moved-question.md",
  raw: "---\nid: 01M6AQ00000000000000000002\ntype: Question\ntitle: Confirm IELTS writing remark\nstatus: answered\nanswer: No remark\n---\n",
};
const NOTE_IN_QUESTIONS = {
  id: "01M6AF00000000000000000003",
  path: "questions/interview-prep.md",
  raw: "---\nid: 01M6AF00000000000000000003\ntype: Fact\ntitle: Interview preparation notes\n---\n",
};

vi.mock(import("../record.ts"), async (importOriginal) => ({
  ...(await importOriginal()),
  useRecord: vi.fn(),
}));

const mockRecord = (...notes: ReadonlyArray<typeof IELTS_2025>) => {
  const { client } = tab(...notes);
  vi.mocked(useRecord).mockReturnValue({
    status: "live",
    client,
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
  return client;
};

it("opens on the search, and the keyboard alone picks a note by title and opens it", async () => {
  mockRecord(IELTS_2025, IELTS_2026);
  const onOpenChange = vi.fn();
  await using screen = await render(<Palette open onOpenChange={onOpenChange} />);
  await expect.element(page.getByRole("combobox", { name: "Go to" })).toHaveFocus();
  // Typed into whatever has focus, as the person would right after ⌘K.
  await userEvent.keyboard("ielts");
  await expect
    .element(page.getByRole("option", { name: /March 2025/ }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(page.getByRole("option", { name: /November 2026/ }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/n/${IELTS_2026.id}`));
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("hides stored Question notes from the palette and tree while keeping ordinary notes and the Questions page", async () => {
  const client = mockRecord(IELTS_2025, IELTS_2026, OPEN_QUESTION, MOVED_QUESTION, NOTE_IN_QUESTIONS);
  await using screen = await render(<Tree notes={notesOf(client)} selected={undefined} onOpen={vi.fn()} />);

  // Tree shows ordinary notes (including a non-Question in questions/) and hides open and moved Question notes.
  await expect.element(screen.getByRole("treeitem", { name: "ielts-2025-03.md" })).toBeVisible();
  await expect.element(screen.getByRole("treeitem", { name: "interview-prep.md" })).toBeVisible();
  await expect
    .element(screen.getByRole("treeitem", { name: "01m6aq00000000000000000001.md" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("treeitem", { name: "moved-question.md" })).not.toBeInTheDocument();

  // Palette keeps the Questions page and ordinary notes, and excludes both Question notes.
  await screen.rerender(<Palette open onOpenChange={vi.fn()} />);
  await expect.element(page.getByRole("option", { name: "Questions", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Interview preparation notes/ })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: /Confirm IELTS test centre/ }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: /Confirm IELTS writing remark/ }))
    .not.toBeInTheDocument();

  // NotePane's MoveForm omits Question-only folders while suggesting folders that hold ordinary notes.
  await screen.rerender(<NotePane noteId={IELTS_2025.id} />);
  const folders = [...screen.container.querySelectorAll(`#folders-${IELTS_2025.id} option`)].map((option) =>
    option.getAttribute("value"),
  );
  expect(folders).toEqual(["facts/tests", "questions"]);
});
