import { createRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen.ts";
import type { Asked } from "./components/Reader.tsx";
import { crashed } from "./usage.ts";

export function getRouter() {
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
  interface HistoryState {
    readonly asked?: Asked;
  }
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
