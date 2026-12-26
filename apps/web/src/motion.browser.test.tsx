import { afterEach, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useRef, useState } from "react";

import "./styles.css";
import "./look.css";
import "./motion.css";
import { render } from "../test/render.tsx";
import { Pick } from "./components/Pick.tsx";
import { Unfold } from "./components/Unfold.tsx";
import { useGlide } from "./tabrow.ts";

afterEach(() => delete document.documentElement.dataset["keys"]);

const Page = () => (
  <main className="main">
    <section>
      <h1>Your data</h1>
      <p>What it says</p>
      <p>And more</p>
    </section>
  </main>
);
const waves = (container: Element) =>
  container.getAnimations({ subtree: true }).map((animation) => {
    const { delay = 0, duration = 0 } = animation.effect?.getComputedTiming() ?? {};
    return [Number(delay), Number(duration)];
  });

it("brings a page in as one wave, title first, all of it within a third of a second", async () => {
  await using screen = await render(<Page />);
  const steps = waves(screen.container);
  expect(steps.map(([delay]) => delay)).toEqual([0, 30, 55]);
  for (const [delay = 0, duration = 0] of steps) expect(delay + duration).toBeLessThanOrEqual(340);
});

it("moves nothing for the keyboard, and doesn't make up for it at the next click", async () => {
  document.documentElement.dataset["keys"] = "";
  await using screen = await render(<Page />);
  await expect.element(screen.getByText("And more")).toBeVisible();
  expect(waves(screen.container).every(([delay, duration]) => delay === 0 && duration === 0)).toBe(true);
});

function Tabs() {
  const [open, setOpen] = useState("Kind");
  const row = useRef<HTMLDivElement>(null);
  useGlide(row, "test", open);
  return (
    <div ref={row} className="gather">
      {["Kind", "Month"].map((name) => (
        <button key={name} type="button" aria-pressed={open === name} onClick={() => setOpen(name)}>
          {name}
        </button>
      ))}
    </div>
  );
}
const glides = (container: Element) =>
  container
    .getAnimations({ subtree: true })
    .filter(({ effect }) => effect instanceof KeyframeEffect && effect.pseudoElement === "::before");

it("carries the pill from one tab to the next, and only for a hand", async () => {
  await using screen = await render(<Tabs />);
  await screen.getByRole("button", { name: "Month" }).click();
  await expect.poll(() => glides(screen.container).length).toBe(1);
  await expect.poll(() => glides(screen.container).length).toBe(0);
  document.documentElement.dataset["keys"] = "";
  screen
    .getByRole("button", { name: "Kind" })
    .element()
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await expect.element(screen.getByRole("button", { name: "Kind" })).toHaveAttribute("aria-pressed", "true");
  expect(glides(screen.container)).toEqual([]);
});

it("puts what is closing out of reach at once, and then away", async () => {
  await using screen = await render(
    <Unfold open>
      <button type="button">Accept</button>
    </Unfold>,
  );
  await expect.element(screen.getByRole("button", { name: "Accept" })).toBeVisible();
  const panel = screen.container.querySelector(".unfold");
  await screen.rerender(
    <Unfold open={false}>
      <button type="button">Accept</button>
    </Unfold>,
  );
  expect(panel?.hasAttribute("inert")).toBe(true);
  await expect.poll(() => screen.container.querySelector(".unfold")).toBeNull();
});

it("says what a picker is for until something is picked", async () => {
  const options = [{ value: "cv", label: "CV" }];
  await using screen = await render(<Pick label="Kind" value="" empty="They are…" options={options} />);
  await expect.element(screen.getByText("They are…")).toBeVisible();
  await userEvent.click(page.getByRole("combobox", { name: "Kind" }));
  await expect.element(page.getByRole("option", { name: "CV" })).toBeVisible();
});
