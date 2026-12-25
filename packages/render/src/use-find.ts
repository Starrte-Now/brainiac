import { foldText, placesIn } from "@kipi/core";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { RefObject } from "react";

import { rangesIn } from "./find.ts";
import type { Find } from "./find.ts";
import "./find.css";

export type { Find } from "./find.ts";

/** A file read a page at a time, most of whose pages aren't on the screen. */
export interface Paged {
  readonly pages: number;
  readonly textOf: (page: number) => Promise<string>;
}

interface Place {
  readonly page: number;
  /** Which of the places on that page. */
  readonly nth: number;
  readonly said: string;
}

const TYPING_MS = 120;
const PLACES_MAX = 5_000;
const TEXT_MAX = 8 * 1024 * 1024;

const read = new WeakMap<Paged, Map<number, Promise<{ readonly text: string }>>>();

/** A page's text, read once. A page that can't be read has none, and the others are still searched. */
function pageOf(paged: Paged, page: number) {
  const pages = read.get(paged) ?? new Map<number, Promise<{ readonly text: string }>>();
  read.set(paged, pages);
  const known = pages.get(page) ?? paged.textOf(page).then(foldText, () => ({ text: "" }));
  pages.set(page, known);
  return known;
}

/** One for the whole page, which every file on it lights its own places in. Older browsers only scroll to them. */
function light(name: string): Highlight | undefined {
  if (!("highlights" in CSS)) return undefined;
  const lit = CSS.highlights.get(name) ?? new Highlight();
  CSS.highlights.set(name, lit);
  return lit;
}

/** What an element scrolls in. */
export function scrollerOf(element: Element): Element {
  const framed = element.closest("[data-follow-mark]");
  if (framed) return framed;
  for (let above = element.parentElement; above; above = above.parentElement)
    if (/auto|scroll/.test(getComputedStyle(above).overflowY)) return above;
  return document.documentElement;
}

/** Where a scroller shows on the screen, which can end before it does. */
function viewOf(scroller: Element) {
  const { top, left, bottom } = scroller.getBoundingClientRect();
  const whole = scroller === document.documentElement;
  const from = whole ? 0 : Math.max(0, top);
  return {
    top: from,
    height: Math.max(80, (whole ? innerHeight : Math.min(innerHeight, bottom)) - from),
    left: whole ? 0 : left,
    width: scroller.clientWidth,
  };
}

/** Moves only what the file is read in, never the whole screen, and only when the place isn't in view already. */
function reveal(range: Range, scroller: Element) {
  const line = range.getBoundingClientRect();
  const view = viewOf(scroller);
  const beside = line.left < view.left || line.right > view.left + view.width;
  const above = line.top < view.top + 24 || line.bottom > view.top + view.height - 24;
  scroller.scrollBy({
    top: above ? line.top + line.height / 2 - (view.top + view.height * 0.4) : 0,
    left: beside ? line.left - view.left - 24 : 0,
  });
}

/** Brings a page to the top of what it's read in. */
export function goToPage(root: Element, page: number) {
  const sheet = root.querySelector(`[data-page="${page}"]`);
  if (!sheet) return;
  const scroller = scrollerOf(root);
  scroller.scrollBy({ top: sheet.getBoundingClientRect().top - viewOf(scroller).top });
}

/**
 * Lights what is looked for in a file, and scrolls to it. `mark` is one value in every way a page could print it: lit
 * only where the file has it exactly once, since a score of 8.0 can be on several lines, and pointing at the wrong one
 * is worse than pointing at none.
 */
