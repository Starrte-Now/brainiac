import { createRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen.ts";
import type { Asked } from "./components/Reader.tsx";
import { crashed } from "./usage.ts";

const noteOf = ({ search }: { readonly search: { readonly note?: string } }) => search.note;

export function getRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    scrollToTopSelectors: ["window", ".main"],
    // A note opened beside the list has the list's own place, so closing it leaves the list where it was scrolled to.
    getScrollRestorationKey: ({ state: { under, __TSR_key: key }, href }) => under ?? key ?? href,
    // The panel moves by itself. Fading the page under it would say the page had changed.
    defaultViewTransition: {
      types: ({ fromLocation, toLocation }) =>
        fromLocation?.pathname === toLocation.pathname && noteOf(fromLocation) !== noteOf(toLocation)
          ? false
          : [],
    },
    // The router catches what a page throws while it renders, so the window never hears of it.
    defaultOnCatch: crashed,
  });
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    readonly asked?: Asked;
    /** On a note opened beside the list: the history entry of the list. */
    readonly under?: string;
  }
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
