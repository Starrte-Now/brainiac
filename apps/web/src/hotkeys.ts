import { useEffect, useEffectEvent } from "react";

import { isShortcut } from "./keys.ts";
import { tourOpen } from "./onboarding.ts";

// The keys that work on every page. They press what is on the page already, found by how it is marked:
// `data-key` a control with a key of its own, `data-card` the thing that control decides, `data-line` a line of a
// list, `data-tabs` a row of tabs, `data-back` the way back up. A page gets the keys by marking its parts.

const inMain = <T extends HTMLElement>(selector: string) => [
  ...document.querySelectorAll<T>(`.main ${selector}`),
];
const seen = (element: HTMLElement) => element.getClientRects().length > 0 && !element.closest("[inert]");

/** The control a key means. With several cards on a page it's the one someone is in, and never a guess. */
function controlFor(key: string): HTMLElement | undefined {
  const all = inMain(`[data-key="${key}"]:not(:disabled)`).filter(seen);
  const card = document.activeElement?.closest("[data-card]");
  const meant = card ? all.filter((control) => card.contains(control)) : all;
  return meant.length === 1 ? meant[0] : undefined;
}

function trigger(control: HTMLElement | undefined): boolean {
  if (!control) return false;
  if (control.matches('input:not([type="file"]), textarea, select')) control.focus();
  else control.click();
  return true;
}

/** The next line of a list, or the one before. From nowhere it starts at the first one in sight. */
function step(by: 1 | -1): boolean {
  const rows = inMain("[data-line]").filter(seen);
  // With a note open beside the list, the list goes on from that note's line and opens each one it comes to.
  const beside = inMain("[data-beside]").length > 0;
  const from = beside ? rows.find((row) => row.hasAttribute("aria-current")) : document.activeElement;
  const at = from?.closest(".main") ? from : null;
  const top = document.querySelector(".bar")?.getBoundingClientRect().bottom ?? 0;
  const next = at
    ? by === 1
      ? rows.find((row) => at.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
      : rows.findLast((row) => {
          const where = at.compareDocumentPosition(row);
          return where & Node.DOCUMENT_POSITION_PRECEDING && !(where & Node.DOCUMENT_POSITION_CONTAINS);
        })
    : rows.find((row) => row.getBoundingClientRect().top >= top);
  if (!next) return rows.length > 0;
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: "nearest" });
  if (beside) {
    next.click();
  }
  return true;
}

/** The tab beside the one that's open. Links that leave the row's own pages aren't tabs. */
function turn(by: 1 | -1): boolean {
  const tabs = inMain("[data-tabs] a:not([data-away])");
  const next = tabs[tabs.findIndex((tab) => tab.hasAttribute("aria-current")) + by];
  next?.click();
  return next !== undefined;
}

/** Add is in the bar, for the pages with no way to add of their own. */
const barAdd = () => document.querySelector<HTMLElement>('.bar [data-key="a"]') ?? undefined;
const place = (n: number) => trigger([...document.querySelectorAll<HTMLElement>(".bar nav a")][n - 1]);

export function useHotkeys(open: { find: () => void; folders: () => void; help: () => void }) {
  const act = (key: string): boolean => {
    switch (key) {
      case "?":
        open.help();
        return true;
      case "/":
        open.find();
        return true;
      case "b":
        open.folders();
        return true;
      case "arrowright":
        return turn(1);
      case "arrowleft":
        return turn(-1);
      case "escape":
        // What opened last closes first: a note beside the page, before the page.
        return trigger(inMain("[data-back]").filter(seen).at(-1));
      default:
        return /^[1-4]$/.test(key)
          ? place(Number(key))
          : /^[aexy]$/.test(key)
            ? trigger(controlFor(key) ?? (key === "a" ? barAdd() : undefined))
            : false;
    }
  };
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (tourOpen()) return;
    const key = event.key.toLowerCase();
    // Out of an answer, so the keys work again. What was typed stays.
    if (key === "escape" && event.target instanceof HTMLElement && event.target.matches('[data-key="e"]'))
      return event.target.blur();
    if (!isShortcut(event)) return;
    const { dataset } = document.documentElement;
    const before = dataset["keys"];
    // Someone pressing a key goes through many in a row, so what it does is simply done (motion.css).
    dataset["keys"] = "";
    // Only moving along a list goes on while the key is held.
    const done = key === "j" ? step(1) : key === "k" ? step(-1) : !event.repeat && act(key);
    if (done) event.preventDefault();
    else if (before === undefined) delete dataset["keys"];
  });
  useEffect(() => {
    // Before anything on the page hears it: Esc in a dialog closes that first, and must not also leave the page.
    const pointed = () => delete document.documentElement.dataset["keys"];
    addEventListener("keydown", press, true);
    addEventListener("pointerdown", pointed, true);
    return () => {
      removeEventListener("keydown", press, true);
      removeEventListener("pointerdown", pointed, true);
    };
  }, []);
}
