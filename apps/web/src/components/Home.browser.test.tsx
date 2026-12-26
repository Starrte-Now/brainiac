import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../styles.css";
import "../look.css";
import { render } from "../../test/render.tsx";
import type { AtHand } from "../shelves.ts";
import { Slips } from "./Home.tsx";

const hand = (noteId: string, label: string): AtHand => ({
  noteId,
  label,
  value: "8.0",
  copies: "8.0",
  said: "Used by 1 application",
});

it("starts a phone's cards at the first, though the scores come in after the deadline", async () => {
  await page.viewport(390, 844);
  const deadline = hand("c", "Next deadline");
  await using screen = await render(<Slips hands={[deadline]} />);
  const row = screen.getByRole("list", { name: "Ready to copy" });
  await expect.element(row).toBeVisible();
  await screen.rerender(<Slips hands={[hand("a", "IELTS"), hand("b", "CGPA"), deadline]} />);
  await expect.element(screen.getByText("CGPA")).toBeInTheDocument();
  expect(row.element().scrollWidth).toBeGreaterThan(row.element().clientWidth);
  expect(row.element().scrollLeft).toBe(0);
});
