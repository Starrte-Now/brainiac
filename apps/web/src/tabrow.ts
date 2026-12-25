import { useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

import { calm, keyed, PILL } from "./motion.ts";

/** A row of links that scrolls sideways on a phone, kept so the page someone is on is in sight. */
export function useCurrentInView(...on: ReadonlyArray<unknown>) {
  const row = useRef<HTMLElement>(null);
  const key = on.join(" ");
  const shown = useRef<string>(undefined);
  useEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    const current = row.current?.querySelector<HTMLElement>("[aria-current]");
    if (!row.current || !current) return;
    const at = current.getBoundingClientRect();
    const within = row.current.getBoundingClientRect();
    // Only the row moves, never the page under it.
    row.current.scrollLeft += at.left + at.width / 2 - (within.left + within.width / 2);
  }, [key]);
  return row;
}

interface Place {
  readonly x: number;
  readonly y: number;
  /** When its row left the page, if it has. */
  readonly left?: number;
  /** How far the pill came to get here, and when it set out. */
  readonly came?: { readonly x: number; readonly y: number; readonly at: number };
}
const places = new Map<string, Place>();
/** Pages that share a row of tabs each draw their own, so one that comes back this soon is the same row. */
const SAME_MS = 1000;

/** The pill under a row's open tab (motion.css) comes from the tab that was open before, on this page or the last. */
export function useGlide(row: RefObject<HTMLElement | null>, name: string, key: string) {
  const shown = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (shown.current === key) return;
    shown.current = key;
    const tab = row.current?.querySelector<HTMLElement>('[aria-current], [aria-pressed="true"]');
    const from = places.get(name);
    if (!tab) return void places.delete(name);
    const box = tab.getBoundingClientRect();
    const to = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    places.set(name, to);
    if (box.width === 0 || !from || calm() || keyed()) return;
    const now = performance.now();
    if (from.left !== undefined && now - from.left > SAME_MS) return;
    const moved = { x: from.x - to.x, y: from.y - to.y, at: now };
    // The row of the page being left hears of the press first. The next page's row takes the pill on from there.
    const came = Math.abs(moved.x) < 1 ? from.came : moved;
    // The page scrolled between the two: the row moved, not the pill.
    if (!came || now - came.at > PILL.duration || Math.abs(came.y) > box.height * 3) return;
    places.set(name, { ...to, came });
    const glide = tab.animate([{ translate: `${came.x}px ${came.y}px` }, { translate: "0 0" }], {
      ...PILL,
      pseudoElement: "::before",
    });
    glide.currentTime = now - came.at;
  }, [row, name, key]);
  useEffect(
    () => () => {
      const last = places.get(name);
      if (last) places.set(name, { ...last, left: performance.now() });
    },
    [name],
  );
}
