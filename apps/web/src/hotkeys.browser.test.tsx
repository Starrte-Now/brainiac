import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../test/render.tsx";
import { useHotkeys } from "./hotkeys.ts";

const quiet = { find: vi.fn(), folders: vi.fn(), help: vi.fn() };

function Cards({
  of,
  onDecide,
}: {
  readonly of: ReadonlyArray<string>;
  readonly onDecide: (said: string) => void;
}) {
  useHotkeys(quiet);
  return (
    <main className="main">
      {of.map((name) => (
        <div key={name} data-card>
          <button type="button" data-line>
            {name}
          </button>
          <button type="button" data-key="y" onClick={() => onDecide(`accept ${name}`)}>
            Accept
          </button>
          <button type="button" data-key="x" onClick={() => onDecide(`reject ${name}`)}>
            Reject
          </button>
        </div>
      ))}
      <input aria-label="Note" />
    </main>
  );
}

it("decides the only card there is, once for each press", async () => {
  const onDecide = vi.fn();
  await using _screen = await render(<Cards of={["one"]} onDecide={onDecide} />);
  await userEvent.keyboard("y");
  dispatchEvent(new KeyboardEvent("keydown", { key: "y", repeat: true }));
  expect(onDecide.mock.calls).toEqual([["accept one"]]);
});

it("never guesses between cards: it's the one someone moved to", async () => {
  const onDecide = vi.fn();
  await using screen = await render(<Cards of={["one", "two"]} onDecide={onDecide} />);
  await userEvent.keyboard("y");
  await userEvent.keyboard("x");
  expect(onDecide).not.toHaveBeenCalled();
  await userEvent.keyboard("jj");
  await expect.element(screen.getByRole("button", { name: "two" })).toHaveFocus();
  await userEvent.keyboard("x");
  expect(onDecide.mock.calls).toEqual([["reject two"]]);
});

it("leaves a key alone while someone types", async () => {
  const onDecide = vi.fn();
  await using screen = await render(<Cards of={["one"]} onDecide={onDecide} />);
  await userEvent.click(screen.getByRole("textbox", { name: "Note" }));
  await userEvent.keyboard("y?/b");
  await expect.element(screen.getByRole("textbox", { name: "Note" })).toHaveValue("y?/b");
  expect(onDecide).not.toHaveBeenCalled();
  expect(quiet.help).not.toHaveBeenCalled();
});
