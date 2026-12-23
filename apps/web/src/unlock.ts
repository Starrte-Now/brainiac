import { useSyncExternalStore } from "react";

import { passkey } from "./auth.ts";

/** A check opens private files for ten minutes (packages/base). A little less here, so a page never counts on more. */
const OPEN_MS = 9.5 * 60_000;

let until = 0;
const listeners = new Set<() => void>();

const changed = () => {
  for (const listener of listeners) listener();
};

/** Asks for the passkey once for every private file. Throws what to tell the person when it didn't open them. */
export async function unlock(): Promise<void> {
  const checked = await passkey();
  if (checked !== true) throw new Error(checked || "No passkey answered.");
  until = Date.now() + OPEN_MS;
  changed();
  setTimeout(changed, OPEN_MS + 100);
}

export const useUnlocked = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => Date.now() < until,
    () => false,
  );
