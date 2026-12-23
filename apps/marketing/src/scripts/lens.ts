// The divider between what you see and what Claude sees. It opens as you scroll to it, then it's yours to drag.
import { easeInOut, inputAt, lerp, one, progress } from "./math.ts";

export function startLens(still: boolean, changed: () => void): { readonly onScroll: () => void } {
  const lens = one(".lens");
  const range = inputAt("input", lens);
  const rest = matchMedia("(min-width: 821px)").matches ? 38 : 43;
  let held = still;

  const set = (percent: number) => {
    lens.style.setProperty("--x", `${percent}%`);
    range.value = String(percent);
  };
  if (still) set(rest);

  range.addEventListener("input", () => {
    held = true;
    set(range.valueAsNumber);
    changed();
  });
  const drag = (event: PointerEvent) => {
    const box = lens.getBoundingClientRect();
    held = true;
    set(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
    changed();
  };
  // touch-action: pan-y leaves vertical moves to the page, so only a sideways drag ever gets here on a phone.
  lens.addEventListener("pointerdown", (event) => {
    lens.setPointerCapture(event.pointerId);
    if (event.pointerType === "mouse") drag(event);
  });
  lens.addEventListener("pointermove", (event) => {
    if (lens.hasPointerCapture(event.pointerId)) drag(event);
  });

  return {
    onScroll: () => {
      if (held) return;
      const { top } = lens.getBoundingClientRect();
      set(lerp(100, rest, easeInOut(progress(top, innerHeight * 0.52, innerHeight * 0.2))));
    },
  };
}
