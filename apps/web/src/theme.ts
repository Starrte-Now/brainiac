import { useSyncExternalStore } from "react";

/** `public/theme.js` reads the same key before the page paints, on the app and the account pages alike. */
const KEY = "kipi:theme";
export type Theme = "black" | "paper";

const listeners = new Set<() => void>();
const current = (): Theme => (document.documentElement.dataset["theme"] === "paper" ? "paper" : "black");

export function setTheme(theme: Theme) {
  if (theme === "paper") document.documentElement.dataset["theme"] = "paper";
  else delete document.documentElement.dataset["theme"];
  try {
    localStorage.setItem(KEY, theme);
  } catch {}
  for (const listener of listeners) listener();
}

export const useTheme = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    current,
    () => "black" as const,
  );
