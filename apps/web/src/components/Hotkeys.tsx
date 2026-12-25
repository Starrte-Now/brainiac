import { Dialog } from "@base-ui/react/dialog";
import { X } from "@phosphor-icons/react";

import { setKeysOn, useKeysOn } from "../keys.ts";
import { Switch } from "./Switch.tsx";

const GROUPS = [
  {
    title: "Go to",
    keys: [
      [["1"], "Needs you"],
      [["2"], "Data"],
      [["3"], "Files"],
      [["4"], "Diary"],
      [["b"], "Folders"],
      [["/"], "Find anything, or ⌘K"],
    ],
  },
  {
    title: "Move around",
    keys: [
      [["j", "k"], "Next or previous in a list"],
      [["↵"], "Open it"],
      [["←", "→"], "Previous or next tab, or file"],
      [["esc"], "Back, or close"],
    ],
  },
  {
    title: "Do",
    keys: [
      [["a"], "Add files"],
      [["e"], "Edit, answer or write"],
      [["y"], "Correct, accept or approve"],
      [["x"], "Reject"],
      [["s"], "Skip, or later"],
      [["n"], "Not sure, in review"],
      [["f"], "Apply the fix, in review"],
      [["u"], "Undo, in review"],
    ],
  },
] as const;

export function HotkeysHelp({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const on = useKeysOn();
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="palette-backdrop" />
        <Dialog.Popup className="dialog hotkeys">
          <header>
            <Dialog.Title>Keyboard shortcuts</Dialog.Title>
            <Dialog.Close className="ghost" aria-label="Close">
              <X size={20} />
            </Dialog.Close>
          </header>
          <div className="hotkeys-groups" data-off={!on || undefined}>
            {GROUPS.map(({ title, keys }) => (
              <section key={title}>
                <h3>{title}</h3>
                <dl>
                  {keys.map(([caps, what]) => (
                    <div key={what}>
                      <dt>
                        {caps.map((cap) => (
                          <kbd key={cap}>{cap}</kbd>
                        ))}
                      </dt>
                      <dd>{what}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
          <footer>
            <label htmlFor="hotkeys-on">
              Single-key shortcuts
              <small>⌘K works either way.</small>
            </label>
            <Switch id="hotkeys-on" checked={on} onCheckedChange={setKeysOn} />
          </footer>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
