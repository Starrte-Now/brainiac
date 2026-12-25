import { beforeEach, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render.tsx";
import { tab } from "../../test/tab.ts";
import { save, setLive, startTour } from "../onboarding.ts";
import { useRecord } from "../record.ts";
import { Tour } from "./Onboarding.tsx";
import { Overview, titleTransition } from "./Overview.tsx";
import "../styles.css";

vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  useRecord: vi.fn(),
}));

const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

const piano = (id: string, path: string, title: string, extra = "") => ({
  id,
  path,
  raw: `---\nid: ${id}\ntype: Fact\ntitle: ${title}\ntags: [music]\n${extra}---\nPassed the piano exam with distinction.\n`,
});

function withNotes(...notes: ReadonlyArray<ReturnType<typeof piano>>) {
  const { client } = tab(...notes);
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

beforeEach(() => {
  localStorage.clear();
  setLive({ tour: undefined, row: undefined, offered: false });
});

it("says something under the title only when a value looks wrong", async () => {
  const role = "01M6AR0000000000000000000R";
  const dated = (end: string) => ({
    id: role,
    path: "facts/role.md",
    raw: `---\nid: ${role}\ntype: Role\ntitle: Pianist\nstart: 2024-01-01\nend: ${end}\n---\n`,
  });
  withNotes(dated("2025-01-01"));
  await using screen = await render(<Overview />);
  await expect.element(screen.getByRole("listitem")).toBeVisible();
  await expect.element(screen.getByText(/checked yet|looks wrong/)).not.toBeInTheDocument();
  withNotes(dated("2020-01-01"));
  await screen.rerender(<Overview />);
  await expect
    .element(screen.getByRole("link", { name: "1 value looks wrong" }))
    .toHaveAttribute("href", "/values");
});

it("shows only the tour's stops that are on the page", async () => {
  withNotes(
    piano(
      "01M6AFACT0PIAN0GRADE8NNNNN",
      "facts/piano-grade-8.md",
      "Grade 8 piano, distinction",
      `verified: {by: human, at: ${isoDay()}, rev: 3, fields: [], body: true}\n`,
    ),
  );
  save((s) => ({ ...s, dismissed: true }));
  startTour();
  await using screen = await render(
    <>
      <Overview />
      <div data-tour="nav">Nav</div>
      <Tour phone={false} />
    </>,
  );
  const dialog = screen.getByRole("dialog");
  await expect.element(dialog).toHaveAccessibleName("Four places");
  await screen.getByRole("button", { name: "Next" }).click();
  await expect.element(dialog).toHaveAccessibleName("What's been checked");
  await screen.getByRole("button", { name: "Got it" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
});

const id = (n: number) => `01M6AFACT0PIAN0GRADE${String(n).padStart(2, "0")}NNNN`;

it("shows a few of each kind, with all of one a press away", async () => {
  const role = { id: "01M6AR0000000000000000000R", path: "facts/role.md" };
  withNotes(...Array.from({ length: 9 }, (_, n) => piano(id(n), `facts/piano-${n}.md`, `Piece ${n}`)), {
    ...role,
    raw: `---\nid: ${role.id}\ntype: Role\ntitle: Pianist\n---\n`,
  });
  await using screen = await render(<Overview />);
  await expect.element(screen.getByRole("link", { name: "Piece 3" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Piece 4" })).not.toBeInTheDocument();
  await screen.getByRole("link", { name: /^Show all 9/ }).click();
  await expect.element(screen.getByRole("link", { name: "Piece 8" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Pianist" })).not.toBeInTheDocument();
  await screen.getByRole("link", { name: "Overview" }).click();
  await expect.element(screen.getByRole("link", { name: "Pianist" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Piece 8" })).not.toBeInTheDocument();
});

const named = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>(".record-list a.headline")]
    .map((row) => row.style.viewTransitionName)
    .filter(Boolean);

it("names only the title that travels, whichever way it goes", async () => {
  const seven = piano("01M6AFACT0PIAN0GRADE7NNNNN", "facts/piano-grade-7.md", "Grade 7 piano");
  const eight = piano("01M6AFACT0PIAN0GRADE8NNNNN", "facts/piano-grade-8.md", "Grade 8 piano");
  withNotes(seven, eight);
  {
    await using screen = await render(<Overview />);
    await expect.element(screen.getByRole("link", { name: "Grade 7 piano" })).toBeVisible();
    expect(named(screen.container)).toEqual([]);
    await screen.router.navigate({ to: `/n/${seven.id}` });
    await expect.poll(() => named(screen.container)).toEqual([`n${seven.id}`]);
  }
  await using screen = await render(<h1 style={titleTransition(eight.id)}>Grade 8 piano</h1>);
  await screen.rerender(<Overview />);
  await expect.element(screen.getByRole("link", { name: "Grade 7 piano" })).toBeVisible();
  expect(named(screen.container)).toEqual([`n${eight.id}`]);
});
