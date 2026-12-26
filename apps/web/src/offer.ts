import { useEffect, useState, useSyncExternalStore } from "react";

import { ask } from "./ask.ts";
import { activityOf, jsonObject } from "./decode.ts";
import { useLoad } from "./load.ts";
import { remembered, useRecord } from "./record.ts";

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

/**
 * Whether an AI has read the record, and whether any is allowed to. Asked again when someone comes back from connecting
 * one, and undefined until known.
 */
export function useAi(): { readonly connected: boolean; readonly allowed?: boolean } | undefined {
  const { status, client } = useRecord();
  const [request, again] = useState(0);
  const online = status === "live";
  const activity = useLoad(
    online ? `${request}:${client?.state.cursor}` : undefined,
    async (signal) => {
      const answer = await ask("/api/onboarding", { signal }, activityOf);
      return answer.kind === "ok" ? answer.value : undefined;
    },
    online ? "activity" : undefined,
  );
  useEffect(() => {
    if (!online) return;
    const refresh = () => again((n) => n + 1);
    addEventListener("focus", refresh);
    return () => removeEventListener("focus", refresh);
  }, [online]);
  return activity;
}
