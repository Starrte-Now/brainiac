import { useEffect, useEffectEvent } from "react";

/** A single key that does one thing on this screen, and nothing while someone types or a dialog is open. */
export function useKey(key: string, act: (() => void) | undefined) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (!act || event.key.toLowerCase() !== key || event.metaKey || event.ctrlKey || event.altKey) return;
    if (document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]')) return;
    if (
      event.target instanceof HTMLElement &&
      event.target.closest("input, textarea, select, [contenteditable]")
    )
      return;
    event.preventDefault();
    act();
  });
  useEffect(() => {
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);
}
