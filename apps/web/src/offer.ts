import { useSyncExternalStore } from "react";

import { jsonObject } from "./decode.ts";
import { remembered } from "./record.ts";

/** Whether the person put off connecting an AI, on this device. Each account here answers for itself. */
const keyOf = () => `kipi:onboarding:${remembered() ?? ""}`;
/** Whose offer was put off on this visit, for a browser that keeps nothing. */
const off = new Set<string>();
const listeners = new Set<() => void>();

function isPutOff(): boolean {
  if (off.has(keyOf())) return true;
  try {
    return jsonObject(JSON.parse(localStorage.getItem(keyOf()) ?? "{}"))?.["hidden"] === true;
  } catch {
    return false;
  }
}

export function putOff() {
  off.add(keyOf());
  try {
    localStorage.setItem(keyOf(), JSON.stringify({ hidden: true }));
  } catch {}
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const usePutOff = () => useSyncExternalStore(subscribe, isPutOff, () => true);
