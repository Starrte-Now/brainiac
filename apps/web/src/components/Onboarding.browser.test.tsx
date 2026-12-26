import { beforeEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../styles.css";
import "../look.css";
import { render } from "../../test/render.tsx";
import { reopenChecklist, save, savedFor, setLive, startTour, tourOpen } from "../onboarding.ts";
import { Checklist, ChecklistChip, Tour } from "./Onboarding.tsx";

const agent = vi.hoisted(() => ({ connected: false }));

vi.mock(import("../record.ts"), async (importOriginal) => {
  const fixture = await import("../../test/tab.ts");
  const { client } = fixture.tab();
  return {
    ...(await importOriginal()),
    api: async () => Response.json({ connected: agent.connected, observed: false, project: null }),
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
  agent.connected = false;
  setLive({ tour: undefined, row: undefined });
});

const checklist = <Checklist items={[]} files={0} />;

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
  await expect.element(chip).toHaveFocus();
  await chip.click();
  await expect.element(chip).not.toBeInTheDocument();
  const hide = screen.getByRole("button", { name: "Hide getting started" });
  await expect.element(hide).toBeVisible();
  await expect.element(hide).toHaveFocus();
});

it("can be removed for good before every step is done", async () => {
  await using screen = await render(
    <>
      {checklist}
      <ChecklistChip onOpen={() => {}} />
    </>,
  );
  await screen.getByRole("button", { name: "Remove getting started" }).click();
  await expect.element(screen.getByRole("region", { name: "Getting started" })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Getting started" })).not.toBeInTheDocument();
  expect(savedFor().dismissed).toBe(true);
});

it("offers setup without manual completion and explains unobservable reads", async () => {
  await using screen = await render(checklist);
  const connect = screen.getByRole("button", { name: /Connect an agent/ });
  await connect.click();
  await expect.element(screen.getByText("Waiting for a successful read.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Mark done" })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Ask in a fresh chat/ }).click();
  await expect.element(screen.getByText(/No matching second read/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Answer and citation match" }))
    .not.toBeInTheDocument();
});

it("Check activity, or coming back to the tab, notices the agent's first read", async () => {
  for (const check of ["button", "focus"]) {
    agent.connected = false;
    await using screen = await render(checklist);
    await screen.getByRole("button", { name: /Connect an agent/ }).click();
    await expect.element(screen.getByText("Waiting for a successful read.")).toBeVisible();
    agent.connected = true;
    if (check === "button") await screen.getByRole("button", { name: "Check activity" }).click();
    else dispatchEvent(new Event("focus"));
    await expect.element(screen.getByRole("button", { name: "Connect an agent (done)" })).toBeVisible();
  }
});

it("Not now on the tour's offer remembers it and opens the tour's row", async () => {
  setLive({ row: null, tour: "intro" });
  await using screen = await render(
    <>
      {checklist}
      <Tour phone={false} />
    </>,
  );
  await expect.element(page.getByRole("dialog", { name: "Welcome to Kipi." })).toBeVisible();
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
      <div data-tour="nav">Places</div>
      {checklist}
      <Tour phone={false} />
    </>,
  );
  await expect.element(screen.getByRole("button", { name: "Got it" })).toBeVisible();
  await expect.element(screen.getByRole("dialog")).toHaveAccessibleName("Four places");
});

it("Escape skips the tour, but not an Escape something else already handled", async () => {
  setLive({ row: null, tour: "intro" });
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
  await using screen = await render(<Checklist items={[]} files={1} />);
  await vi.waitFor(() => expect(savedFor().dismissed).toBe(true));
  reopenChecklist();
  await expect.element(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
  expect(savedFor().dismissed).toBe(false);
});

it("stays after the first file, on this visit and the next", async () => {
  await using screen = await render(checklist);
  const guide = screen.getByRole("region", { name: "Getting started" });
  await expect.element(guide).toBeVisible();
  // A reload keeps only what was saved.
  setLive({ tour: undefined, row: undefined });
  await screen.rerender(<div />);
  await screen.rerender(<Checklist items={[]} files={1} />);
  await expect.element(guide).toBeVisible();
  expect(savedFor().dismissed).not.toBe(true);
});

it("keeps each step's circle clear of its name", async () => {
  await using screen = await render(checklist);
  await expect.element(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
  for (const row of screen.container.querySelectorAll(".task > button")) {
    const [circle, name] = [row.firstElementChild, row.querySelector(".task-title")];
    expect(circle?.getBoundingClientRect().right).toBeLessThan(name?.getBoundingClientRect().left ?? 0);
  }
});

it("⌘K's Getting started from another page still shows the checklist on an established record", async () => {
  reopenChecklist();
  await using screen = await render(<Checklist items={[]} files={1} />);
  await expect.element(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
  expect(savedFor().dismissed).toBe(false);
});

it("leaving the overview ends the tour", async () => {
  startTour();
  await using screen = await render(
    <>
      <div data-tour="nav">Places</div>
      <Tour phone={false} />
    </>,
  );
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  await screen.router.navigate({ to: "/review" });
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  await vi.waitFor(() => expect(tourOpen()).toBe(false));
});

it("a first visit opens on the checklist, with nothing over it", async () => {
  await using screen = await render(
    <>
      {checklist}
      <Tour phone={false} />
    </>,
  );
  await expect.element(screen.getByRole("region", { name: "Getting started" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /30-second tour/ })).toBeVisible();
  expect(tourOpen()).toBe(false);
});
