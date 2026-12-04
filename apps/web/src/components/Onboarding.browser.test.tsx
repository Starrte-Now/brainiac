import { beforeEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { save, savedFor, setLive, startTour, tourOpen } from "../onboarding.ts";
import { Checklist, ChecklistChip, Tour } from "./Onboarding.tsx";

// A live, empty record: the first visit the checklist and tour are for.
vi.mock(import("../record.ts"), async (importOriginal) => {
  const fixture = await import("../../test/tab.ts");
  const { client } = fixture.tab();
  return {
    ...(await importOriginal()),
    useRecord: () => ({
      status: "live",
      client,
      manifest: null,
      files: [],
      filesLoaded: true,
      schemaLoaded: true,
      proposals: [],
    }),
  };
});

beforeEach(() => {
  localStorage.clear();
  setLive({ tour: undefined, row: undefined, offered: false });
});

const checklist = <Checklist items={0} files={0} checked={0} />;

it("hides to a chip in the sidebar, and the chip brings it back", async () => {
  await using screen = await render(
    <>
      {checklist}
      <ChecklistChip onOpen={() => {}} />
    </>,
  );
  await screen.getByRole("button", { name: "Hide getting started" }).click();
  const chip = screen.getByRole("button", { name: "Getting started" });
  await expect.element(chip).toBeVisible();
  // Focus follows each way in and out, so a keyboard never lands on an inert or removed button.
  await expect.element(chip).toHaveFocus();
  await chip.click();
  await expect.element(chip).not.toBeInTheDocument();
  const hide = screen.getByRole("button", { name: "Hide getting started" });
  await expect.element(hide).toBeVisible();
  await expect.element(hide).toHaveFocus();
});

it("a step the person ticked can be unticked", async () => {
  await using screen = await render(checklist);
  const connect = screen.getByRole("button", { name: /Connect your Claude/ });
  await connect.click();
  await screen.getByRole("button", { name: "Mark done" }).click();
  await expect.element(connect).toHaveAccessibleName(/\(done\)/);
  await expect.element(connect).toHaveFocus();
  // Ticking opens the next unfinished step; going back to this one offers the way out.
  await expect
    .element(screen.getByRole("button", { name: /30-second tour/ }))
    .toHaveAttribute("aria-expanded", "true");
  await connect.click();
  await screen.getByRole("button", { name: "Mark not done" }).click();
  await expect.element(connect).not.toHaveAccessibleName(/\(done\)/);
  expect(savedFor().ticked).toEqual([]);
});

it("Not now on the first-visit offer remembers it and opens the tour's row", async () => {
  setLive({ row: null });
  await using screen = await render(
    <>
      {checklist}
      <Tour phone={false} />
    </>,
  );
  await expect.element(page.getByRole("dialog", { name: "Welcome. I'm Pip." })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /30-second tour/ }))
    .toHaveAttribute("aria-expanded", "true");
  expect(savedFor().tour).toBe("skipped");
});

it("a hidden checklist is not a tour stop", async () => {
  save((s) => ({ ...s, hidden: true }));
  startTour();
  await using screen = await render(
    <>
      <div data-tour="side">Notes</div>
      {checklist}
      <Tour phone={false} />
    </>,
  );
  // The sidebar is the only stop left, so it's also the last.
  await expect.element(screen.getByRole("button", { name: "Got it" })).toBeVisible();
  await expect.element(screen.getByRole("dialog")).toHaveAccessibleName("Your record lives here");
});

it("Escape skips the tour, but not an Escape something else already handled", async () => {
  setLive({ row: null });
  await using screen = await render(
    <>
      {checklist}
      <Tour phone={false} />
    </>,
  );
  const dialog = screen.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  handled.preventDefault();
  dispatchEvent(handled);
  await expect.element(dialog).toBeVisible();
  dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(savedFor().tour).toBe("skipped");
});

it("an established record starts with the checklist put away, and reopening it sticks", async () => {
  await using screen = await render(<Checklist items={3} files={0} checked={1} />);
  await vi.waitFor(() => expect(savedFor().dismissed).toBe(true));
  // What ⌘K's "Getting started" does.
  save((s) => ({ ...s, hidden: false, dismissed: false, tour: s.tour ?? "skipped" }));
  await expect.element(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
  expect(savedFor().dismissed).toBe(false);
});

it("⌘K's Getting started from another page still shows the checklist on an established record", async () => {
  // The palette saves before the overview, and so the first-visit check, has ever mounted on this device.
  save((s) => ({ ...s, hidden: false, dismissed: false, tour: s.tour ?? "skipped" }));
  await using screen = await render(<Checklist items={3} files={0} checked={1} />);
  await expect.element(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
  expect(savedFor().dismissed).toBe(false);
});

it("leaving the overview ends the tour", async () => {
  startTour();
  await using screen = await render(
    <>
      <div data-tour="side">Notes</div>
      <Tour phone={false} />
    </>,
  );
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  await screen.router.navigate({ to: "/review" });
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(tourOpen()).toBe(false));
});

it("the first-visit offer doesn't open over ⌘K or the notes drawer", async () => {
  const palette = document.createElement("div");
  palette.setAttribute("role", "dialog");
  document.body.append(palette);
  try {
    await using screen = await render(
      <>
        {checklist}
        <Tour phone={false} />
      </>,
    );
    await expect.element(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
    expect(tourOpen()).toBe(false);
    expect(document.querySelector(".coach")).toBeNull();
  } finally {
    palette.remove();
  }
});
