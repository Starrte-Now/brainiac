import { expect, it, onTestFinished, vi } from "vite-plus/test";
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

it("opens on the search, and the keyboard alone picks a note, opens it or copies its score", async () => {
  mockRecord(IELTS_2025, IELTS_2026);
  const onOpenChange = vi.fn();
  await using screen = await render(<Palette open onOpenChange={onOpenChange} />);
  await expect.element(page.getByRole("combobox", { name: "Find anything" })).toHaveFocus();
  await userEvent.keyboard("ielts");
  await expect
    .element(page.getByRole("option", { name: /March 2025/ }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(page.getByRole("option", { name: /November 2026/ }))
    .toHaveAttribute("aria-selected", "true");
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => copied.mockRestore());
  await userEvent.keyboard("{Enter}");
  expect(copied).toHaveBeenCalledWith("8.0");
  expect(screen.router.state.location.pathname).toBe("/");
  await userEvent.keyboard("{Meta>}{Enter}{/Meta}");
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/n/${IELTS_2026.id}`));
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it("hides stored Question notes from the palette and tree while keeping ordinary notes and the Questions page", async () => {
  const client = mockRecord(IELTS_2025, IELTS_2026, OPEN_QUESTION, MOVED_QUESTION, NOTE_IN_QUESTIONS);
  await using screen = await render(
    <Tree files={[]} notes={notesOf(client)} selected={undefined} onOpen={vi.fn()} />,
  );

  await expect.element(screen.getByRole("treeitem", { name: "IELTS Academic, March 2025" })).toBeVisible();
  await expect.element(screen.getByRole("treeitem", { name: "Interview preparation notes" })).toBeVisible();
  await expect
    .element(screen.getByRole("treeitem", { name: /Confirm IELTS test centre/ }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("treeitem", { name: /Confirm IELTS writing remark/ }))
    .not.toBeInTheDocument();

  await screen.rerender(<Palette open onOpenChange={vi.fn()} />);
  await expect.element(page.getByRole("option", { name: "Questions", exact: true })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Interview preparation notes/ })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: /Confirm IELTS test centre/ }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: /Confirm IELTS writing remark/ }))
    .not.toBeInTheDocument();

  await screen.rerender(<NotePane noteId={IELTS_2025.id} />);
  const folders = [...screen.container.querySelectorAll(`#folders-${IELTS_2025.id} option`)].map((option) =>
    option.getAttribute("value"),
  );
  expect(folders).toEqual(["facts/tests", "questions"]);
});

it("finds words inside a file and a note, and opens the file at them without putting them in its address", async () => {
  const PRIZE = {
    id: "01M6AF00000000000000000009",
    path: "facts/awards/prize.md",
    raw: "---\nid: 01M6AF00000000000000000009\ntype: Award\ntitle: Faculty prize\n---\nFor the best cumulative average of the year.\n",
  };
  mockRecord(IELTS_2025, PRIZE);
  const sha256 = "d".repeat(64);
  vi.mocked(useRecord).mockReturnValue({
    ...vi.mocked(useRecord)(),
    files: [
      {
        sha256,
        mime: "application/pdf",
        bytes: 1,
        path: "files/transcript.pdf",
        name: "transcript.pdf",
        class: "unclassified",
        kind: "transcript",
        confirmed: true,
        checks: "unreadable",
        findings: [],
        shared: false,
        text: "searched",
      },
    ],
  });
  const fetched = vi.spyOn(globalThis, "fetch");
  onTestFinished(() => fetched.mockRestore());
  fetched.mockImplementation(async () =>
    Response.json({
      found: [
        { sha256, page: 3, line: { before: "", said: "Cumulative", after: " GPA  3.91" } },
        { sha256, page: 4 },
      ],
    }),
  );
  await using screen = await render(<Palette open onOpenChange={vi.fn()} />);
  await userEvent.keyboard("cumulative");
  await expect.element(page.getByRole("option", { name: /cumulative average.*Faculty prize/ })).toBeVisible();
  const inFile = page.getByRole("option", { name: /Cumulative GPA.*transcript\.pdf.*Page 3/ });
  await expect.element(inFile).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: /Your passkey shows the line.*Page 4/ }))
    .toBeVisible();
  await userEvent.keyboard("{Home}");
  await expect.element(inFile).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  expect(fetched).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/files/${sha256}`));
  expect(screen.router.state.location.href).not.toContain("cumulative");
  expect(screen.router.state.location.state.asked).toEqual({ text: "cumulative", page: 3 });
});
