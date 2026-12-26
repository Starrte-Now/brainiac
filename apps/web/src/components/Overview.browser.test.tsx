import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { IELTS_2025, IELTS_2026, tab } from "../../test/tab.ts";
import { OpenFind } from "../finding.ts";
import { save, setLive, startTour } from "../onboarding.ts";
import { useRecord } from "../record.ts";
import { Tour } from "./Onboarding.tsx";
import { Overview } from "./Overview.tsx";
import { titleTransition } from "./Rows.tsx";
import "../styles.css";
import "../look.css";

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

/** The page of one kind, where every item of it is listed. */
async function kindPage(type: string) {
  const screen = await render(<Overview />);
  await screen.router.navigate({ to: "/", hash: type });
  return screen;
}

/** The record laid out in years, one step in from Home. */
async function timeline() {
  const screen = await render(<Overview />);
  await screen.router.navigate({ to: "/", search: { view: "timeline" } });
  return screen;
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
  await expect.element(screen.getByRole("button", { name: /^Work/ })).toBeVisible();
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
  // No row is open to show a mark on.
  await expect.element(dialog).toHaveAccessibleName("Four places");
  await screen.getByRole("button", { name: "Got it" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
});

const id = (n: number) => `01M6AFACT0PIAN0GRADE${String(n).padStart(2, "0")}NNNN`;

it("keeps the record on shelves, a few of one a press away and all of a kind one more", async () => {
  await page.viewport(1280, 800);
  const role = { id: "01M6AR0000000000000000000R", path: "facts/role.md" };
  withNotes(...Array.from({ length: 9 }, (_, n) => piano(id(n), `facts/piano-${n}.md`, `Piece ${n}`)), {
    ...role,
    raw: `---\nid: ${role.id}\ntype: Role\ntitle: Pianist\n---\n`,
  });
  await using screen = await render(<Overview />);
  const rest = screen.getByRole("button", { name: /^Everything else/ });
  await expect.element(rest).toHaveAccessibleName("Everything else Facts 9 9");
  await expect.element(screen.getByRole("link", { name: "Piece 0" })).not.toBeInTheDocument();
  await rest.click();
  await expect.element(screen.getByRole("link", { name: "Piece 3" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Piece 4" })).not.toBeInTheDocument();
  await screen.getByRole("link", { name: "Facts 9" }).click();
  await expect.element(screen.getByRole("heading", { level: 1, name: "Facts" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Piece 8" })).toBeVisible();
  await screen.getByRole("link", { name: "Home" }).click();
  // The shelf is as it was left.
  await expect.element(screen.getByRole("link", { name: "Piece 3" })).toBeVisible();
  await screen.getByRole("button", { name: /^Work/ }).click();
  await expect.element(screen.getByRole("link", { name: "Pianist" })).toBeVisible();
  await expect.element(screen.getByRole("link", { name: "Piece 3" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /^Work/ }).click();
});

it("asks first, and hands over the numbers forms want", async () => {
  await page.viewport(1280, 800);
  withNotes(IELTS_2025, IELTS_2026);
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  onTestFinished(() => copied.mockRestore());
  const find = vi.fn();
  await using screen = await render(
    <OpenFind value={find}>
      <Overview />
    </OpenFind>,
  );
  await screen.getByRole("button", { name: /^What do you need/ }).click();
  expect(find).toHaveBeenCalledOnce();
  const hands = screen.getByRole("list", { name: "Ready to copy" });
  await hands.getByRole("button", { name: "Copy IELTS Academic, 8.0" }).click();
  expect(copied).toHaveBeenCalledWith("8.0");
  // The one it replaced is on its shelf, and never handed over.
  await expect.element(hands.getByText("7.0")).not.toBeInTheDocument();
});

it("shows the folders on a page of their own", async () => {
  withNotes(piano(id(1), "facts/music/one.md", "Piece one"));
  await using screen = await render(<Overview />);
  await screen.getByRole("link", { name: "folders" }).click();
  await expect.element(screen.getByRole("heading", { level: 1, name: "Folders" })).toBeVisible();
  await expect.element(screen.getByRole("treeitem", { name: "Piece one" })).toBeVisible();
});

it("cuts a long name to one line, and opens it over the rows below without moving them", async () => {
  await page.viewport(1280, 800);
  const long = "A lightweight attention-guided network for early detection of leaf disease ".repeat(3).trim();
  withNotes(piano(id(1), "facts/long.md", long), piano(id(2), "facts/short.md", "Zither"));
  await using screen = await kindPage("Fact");
  const row = screen.getByRole("listitem").filter({ hasText: "A lightweight" });
  const next = screen.getByRole("listitem").filter({ hasText: "Zither" });
  await expect.element(next).toBeVisible();
  // From somewhere else, or a pointer left on the row by the test before never enters it.
  await screen.getByRole("heading", { level: 1 }).hover();
  const height = () => row.element().getBoundingClientRect().height;
  const topOf = (item: typeof row) => item.element().getBoundingClientRect().top;
  const gap = () => topOf(next) - topOf(row);
  const [closed, before] = [height(), gap()];
  await row.hover();
  await expect.poll(height).toBeGreaterThan(closed);
  expect(gap()).toBeCloseTo(before);
  const bottom = (item: typeof row) => item.element().getBoundingClientRect().bottom;
  expect(bottom(next)).toBeGreaterThan(bottom(row));
  await screen.getByRole("heading", { level: 1 }).hover();
  await expect.poll(height).toBe(closed);
});

it("marks only what isn't checked, and says when a whole kind is", async () => {
  const checked = `verified: {by: human, at: ${isoDay()}, rev: 3, fields: [], body: true}\n`;
  const first = piano(id(1), "facts/one.md", "Piece one", checked);
  withNotes(first, piano(id(2), "facts/two.md", "Piece two"));
  await using screen = await kindPage("Fact");
  await expect.element(screen.getByRole("listitem").first()).toBeVisible();
  expect(screen.container.querySelectorAll(".item .mark-icon svg")).toHaveLength(1);
  await expect.element(screen.getByText("all checked")).not.toBeInTheDocument();
  withNotes(first);
  await screen.rerender(<Overview />);
  await expect.element(screen.getByText("1 · all checked")).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Checked", exact: true })).toBeInTheDocument();
  await expect.poll(() => screen.container.querySelectorAll(".item .mark-icon")).toHaveLength(0);
});

it("says what a note is about under a title that stands alone, in no more than two lines", async () => {
  const role = "01M6AR0000000000000000000R";
  const about = "keeps the bus times of a whole city on the phone, ".repeat(8).trim();
  withNotes(
    piano(
      id(1),
      "facts/buskoi.md",
      "BusKoi",
      `description: "BusKoi: ${about}"
`,
    ),
    {
      id: role,
      path: "facts/role.md",
      raw: `---
id: ${role}
type: Role
title: Pianist
org: City Hall
start: 2024-01-01
description: Plays
---
`,
    },
  );
  await using screen = await kindPage("Fact");
  const said = screen.getByText(/^Keeps the bus times/);
  await expect.element(said).toBeVisible();
  const { height } = said.element().getBoundingClientRect();
  expect(height).toBeLessThan(2.5 * Number.parseFloat(getComputedStyle(said.element()).lineHeight));
  // A headline that says more than the title is enough.
  await screen.router.navigate({ to: "/", hash: "Role" });
  await expect.element(screen.getByRole("link", { name: /^Pianist/ })).toBeVisible();
  await expect.element(screen.getByRole("listitem").getByText("Plays")).not.toBeInTheDocument();
});

it("opens a year of the timeline, and shows a dot's note beside it", async () => {
  await page.viewport(1280, 800);
  const role = "01M6AR0000000000000000000R";
  withNotes(
    {
      id: role,
      path: "facts/role.md",
      raw: `---\nid: ${role}\ntype: Role\ntitle: Pianist\norg: Northvale Hall\nstart: 2025-03\ncurrent: true\n---\n`,
    },
    piano(id(1), "facts/one.md", "Grade 6 piano", "date: 2024-03-02\n"),
    piano(id(2), "facts/two.md", "Grade 7 piano", "date: 2024-06-02\n"),
    piano(id(3), "facts/three.md", "Northvale Festival prize for young musicians", 'date: "2025"\n'),
  );
  await using screen = await timeline();
  const years = screen.getByRole("region", { name: "Your years" });
  await expect.element(years.getByRole("link", { name: /^Pianist, Northvale Hall/ })).toBeVisible();
  // A folded year is a pile, and pressing it is a way in.
  await expect.element(years.getByRole("link", { name: /^Grade 7/ })).not.toBeInTheDocument();
  const prize = years.getByRole("link", {
    name: "Northvale Festival prize for young musicians, Facts, 2025",
  });
  await expect.element(prize).toHaveAttribute("data-as", "year");
  await years.getByRole("button", { name: "Facts in 2024: 2" }).click();
  // A band that becomes a dot is swapped for it. Shrinking into it drew a squashed oval on the way.
  await expect.element(prize).toHaveAttribute("data-as", "dot");
  expect(prize.element().getBoundingClientRect().width).toBeLessThan(20);
  await expect
    .element(years.getByRole("button", { name: "2024", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await years.getByRole("link", { name: "Grade 7 piano, Facts, 2 June 2024" }).click();
  await expect.element(screen.getByRole("complementary", { name: "Grade 7 piano" })).toBeVisible();
});

it("keeps a long timeline short, with the places left longest ago a press away", async () => {
  await page.viewport(1280, 800);
  withNotes(
    ...Array.from({ length: 11 }, (_, n) => {
      const role = `01M6AR00000000000000000${String(n).padStart(2, "0")}R`;
      return {
        id: role,
        path: `facts/role-${n}.md`,
        raw: `---\nid: ${role}\ntype: Role\ntitle: Pianist\norg: Hall ${n}\nstart: ${2010 + n}-02\nend: ${2010 + n}-11\n---\n`,
      };
    }),
  );
  await using screen = await timeline();
  const years = screen.getByRole("region", { name: "Your years" });
  const rows = () => years.element().querySelectorAll("li").length;
  await expect.element(years.getByText("Hall 10", { exact: true })).toBeVisible();
  await expect.element(years.getByText("Hall 2", { exact: true })).not.toBeInTheDocument();
  expect(rows()).toBe(8);
  await years.getByRole("button", { name: "Show all of it" }).click();
  await expect.element(years.getByText("Hall 0", { exact: true })).toBeVisible();
  expect(rows()).toBe(11);
  await years.getByRole("button", { name: "Show fewer" }).click();
  await expect.poll(rows).toBe(8);
});

it("turns the years of a phone's timeline, and comes back to the one a note was opened from", async () => {
  await page.viewport(390, 800);
  const role = "01M6AR0000000000000000000R";
  withNotes(
    {
      id: role,
      path: "facts/role.md",
      raw: `---\nid: ${role}\ntype: Role\ntitle: Pianist\norg: Northvale Hall\nstart: 2025-03\ncurrent: true\n---\n`,
    },
    ...Array.from({ length: 7 }, (_, n) =>
      piano(id(n), `facts/${n}.md`, `Grade ${n} piano`, `date: 2024-0${n + 1}-02\n`),
    ),
  );
  {
    await using screen = await timeline();
    const years = screen.getByRole("region", { name: "Your years" });
    const hall = years.getByRole("link", { name: /^Pianist, Northvale Hall/ });
    await expect.element(hall).toBeVisible();
    await years.getByRole("button", { name: "The year before" }).click();
    await expect.element(years.getByRole("heading", { name: "2024" })).toBeVisible();
    await expect.element(years.getByRole("button", { name: "The year before" })).toBeDisabled();
    await expect.element(hall).not.toBeInTheDocument();
    await years.getByRole("button", { name: "Name all 7" }).click();
    await expect.element(years.getByRole("link", { name: "2 Jul Grade 6 piano" })).toBeVisible();
    await expect.element(years.getByRole("link", { name: "2 Jan Grade 0 piano" })).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  }
  await using screen = await timeline();
  const years = screen.getByRole("region", { name: "Your years" });
  await expect.element(years.getByRole("heading", { name: "2024" })).toBeVisible();
  await expect.element(years.getByRole("link", { name: "2 Jan Grade 0 piano" })).toBeVisible();
  // A swipe is a scroll: the year it lands on is the one that opens.
  years.element().querySelector(".year-turn")?.scrollBy({ left: 9999, behavior: "instant" });
  await expect.element(years.getByRole("link", { name: /^Pianist, Northvale Hall/ })).toBeVisible();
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
    await using screen = await kindPage("Fact");
    await expect.element(screen.getByRole("link", { name: "Grade 7 piano" })).toBeVisible();
    expect(named(screen.container)).toEqual([]);
    await screen.router.navigate({ to: `/n/${seven.id}` });
    await expect.poll(() => named(screen.container)).toEqual([`n${seven.id}`]);
  }
  await using screen = await render(<h1 style={titleTransition(eight.id)}>Grade 8 piano</h1>);
  await screen.router.navigate({ to: "/", hash: "Fact" });
  await screen.rerender(<Overview />);
  await expect.element(screen.getByRole("link", { name: "Grade 7 piano" })).toBeVisible();
  expect(named(screen.container)).toEqual([`n${eight.id}`]);
});

const beside = async () => {
  withNotes(
    ...Array.from({ length: 3 }, (_, n) => piano(id(n), `facts/piano-${n}.md`, `Piece ${n}`)),
    piano(id(3), "facts/etude.md", "Etude"),
  );
  await page.viewport(1280, 800);
  const screen = await kindPage("Fact");
  const title = (name: string) =>
    screen.getByRole("complementary", { name }).getByRole("heading", { level: 1, name });
  const line = (name: string) => screen.getByRole("link", { name, exact: true });
  const panels = () => screen.container.querySelectorAll("[data-beside]").length;
  return { screen, title, line, panels };
};

it("opens a note beside the list, where another line changes it and closing leads to the list", async () => {
  const { screen, title, line, panels } = await beside();
  await using _ = screen;
  await line("Piece 0").click();
  await expect.element(title("Piece 0")).toBeVisible();
  await expect.element(line("Piece 0")).toHaveAttribute("aria-current", "page");
  // The address is the note's own, for a copied link and a new tab.
  expect(screen.router.state.location.maskedLocation?.pathname).toBe(`/n/${id(0)}`);
  await line("Etude").click();
  await expect.element(title("Etude")).toBeVisible();
  await expect.element(line("Piece 0")).not.toHaveAttribute("aria-current");
  // It goes back in history, which would lead to the first note had the second been a step of its own.
  await screen.getByRole("button", { name: "Close" }).click();
  await expect.poll(panels).toBe(0);
  await expect.element(line("Etude")).toBeVisible();
  expect(screen.router.state.location.href).toBe("/#Fact");
});

it("stays in the kind it was opened from, and gives the line back the focus as it closes", async () => {
  const { screen, title, line, panels } = await beside();
  await using _ = screen;
  await line("Piece 1").click();
  await expect.element(title("Piece 1")).toBeVisible();
  // The router would read this back as "act" (Beside.tsx).
  expect(screen.router.state.location.hash).toBe("Fact");
  await expect.element(screen.getByRole("heading", { level: 1, name: "Facts" })).toBeVisible();
  await screen.getByRole("button", { name: "Close" }).click();
  await expect.poll(panels).toBe(0);
  expect(screen.router.state.location.href).toBe("/#Fact");
  await expect.element(line("Piece 1")).toHaveFocus();
});

it("opens a note as its own page on a phone", async () => {
  const { screen, line, panels } = await beside();
  await using _ = screen;
  await page.viewport(390, 800);
  await line("Piece 0").click();
  await expect.poll(() => screen.router.state.location.pathname).toBe(`/n/${id(0)}`);
  expect(panels()).toBe(0);
});

it("opens an item from anywhere in the row that lights up, not only from its words", async () => {
  const { screen, line } = await beside();
  await using _ = screen;
  await expect.element(line("Piece 1")).toBeVisible();
  await line("Piece 1").hover();
  const link = line("Piece 1").element();
  const lit = () => link.closest(".rows")?.querySelector(".row-hover[data-on]")?.getBoundingClientRect();
  const row = link.closest("li")?.getBoundingClientRect();
  await expect.poll(() => lit()?.top).toBe(row?.top);
  expect(lit()?.height).toBe(row?.height);
  if (!row) throw new Error("no row");
  const middle = row.left + row.width / 2;
  for (const [x, y] of [
    [middle, row.top + 2],
    [middle, row.bottom - 2],
    [row.left + 6, row.top + row.height / 2],
    [row.right - 6, row.top + row.height / 2],
  ] as const)
    expect(document.elementFromPoint(x, y)?.closest("a"), `${x}, ${y}`).toBe(link);
});

it("offers Move, Privacy and Delete as buttons at the end of a note", async () => {
  const { screen, line, title } = await beside();
  await using _ = screen;
  await line("Piece 0").click();
  await expect.element(title("Piece 0")).toBeVisible();
  const manage = screen.getByRole("region", { name: "Manage this note" });
  const move = manage.getByRole("button", { name: "Move", exact: true }).first();
  await expect.element(manage.getByRole("button", { name: "Delete" })).toBeVisible();
  await expect.element(manage.getByLabelText("Folder")).not.toBeInTheDocument();
  await move.click();
  await expect.element(move).toHaveAttribute("aria-expanded", "true");
  await expect.element(manage.getByText("Kept at facts/piano-0.md")).toBeVisible();
  await manage.getByRole("button", { name: "Privacy" }).click();
  await expect.element(move).toHaveAttribute("aria-expanded", "false");
  await expect.element(manage.getByRole("button", { name: "Make sensitive" })).toBeInViewport({ ratio: 1 });
});

it("stays where it is when its only note is deleted before the record has connected", async () => {
  const only = piano("01M6AFACT0PIAN0GRADE8NNNNN", "facts/piano-grade-8.md", "Grade 8 piano");
  withNotes(only);
  const record = { ...vi.mocked(useRecord)(), status: "connecting" as const };
  vi.mocked(useRecord).mockReturnValue(record);
  await using screen = await render(<Overview />);
  await expect.element(screen.getByRole("button", { name: /^Everything else/ })).toBeVisible();
  record.client?.delete(only.id);
  await screen.rerender(<Overview />);
  // Its placeholder would take away the open note too, and what the note knows about being deleted.
  await expect.element(screen.getByRole("heading", { level: 1, name: "Home" })).toBeInTheDocument();
});
