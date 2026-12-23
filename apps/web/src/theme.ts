import { useSyncExternalStore } from "react";

/** `public/theme.js` reads the same key before the page paints, on the app and the account pages alike. */
const KEY = "kipi:theme";
export type Theme = "black" | "white";
/** What someone picked. Following the device is the choice nobody had to make. */
export type Choice = Theme | "device";

const listeners = new Set<() => void>();
const current = (): Theme => (document.documentElement.dataset["theme"] === "white" ? "white" : "black");

/** What a phone paints around the page. The same colours as `--bg` in styles.css. */
const GROUND = { black: "#000000", white: "#f6f1e6" } as const satisfies Record<Theme, string>;

const light = () => matchMedia("(prefers-color-scheme: light)");

function chosen(): Choice {
  try {
    const kept = localStorage.getItem(KEY);
    if (kept === "white" || kept === "black") return kept;
  } catch {}
  return "device";
}

function apply(theme: Theme) {
  if (theme === "white") document.documentElement.dataset["theme"] = "white";
  else delete document.documentElement.dataset["theme"];
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", GROUND[theme]);
  for (const listener of listeners) listener();
}

export function setTheme(choice: Choice) {
  try {
    if (choice === "device") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {}
  apply(choice === "device" ? (light().matches ? "white" : "black") : choice);
}

/** Follows the device while the person hasn't chosen a background here. */
export function followDevice() {
  const device = light();
  const changed = () => {
    if (chosen() === "device") apply(device.matches ? "white" : "black");
  };
  device.addEventListener("change", changed);
  return () => device.removeEventListener("change", changed);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useTheme = () => useSyncExternalStore(subscribe, current, () => "black" as const);
export const useChosenTheme = () => useSyncExternalStore(subscribe, chosen, () => "device" as const);
