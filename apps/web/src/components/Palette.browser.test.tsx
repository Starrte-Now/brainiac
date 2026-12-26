import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../styles.css";
import "../look.css";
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

it("opens on the search, and the keyboard alone picks a note, copies its score or opens it", async () => {
  mockRecord(IELTS_2025, IELTS_2026);
  const onOpenChange = vi.fn();
  await using screen = await render(<Palette open onOpenChange={onOpenChange} onKeys={vi.fn()} />);
  await expect.element(page.getByRole("combobox", { name: "Find anything" })).toHaveFocus();
  await userEvent.keyboard("ielts");
  // The score that counts is first, though the older note comes before it by name.
  await expect
    .element(page.getByRole("option", { name: /November 2026/ }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(page.getByRole("option", { name: /March 2025.*replaced/ })).toBeVisible();
  await userEvent.keyboard("{ArrowDown}");
  await expect
    .element(page.getByRole("option", { name: /March 2025/ }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{ArrowUp}");
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => copied.mockRestore());
  await userEvent.keyboard("{Meta>}c{/Meta}");
  expect(copied).toHaveBeenCalledWith("8.0");
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(screen.router.state.location.pathname).toBe("/");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/n/${IELTS_2026.id}`));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(copied).toHaveBeenCalledOnce();
});

it("Enter opens the first note as typed, and Copy copies its score without opening it", async () => {
  mockRecord(IELTS_2026);
  const onOpenChange = vi.fn();
  await using screen = await render(<Palette open onOpenChange={onOpenChange} onKeys={vi.fn()} />);
  await userEvent.keyboard("ielts");
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => copied.mockRestore());
  await page.getByText("Copy", { exact: true }).click();
  expect(copied).toHaveBeenCalledWith("8.0");
  expect(onOpenChange).not.toHaveBeenCalled();
  await expect.element(page.getByRole("combobox", { name: "Find anything" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/n/${IELTS_2026.id}`));
  expect(copied).toHaveBeenCalledOnce();
});

it("hides stored Question notes from the palette and tree while keeping ordinary notes and the Questions page", async () => {
  const client = mockRecord(IELTS_2025, IELTS_2026, OPEN_QUESTION, MOVED_QUESTION, NOTE_IN_QUESTIONS);
  await using screen = await render(<Tree files={[]} notes={notesOf(client)} />);

  await expect.element(screen.getByRole("treeitem", { name: "IELTS Academic, March 2025" })).toBeVisible();
  await expect.element(screen.getByRole("treeitem", { name: "Interview preparation notes" })).toBeVisible();
  await expect
    .element(screen.getByRole("treeitem", { name: /Confirm IELTS test centre/ }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("treeitem", { name: /Confirm IELTS writing remark/ }))
    .not.toBeInTheDocument();

  await screen.rerender(<Palette open onOpenChange={vi.fn()} onKeys={vi.fn()} />);
  await expect.element(page.getByRole("option", { name: /Interview preparation notes/ })).toBeVisible();
  await expect
    .element(page.getByRole("option", { name: /Confirm IELTS test centre/ }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("option", { name: /Confirm IELTS writing remark/ }))
    .not.toBeInTheDocument();

  await userEvent.keyboard("questions");
  await page.getByRole("button", { name: /^Pages/ }).click();
  await expect.element(page.getByRole("option", { name: "Questions", exact: true })).toBeVisible();

  await screen.rerender(<NotePane noteId={IELTS_2025.id} />);
  await screen.getByRole("button", { name: "Move", exact: true }).click();
  const folders = [...screen.container.querySelectorAll(`#folders-${IELTS_2025.id} option`)].map((option) =>
    option.getAttribute("value"),
  );
  expect(folders).toEqual(["facts/tests", "questions"]);
});

const fact = (n: number) => ({
  id: `01M6AF0000000000000000001${n}`,
  path: `facts/fact-${n}.md`,
  raw: `---\nid: 01M6AF0000000000000000001${n}\ntype: Fact\ntitle: Fact number ${n}\n---\n`,
});

it("opens on a few notes, and a chip narrows it to one kind while typing goes on", async () => {
  mockRecord(IELTS_2025, IELTS_2026, ...[1, 2, 3, 4, 5].map(fact));
  await using _screen = await render(<Palette open onOpenChange={vi.fn()} onKeys={vi.fn()} />);
  const search = page.getByRole("combobox", { name: "Find anything" });
  await expect.element(page.getByRole("option", { name: "Show all 7 notes" })).toBeVisible();
  expect(page.getByRole("option").elements()).toHaveLength(6);

  // Home has the record by kind. Until something is looked for, nothing here is worth narrowing.
  expect(page.getByRole("group", { name: "Show only" }).elements()).toHaveLength(0);
  await userEvent.keyboard("fact");
  await page.getByRole("button", { name: /^Tests/ }).click();
  await expect.element(page.getByRole("button", { name: /^Tests/ })).toHaveAttribute("aria-pressed", "true");
  expect(page.getByRole("option").elements()).toHaveLength(2);
  await expect.element(page.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard(" number");
  await expect.element(page.getByText(/^Nothing here by that name/)).toBeVisible();
  await page.getByRole("button", { name: "Search everything" }).click();
  await expect.element(page.getByRole("option", { name: /Fact number 3/ })).toBeVisible();
  expect(page.getByRole("button", { name: /^Tests/ }).elements()).toHaveLength(0);

  await userEvent.clear(search);
  await page.getByRole("option", { name: "Show all 7 notes" }).click();
  expect(page.getByRole("option").elements()).toHaveLength(7);
});

it("lets the keyboard press a chip without opening the row under it", async () => {
  mockRecord(IELTS_2025, fact(1));
  const onOpenChange = vi.fn();
  await using _screen = await render(<Palette open onOpenChange={onOpenChange} onKeys={vi.fn()} />);
  await expect.element(page.getByRole("combobox", { name: "Find anything" })).toHaveFocus();
  await userEvent.keyboard("fact{Tab}{Tab}{Enter}");
  expect(page.getByRole("option").elements()).toHaveLength(1);
  expect(onOpenChange).not.toHaveBeenCalled();
});

it("closes on one Esc, whatever was typed", async () => {
  mockRecord(IELTS_2025, IELTS_2026);
  const onOpenChange = vi.fn();
  await using _screen = await render(<Palette open onOpenChange={onOpenChange} onKeys={vi.fn()} />);
  await userEvent.keyboard("ielts");
  await expect.element(page.getByRole("option", { name: /March 2025/ })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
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
      found: [{ sha256, page: 3, line: { before: "", said: "Cumulative", after: " GPA  3.91" } }],
    }),
  );
  await using screen = await render(<Palette open onOpenChange={vi.fn()} onKeys={vi.fn()} />);
  await userEvent.keyboard("cumulative");
  await expect.element(page.getByRole("option", { name: /cumulative average.*Faculty prize/ })).toBeVisible();
  const inFile = page.getByRole("option", { name: /Cumulative GPA.*transcript\.pdf.*Page 3/ });
  await expect.element(inFile).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Search 1 private file too/ })).toBeVisible();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(inFile).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  expect(fetched.mock.calls.filter(([url]) => url === "/api/files/find")).toHaveLength(1);
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe(`/files/${sha256}`));
  expect(screen.router.state.location.href).not.toContain("cumulative");
  expect(screen.router.state.location.state.asked).toEqual({ text: "cumulative", page: 3 });
});

it("offers to take in what it couldn't find", async () => {
  mockRecord(IELTS_2025);
  await using screen = await render(<Palette open onOpenChange={vi.fn()} onKeys={vi.fn()} />);
  await userEvent.keyboard("toefl");
  await page.getByRole("button", { name: "Type it in" }).click();
  await vi.waitFor(() => expect(screen.router.state.location.pathname).toBe("/new"));
});
