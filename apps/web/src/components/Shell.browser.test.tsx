import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../styles.css";
import "../look.css";
import "../motion.css";
import { render } from "../../test/render.tsx";
import { routerInPage } from "../../test/router.ts";
import { tab } from "../../test/tab.ts";
import { useRecord } from "../record.ts";
import { Frame } from "./Frame.tsx";
import { Shell } from "./Shell.tsx";

vi.mock(import("../ask.ts"), async (original) => ({
  ...(await original()),
  ask: vi.fn(async () => ({ kind: "offline" as const })),
}));
vi.mock(import("../record.ts"), async (original) => ({
  ...(await original()),
  start: vi.fn(async () => {}),
  useRecord: vi.fn(),
}));

const PIANO = {
  id: "01M6AFACT0PIAN0GRADE8NNNNN",
  path: "facts/piano-grade-8.md",
  raw: "---\nid: 01M6AFACT0PIAN0GRADE8NNNNN\ntype: Fact\ntitle: Grade 8 piano\n---\nPassed.\n",
};

beforeEach(() => {
  vi.mocked(useRecord).mockReturnValue({
    client: tab(PIANO).client,
    status: "live",
    manifest: null,
    files: [],
    filesLoaded: true,
    schemaLoaded: true,
    proposals: [],
  });
});

/** The app itself, on its real pages. The document around it is the test's own. */
async function app() {
  // Wide enough for the bar at the top. On a phone the same places are at the bottom.
  await page.viewport(1200, 900);
  const router = routerInPage();
  router.update({ ...router.options, history: createMemoryHistory({ initialEntries: ["/"] }) });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  root.render(<RouterProvider router={router} />);
  const bar = page.getByRole("navigation", { name: "Main", exact: true });
  await expect.element(bar.getByRole("link", { name: "Data" })).toHaveAttribute("aria-current", "page");
  return {
    router,
    container,
    bar,
    place: (name: string) => bar.getByRole("link", { name }),
    [Symbol.dispose]() {
      root.unmount();
      container.remove();
    },
  };
}

it("lights the place that was pressed at once, and says its page is on its way", async () => {
  using shown = await app();
  const { router, place, container } = shown;
  await vi.waitFor(() => expect(container.querySelector(".record-list")).not.toBeNull());
  // The page is slow to come, as its code is on a phone away from wifi.
  const code = Promise.withResolvers<void>();
  router.routesById["/diary"].options.loader = () => code.promise;
  await place("Diary").click();
  await expect.element(place("Diary")).toHaveAttribute("aria-current", "page");
  expect(place("Data").element().hasAttribute("aria-current")).toBe(false);
  await vi.waitFor(() => expect(container.querySelector(".page-loading")).not.toBeNull());
  code.resolve();
  await expect.element(page.getByRole("heading", { name: "Diary" })).toBeVisible();
});

it("hears every press, however quickly they come", async () => {
  using shown = await app();
  const { router, bar, place } = shown;
  const before = bar.element();
  const heard: Array<string> = [];
  const hear = ({ target }: Event) => target instanceof Element && heard.push(target.textContent);
  document.addEventListener("click", hear, true);
  const names = ["Files", "Diary", "Data", "Files", "Diary"];
  // By where it is, as a finger does, and with no wait for whatever still moves over it.
  for (const name of names) await place(name).click({ force: true });
  document.removeEventListener("click", hear, true);
  expect(heard).toEqual(names);
  await vi.waitFor(() => expect(router.state.resolvedLocation?.pathname).toBe("/diary"));
  expect(bar.element()).toBe(before);
});

/** Where each thing that can be pressed in the bar and the tabs stands, to the pixel. */
const places = (container: Element) =>
  [...container.querySelectorAll(".bar :is(a, button), .tabs :is(a, button)")]
    .map((at) => ({ at, box: at.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0)
    .map(
      ({ at, box }) =>
        `${at.getAttribute("href") ?? at.getAttribute("aria-label")} ${[box.x, box.y, box.width, box.height].map(Math.round).join(" ")}`,
    )
    // The account and the way to the team come with the app. Their room is kept for them.
    .filter((place) => !/^(?:\/settings|Something off)/.test(place));

it.each([
  { on: "a desktop", width: 1200 },
  { on: "a phone", width: 390 },
])("paints the bar on $on where the app then has it", async ({ width }) => {
  // Before anything is known to wait, which is all the frame can say.
  vi.mocked(useRecord).mockReturnValue({ ...vi.mocked(useRecord)(), schemaLoaded: false });
  // One after the other: each stands at the top of the page.
  const inApp = async () => {
    using shown = await app();
    await page.viewport(width, 844);
    return places(shown.container);
  };
  const ready = await inApp();
  expect(ready.length).toBeGreaterThan(5);
  await using frame = await render(<Frame />);
  expect(places(frame.container)).toEqual(ready);
});

it("keeps an invite's secret for after signing in, and out of the address", async () => {
  const home = location.href;
  onTestFinished(() => {
    history.replaceState(null, "", home);
    sessionStorage.clear();
  });
  // Someone signed out opens the link. Sign-in was just tried, so the page stays put and can be looked at.
  sessionStorage.setItem("kipi:sent-back", "1");
  history.replaceState(null, "", "/join#the-secret");
  vi.mocked(useRecord).mockReturnValue({
    ...vi.mocked(useRecord)(),
    client: undefined,
    status: "signed-out",
  });
  await using screen = await render(<Shell>Join</Shell>);
  await expect
    .element(screen.getByRole("link", { name: "Sign in" }))
    .toHaveAttribute("href", "/sign-in?next=%2Fjoin");
  expect(sessionStorage.getItem("kipi:invite")).toBe("the-secret");
  expect(location.hash).toBe("");
});
