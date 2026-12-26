import { overview, parseNote } from "@kipi/core";
import type { QuestionNote } from "@kipi/core";
import { beforeEach, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import type { Ai } from "../offer.ts";
import { Brief } from "./Brief.tsx";
import "../styles.css";
import "../look.css";
import "../motion.css";

const NOW = Date.UTC(2026, 11, 26, 9);
const idOf = (n: number) => `01M6AF${String(n).padStart(20, "0")}`;
const notes: ReadonlyArray<QuestionNote> = [
  ["Project", "Harbour"],
  ["Project", "Kettle"],
  ["Project", "Moss"],
  ["Role", "Brightwork"],
  ["Paper", "Tides"],
  ["Paper", "Currents"],
].map(([type, title], n) => ({
  id: idOf(n),
  path: `facts/${title}.md`,
  rev: 1,
  class: "normal",
  data: parseNote(`---\nid: ${idOf(n)}\ntype: ${type}\ntitle: ${title}\n---\n`).data,
}));
const { items } = overview(notes, null, NOW);
const ui = (ai: Ai) => <Brief items={items} notes={notes} now={NOW} ai={ai} />;
const uses = (...ids: ReadonlyArray<string>): Ai => ({
  connected: true,
  used: { by: ["claude.ai"], notes: ids.map((id) => ({ id, times: 3 })) },
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("kipi:shown-dots", "1");
});

const middle = (target: Element) => {
  const { top, bottom } = target.getBoundingClientRect();
  return (top + bottom) / 2;
};

/** A finger that lands on the disc, slides to the middle of each target in turn, and stays down. */
function finger(disc: Element) {
  const fire = (type: string, y: number) =>
    disc.dispatchEvent(
      new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, clientX: 60, clientY: y }),
    );
  // A made-up pointer can't be captured.
  Object.defineProperty(disc, "setPointerCapture", { value: () => undefined });
  return {
    down: () => fire("pointerdown", middle(disc)),
    to: (target: Element) => fire("pointermove", middle(target)),
    up: (target: Element) => {
      fire("pointerup", middle(target));
      // As a browser does after any press.
      disc.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    },
    cancel: () => fire("pointercancel", 0),
  };
}

it("opens a name at a press, and marks the ones an AI used", async () => {
  await page.viewport(390, 844);
  await using screen = await render(ui(uses(idOf(0))));
  await expect.element(screen.getByText("Claude used 1 of your 6 notes this week")).toBeVisible();
  const harbour = screen.getByRole("link", { name: "Harbour" });
  await expect.element(harbour).toHaveAttribute("data-used");
  await expect.element(screen.getByRole("link", { name: "Kettle" })).not.toHaveAttribute("data-used");
  await harbour.click();
  await expect.poll(() => screen.router.state.location.pathname).toBe(`/n/${idOf(0)}`);
});

it("opens the kinds under a finger that holds the disc, and goes to the one it lets go on", async () => {
  await page.viewport(390, 844);
  await using screen = await render(ui(uses(idOf(0), idOf(4))));
  const map = screen.getByRole("button", { name: /^Your notes/ });
  const touch = finger(map.element());
  await expect.element(screen.getByText("Hold the circle to go to a kind")).toBeVisible();
  touch.down();
  await expect.element(screen.getByText("Slide down to a kind")).toBeVisible();
  const papers = screen.getByRole("link", { name: "Papers 2" });
  touch.to(papers.element());
  await expect.element(papers).toHaveAttribute("data-picked");
  await expect.element(screen.getByText("Claude used 1 of these 2 this week")).toBeVisible();
  expect(map.element().querySelectorAll("[data-dim]:not([d=''])")).toHaveLength(2);
  touch.up(papers.element());
  await expect.poll(() => screen.router.state.location.hash).toBe("Paper");
  await expect.element(map).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("Hold the circle to go to a kind")).not.toBeInTheDocument();
});

it("goes nowhere when the finger slides back or is taken away", async () => {
  await page.viewport(390, 844);
  await using screen = await render(ui(uses()));
  const map = screen.getByRole("button", { name: /^Your notes/ });
  const touch = finger(map.element());
  const papers = screen.getByRole("link", { name: "Papers 2" });
  touch.down();
  await expect.element(papers).toBeVisible();
  touch.to(papers.element());
  touch.to(map.element());
  touch.up(map.element());
  await expect.element(papers).not.toBeInTheDocument();
  touch.down();
  await expect.element(papers).toBeVisible();
  touch.to(papers.element());
  touch.cancel();
  await expect.element(papers).not.toBeInTheDocument();
  expect(screen.router.state.location.hash).toBe("");
});

