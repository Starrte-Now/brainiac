import { overview, parseNote } from "@kipi/core";
import type { QuestionNote } from "@kipi/core";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render.tsx";
import type { Ai } from "../offer.ts";
import { Brief } from "./Brief.tsx";
import "../styles.css";
import "../look.css";
import "../motion.css";

const NOW = Date.UTC(2026, 11, 26, 9);
const idOf = (n: number) => `01M6AF${String(n).padStart(20, "0")}`;
const notes: ReadonlyArray<QuestionNote> = ["Harbour", "Tidepool", "Moss", "Kettle"].map((title, n) => ({
  id: idOf(n),
  path: `facts/projects/${title}.md`,
  rev: 1,
  class: "normal",
  data: parseNote(`---\nid: ${idOf(n)}\ntype: Project\ntitle: ${title}\n---\n`).data,
}));
const { items } = overview(notes, null, NOW);
const ui = (ai: Ai) => <Brief items={items} notes={notes} now={NOW} ai={ai} />;
const uses = (...ids: ReadonlyArray<string>): Ai => ({
  connected: true,
  used: { by: ["claude.ai"], notes: ids.map((id) => ({ id, times: 3 })) },
});

it("lights a phrase's dots at a press, says what it is, and opens it at the next", async () => {
  await page.viewport(390, 844);
  await using screen = await render(ui(uses(idOf(0))));
  await expect.element(screen.getByText("Claude used 1 of your 4 notes this week")).toBeVisible();
  const harbour = screen.getByRole("link", { name: "Harbour" });
  await expect.element(harbour).toHaveAttribute("data-used");
  await harbour.click();
  const slip = screen.getByRole("complementary");
  await expect.element(slip.getByText("Project, used 3 times this week")).toBeVisible();
  await expect.element(harbour).toHaveAttribute("data-chosen");
  expect(screen.router.state.location.pathname).toBe("/");
  await screen.getByText(/^Your projects include/).click({ position: { x: 4, y: 8 } });
  await expect.element(slip).not.toBeInTheDocument();
  await harbour.click();
  await harbour.click();
  await expect.poll(() => screen.router.state.location.pathname).toBe(`/n/${idOf(0)}`);
});

it("goes straight to a note from the keyboard", async () => {
  await using screen = await render(ui(uses()));
  screen.getByRole("link", { name: "Kettle" }).element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => screen.router.state.location.pathname).toBe(`/n/${idOf(3)}`);
});

it("opens the disc, reads the dot under a finger, and closes at a press outside", async () => {
  await page.viewport(390, 844);
  await using screen = await render(ui(uses()));
  const map = screen.getByRole("button", { name: /^Your notes/ });
  await map.click();
  await expect.element(map).toHaveAttribute("aria-expanded", "true");
  const width = () => map.element().getBoundingClientRect().width;
  await expect.poll(width).toBe(300);
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await expect.element(screen.getByRole("complementary")).not.toBeInTheDocument();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(screen.getByRole("complementary").getByRole("strong")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(map).toHaveAttribute("aria-expanded", "false");
  await expect.poll(width).toBeCloseTo(120);
});

it("claims nothing of an AI until it is known", async () => {
  await using screen = await render(ui(undefined));
  await expect.element(screen.getByText("4 notes in your record")).toBeVisible();
  await screen.rerender(ui({ connected: false }));
  await expect.element(screen.getByText("4 notes. The ones your AI uses will light up.")).toBeVisible();
});
