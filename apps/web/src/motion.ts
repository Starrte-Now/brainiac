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