it("opens the kinds at a tap or a key, to press, and closes at a press outside", async () => {
  await page.viewport(390, 844);
  await using screen = await render(ui(uses()));
  const map = screen.getByRole("button", { name: /^Your notes/ });
  const papers = screen.getByRole("link", { name: "Papers 2" });
  await map.click();
  await expect.element(papers).toBeVisible();
  await screen.getByText(/^6 notes/).click();
  await expect.element(papers).not.toBeInTheDocument();
  map.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(map).toHaveAttribute("aria-expanded", "true");
  await userEvent.keyboard("{Escape}");
  await expect.element(map).toHaveAttribute("aria-expanded", "false");
  await map.click();
  await papers.click();
  await expect.poll(() => screen.router.state.location.hash).toBe("Paper");
});

it("keeps every kind within reach on a small phone", async () => {
  await page.viewport(320, 568);
  const many = Array.from({ length: 16 }, (_, n) => ({
    id: idOf(n),
    path: `facts/${n}.md`,
    rev: 1,
    class: "normal" as const,
    data: parseNote(`---\nid: ${idOf(n)}\ntype: Kind${n}\ntitle: One\n---\n`).data,
  }));
  await using screen = await render(
    <Brief items={overview(many, null, NOW).items} notes={many} now={NOW} ai={uses()} />,
  );
  await screen.getByRole("button", { name: /^Your notes/ }).click();
  await expect.element(screen.getByRole("navigation")).toBeVisible();
  const rows = [...screen.getByRole("navigation").element().querySelectorAll("a")];
  expect(rows).toHaveLength(16);
  const foot = screen.getByRole("navigation").element().getBoundingClientRect().bottom;
  for (const row of rows) expect(row.getBoundingClientRect().bottom).toBeLessThanOrEqual(foot);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
});

it("claims nothing of an AI until it is known", async () => {
  await using screen = await render(ui(undefined));
  await expect.element(screen.getByText("6 notes in your record")).toBeVisible();
  await screen.rerender(ui({ connected: false }));
  await expect.element(screen.getByText("6 notes. The ones your AI uses will light up.")).toBeVisible();
});

it("shows once how the disc is held, and goes nowhere", async () => {
  localStorage.clear();
  await page.viewport(390, 844);
  await using screen = await render(ui(uses(idOf(0))));
  await expect.element(screen.getByText("Hold, slide, then let go")).toBeVisible();
  await expect
    .poll(() => screen.container.querySelector("[data-picked]")?.textContent, { timeout: 6000 })
    .toBe("Projects 3");
  // No one can press or hear what only shows.
  expect(screen.container.querySelector(".brief-kinds")).toHaveProperty("inert", true);
  await expect.poll(() => screen.container.querySelector(".brief-finger"), { timeout: 6000 }).toBeNull();
  expect(screen.container.querySelector(".brief-kinds")).toBeNull();
  expect(screen.router.state.location.hash).toBe("");
  expect(localStorage.getItem("kipi:shown-dots")).toBe("1");
});

it("stops showing at the first press, which lands", async () => {
  localStorage.clear();
  await page.viewport(390, 844);
  await using screen = await render(ui(uses(idOf(0))));
  await expect.poll(() => screen.container.querySelector(".brief-kinds"), { timeout: 6000 }).not.toBeNull();
  await screen.getByRole("link", { name: "Harbour" }).click({ force: true });
  await expect.poll(() => screen.router.state.location.pathname).toBe(`/n/${idOf(0)}`);
  await expect.poll(() => screen.container.querySelector(".brief-finger, .brief-kinds")).toBeNull();
});

it("keeps the page its size while it is pressed", async () => {
  await page.viewport(390, 844);
  await using screen = await render(<section className="overview home">{ui(uses())}</section>);
  const home = screen.container.querySelector(".home");
  const map = screen.getByRole("button", { name: /^Your notes/ });
  const stays = async () => {
    await expect.poll(() => home?.matches(":active")).toBe(true);
    expect(home && getComputedStyle(home).scale).toBe("none");
    expect(home?.getAnimations()).toEqual([]);
  };
  await Promise.all([map.click({ delay: 800 }), stays()]);
});
