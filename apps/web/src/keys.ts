import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

/** Single keys get in the way of speech input and some hands, so they can be turned off (WCAG 2.1.4). ⌘K stays. */
const OFF = "kipi:keys-off";
const listeners = new Set<() => void>();

function keysOn(): boolean {
  try {
    return localStorage.getItem(OFF) === null;
  } catch {
    return true;
  }
}

export function setKeysOn(on: boolean) {
  try {
    if (on) localStorage.removeItem(OFF);
    else localStorage.setItem(OFF, "1");
  } catch {}
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", listener);
  };
};

export const useKeysOn = () => useSyncExternalStore(subscribe, keysOn, () => true);

const TYPED_IN =
  'input:not([type="checkbox"], [type="radio"], [type="file"]), textarea, select, [contenteditable], [role="grid"], [role="tree"]';

/** Whether a key pressed now is the page's to act on: not typed into something, and no dialog is in front. */
export function isShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey)
    return false;
  if (!keysOn() || document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]'))
    return false;
  return !(event.target instanceof HTMLElement && event.target.closest(TYPED_IN));
}

/** A single key that does one thing on this screen, and nothing while someone types or a dialog is open. */
export function useKey(key: string, act: (() => void) | undefined) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    // Held down, a key would answer one thing after another.
    if (!act || event.repeat || event.key.toLowerCase() !== key || !isShortcut(event)) return;
    event.preventDefault();
    act();
  });
  useEffect(() => {
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);
}
