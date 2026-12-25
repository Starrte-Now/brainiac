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

it("offers no review when every item is checked or superseded", async () => {
  withNotes(
    piano("01M6AFACT0PIAN0GRADE7NNNNN", "facts/piano-grade-7.md", "Grade 7 piano, distinction"),
    piano(
      "01M6AFACT0PIAN0GRADE8NNNNN",
      "facts/piano-grade-8.md",
      "Grade 8 piano, distinction",
      `supersedes: piano-grade-7.md\nverified: {by: human, at: ${isoDay()}, rev: 3, fields: [], body: true}\n`,
    ),
  );
  await using screen = await render(<Overview />);
  await expect.element(screen.getByText("Everything here is checked.")).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Check them, worst first" })).not.toBeInTheDocument();
});

it("offers a review when an unchecked item remains", async () => {
  withNotes(piano("01M6AFACT0PIAN0GRADE8NNNNN", "facts/piano-grade-8.md", "Grade 8 piano, distinction"));
  await using screen = await render(<Overview />);
  await expect.element(screen.getByRole("link", { name: "Check them, worst first" })).toBeVisible();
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
  await expect.element(dialog).toHaveAccessibleName("Three places");
  await screen.getByRole("button", { name: "Next" }).click();
  await expect.element(dialog).toHaveAccessibleName("What's been checked");
  await screen.getByRole("button", { name: "Got it" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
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
