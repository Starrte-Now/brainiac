import { beforeEach, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import { savedFor, setLive } from "../onboarding.ts";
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
      <ChecklistChip />
    </>,
  );
  await screen.getByRole("button", { name: "Hide getting started" }).click();
  const chip = screen.getByRole("button", { name: /Getting started/ });
  await expect.element(chip).toBeVisible();
  expect(chip.element().textContent).toContain("0/5");
  await chip.click();
  await expect.element(chip).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Hide getting started" })).toBeVisible();
});

it("a step the person ticked can be unticked", async () => {
  await using screen = await render(checklist);
  const connect = screen.getByRole("button", { name: /Connect your Claude/ });
  await connect.click();
  await screen.getByRole("button", { name: "Mark done" }).click();
  await expect.element(connect).toHaveAccessibleName(/\(done\)/);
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