export function useFind({
  root,
  paged,
  only,
  find,
  mark,
}: {
  readonly root: RefObject<Element | null>;
  /** Left out for a file that is on the screen whole. `null` while it opens. */
  readonly paged?: Paged | null | undefined;
  /** The one page shown, where a note cites it. */
  readonly only?: number | undefined;
  readonly find?: Find | undefined;
  readonly mark?: ReadonlyArray<string> | undefined;
}) {
  const query = find?.query.trim() ?? "";
  // One text, as a new list each time would light the same place again.
  const forms = (mark ?? []).join("\n");
  const [places, setPlaces] = useState<ReadonlyArray<Place>>([]);
  const [marked, setMarked] = useState<Place>();
  const found = useEffectEvent((places: ReadonlyArray<Pick<Place, "page">>) => {
    const from = find?.page;
    const first = from === undefined ? 0 : places.findIndex(({ page }) => page + 1 >= from);
    find?.onFound(places.length, Math.max(0, first));
  });

  useEffect(() => {
    if (!paged) return;
    const over = new AbortController();
    const timer = setTimeout(
      () => {
        void (async () => {
          const all: Array<Place> = [];
          let length = 0;
          for (let page = 0; query !== "" && page < paged.pages && all.length < PLACES_MAX; page++) {
            const folded = await pageOf(paged, page);
            if (over.signal.aborted) return;
            length += folded.text.length;
            if (length > TEXT_MAX) break;
            all.push(...placesIn(folded, query).map((_, nth) => ({ page, nth, said: query })));
          }
          setPlaces(all);
          found(all);
        })();
      },
      query === "" ? 0 : TYPING_MS,
    );
    return () => {
      over.abort();
      clearTimeout(timer);
    };
  }, [paged, query]);

  useEffect(() => {
    if (!paged) return;
    const over = new AbortController();
    void (async () => {
      const pages = only === undefined ? Array.from({ length: paged.pages }, (_, page) => page) : [only];
      const said = formsOf(forms);
      const texts = said.length > 0 ? await Promise.all(pages.map((page) => pageOf(paged, page))) : [];
      if (over.signal.aborted) return;
      for (const form of said) {
        const at = texts.flatMap((text, i) => placesIn(text, form, true).map(() => pages[i] ?? 0));
        const [page] = at;
        if (at.length === 1 && page !== undefined) return setMarked({ page, nth: 0, said: form });
      }
      setMarked(undefined);
    })();
    return () => over.abort();
  }, [paged, only, forms]);

  const at = find?.at ?? 0;
  const shown = useRef("");
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const lit: Array<readonly [Highlight | undefined, Range]> = [];
    const show = (name: string, range: Range) => {
      const on = light(name);
      on?.add(range);
      lit.push([on, range]);
    };
    const clear = () => {
      for (const [on, range] of lit.splice(0)) on?.delete(range);
    };
    const layerOf = (page: number) =>
      element.querySelector(`[data-page="${page}"] [data-layer]`) ?? undefined;
    const paint = () => {
      clear();
      const layers =
        paged === undefined ? [element] : [...element.querySelectorAll("[data-page] [data-layer]")];
      if (query !== "")
        for (const layer of layers) for (const range of rangesIn(layer, query)) show("kipi-find", range);
      const whole = paged === undefined && query !== "" ? rangesIn(element, query) : [];
      if (paged === undefined && query !== "") found(whole.map(() => ({ page: 0 })));
      const wanted = query === "" ? marked : places[at];
      const layer = wanted && layerOf(wanted.page);
      const range =
        paged === undefined
          ? query === ""
            ? onlyPlace(element, formsOf(forms))
            : whole[at]
          : layer && rangesIn(layer, wanted.said, query === "")[wanted.nth];
      const key = `${query === "" ? `mark ${forms}` : query} ${at}`;
      if (range) {
        show(query === "" ? "kipi-mark" : "kipi-found", range);
        if (shown.current !== key) reveal(range, scrollerOf(element));
        shown.current = key;
      } else if (wanted && shown.current !== key && shown.current !== `near ${key}`) {
        // Its page isn't drawn yet: it is once it's near, and the words on it come with it.
        goToPage(element, wanted.page);
        shown.current = `near ${key}`;
      }
    };
    let frame = requestAnimationFrame(paint);
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    });
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      clear();
    };
  }, [root, paged, query, at, places, marked, forms]);
}

const formsOf = (forms: string) => (forms === "" ? [] : forms.split("\n"));

const onlyPlace = (element: Element, forms: ReadonlyArray<string>): Range | undefined => {
  for (const form of forms) {
    const ranges = rangesIn(element, form, true);
    if (ranges.length === 1) return ranges[0];
  }
  return undefined;
};
