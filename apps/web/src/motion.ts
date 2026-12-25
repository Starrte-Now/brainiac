export const PHONE = "(max-width: 760px)";
const EASE = [0.23, 1, 0.32, 1] as const;
export const BASE = { duration: 0.16, ease: EASE };
export const SPRING = { type: "spring", stiffness: 420, damping: 26, mass: 0.8 } as const;
export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export const LIST = { duration: 160, easing: `cubic-bezier(${EASE.join(", ")})` };
export const GLIDE = { type: "spring", stiffness: 260, damping: 32, mass: 1 } as const;
/** The panel beside the list, coming in from the edge it sits at. */
export const PANEL = { duration: 0.24, ease: EASE };
/** A page on its way to a pile. A curve, not a spring: a dozen may be travelling, and none should wobble. */
export const FLIGHT = { duration: 0.44, ease: EASE };
/** What a press opens where it stands, and what is under it moving down. */
export const UNFOLD = { duration: 0.26, ease: EASE };
/** The pill under a tab, on its way from the one before. */
export const PILL = { duration: 260, easing: LIST.easing };
/** Whether the last thing done was done by key. That is done many times in a row, so nothing moves for it. */
export const keyed = () => document.documentElement.dataset["keys"] !== undefined;
/** A word that turns into another where it stands: "Saving…" to "Saved". */
export const WORDS = { duration: 260, ease: LIST.easing };

/** Longer than anything that plays as a page comes in, so nothing is caught halfway when it's over. */
const STILL_MS = 1200;
let stillness: ReturnType<typeof setTimeout> | undefined;
/** What comes into `main` now takes the place of its own skeleton, so it's simply there (`data-still`, motion.css). */
export function still(main: HTMLElement | null) {
  if (!main) return;
  clearTimeout(stillness);
  main.dataset["still"] = "";
  stillness = setTimeout(() => delete main.dataset["still"], STILL_MS);
}
