import { useEffect, useRef } from "react";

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
