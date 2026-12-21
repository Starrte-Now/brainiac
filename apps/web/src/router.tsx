import { createRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen.ts";
import { crashed } from "./usage.ts";

/** TanStack Start calls this once per page load to make the app's router. */
export function getRouter() {
  // Page changes run as view transitions: the pane cross-fades with a short rise, and a note's title morphs between
  // the overview row, the review card and the note (styles.css, ::view-transition).
  // The pane scrolls, not the window, so a new page starts at its top there; Back still restores where it was.
  return createRouter({
    routeTree,
    scrollRestoration: true,
    scrollToTopSelectors: ["window", ".main"],
    defaultViewTransition: true,
    // The router catches what a page throws while it renders, so the window never hears of it.
    defaultOnCatch: crashed,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
