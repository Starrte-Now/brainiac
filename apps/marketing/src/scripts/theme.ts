// The white background. The page's head applies the choice, or the device's own setting, before the first paint.
import { one } from "./math.ts";

export const KEY = "kipi:theme";

export function startTheme(still: boolean) {
  const root = document.documentElement;
  const button = one(".theme");
  const color = one('meta[name="theme-color"]');
  const label = () => {
    const white = root.dataset["theme"] === "white";
    button.setAttribute("aria-label", white ? "Use the black background" : "Use the white background");
    color.setAttribute("content", white ? "#ffffff" : "#000000");
  };
  const set = (white: boolean) => {
    if (white) root.dataset["theme"] = "white";
    else delete root.dataset["theme"];
    label();
  };
  button.addEventListener("click", () => {
    const white = root.dataset["theme"] !== "white";
    try {
      localStorage.setItem(KEY, white ? "white" : "black");
    } catch {}
    if (still || !("startViewTransition" in document)) set(white);
    else document.startViewTransition(() => set(white));
  });
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", ({ matches }) => {
    try {
      if (localStorage.getItem(KEY)) return;
    } catch {}
    set(matches);
  });
  label();
}
