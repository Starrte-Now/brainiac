import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../styles.css";
import "../look.css";
import { render } from "../../test/render.tsx";
import { Bar } from "./Bar.tsx";

it("fills as far as the work has come, and says so", async () => {
  await using screen = await render(<Bar value={1} max={4} label="Files sent" />);
  const bar = screen.getByRole("progressbar", { name: "Files sent" });
  await expect.element(bar).toHaveAttribute("aria-valuenow", "1");
  const track = page.elementLocator(bar.element().firstElementChild ?? bar.element());
  const filled = track.element().firstElementChild?.getBoundingClientRect().width ?? 0;
  expect(track.element().getBoundingClientRect().height).toBe(4);
  expect(filled / track.element().getBoundingClientRect().width).toBeCloseTo(0.25);
});
