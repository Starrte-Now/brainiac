import { useSyncExternalStore } from "react";

/** `public/theme.js` reads the same key before the page paints, on the app and the account pages alike. */
const KEY = "kipi:theme";
export type Theme = "black" | "white";

const listeners = new Set<() => void>();
const current = (): Theme => (document.documentElement.dataset["theme"] === "white" ? "white" : "black");

function apply(theme: Theme) {
  if (theme === "white") document.documentElement.dataset["theme"] = "white";
  else delete document.documentElement.dataset["theme"];
  for (const listener of listeners) listener();
}

export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {}
  apply(theme);
}

/** Follows the device while the person hasn't chosen a background here. */
export function followDevice() {
  const light = matchMedia("(prefers-color-scheme: light)");
  const changed = () => {
    try {
      if (localStorage.getItem(KEY)) return;
    } catch {}
    apply(light.matches ? "white" : "black");
  };
  light.addEventListener("change", changed);
  return () => light.removeEventListener("change", changed);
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
