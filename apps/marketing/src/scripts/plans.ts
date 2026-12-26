// The two plans, drawn as notes. Dots fill each card from the ground up as you scroll to it: Free stops at its 300th.
import { easeInOut, one, progress } from "./math.ts";

export function startPlans(still: boolean): { readonly onScroll: () => void } {
  const fields = [...one(".plans").querySelectorAll<HTMLElement>(".field")];
  return {
    onScroll: () => {
      if (still) return;
      const seen = fields.map((el) => el.getBoundingClientRect());
      for (const [i, el] of fields.entries()) {
        const { bottom = 0, height = 0 } = seen[i] ?? {};
        if (bottom < 0 || bottom - height > innerHeight * 1.2) continue;
        const full = easeInOut(progress(bottom, innerHeight * 1.1, innerHeight * 0.8));
        el.style.setProperty("--full", String(full));
      }
    },
  };
}
