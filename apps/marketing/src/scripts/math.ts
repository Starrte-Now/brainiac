export const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

/** How far `value` has come from `from` to `to`, kept between 0 and 1. Works in either direction. */
export const progress = (value: number, from: number, to: number) =>
  Math.min(1, Math.max(0, (value - from) / (to - from)));

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOut = (t: number) => 1 - (1 - t) ** 3;

export function one(selector: string, root: ParentNode = document): HTMLElement {
  const found = root.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`The page has no ${selector}`);
  return found;
}

export function inputAt(selector: string, root: ParentNode = document): HTMLInputElement {
  const found = one(selector, root);
  if (!(found instanceof HTMLInputElement)) throw new Error(`${selector} is not an input`);
  return found;
}
