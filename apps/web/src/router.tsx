import { createRouter } from "@tanstack/react-router";

import { routeTree } from "./routeTree.gen.ts";
import { PageLoading } from "./components/Loading.tsx";
import type { Asked } from "./components/Reader.tsx";
import { crashed } from "./usage.ts";

/** Between a list and one of its notes, either way. */
const carriesTitle = (from: string | undefined, to: string) =>
  (from === "/" && to.startsWith("/n/")) || (to === "/" && from?.startsWith("/n/") === true);

export function getRouter() {
  const router = createRouter({
    routeTree,
    scrollRestoration: true,
    scrollToTopSelectors: ["window", ".main"],
    // A note opened beside the list has the list's own place, so closing it leaves the list where it was scrolled to.
    getScrollRestorationKey: ({ state: { under, __TSR_key: key }, href }) => under ?? key ?? href,
    defaultPreload: "intent",
    // Nearly always the page is here already (Shell.tsx asks for them all). When it isn't, that is said at once.
    defaultPendingComponent: PageLoading,
    defaultPendingMs: 100,
    defaultPendingMinMs: 0,
    // The router catches what a page throws while it renders, so the window never hears of it.
    defaultOnCatch: crashed,
  });
  // Only a note's title travels, between its line in a list and its own page. A view transition holds the whole page
  // still while the next one draws, so no other change of page waits for one.
  router.startViewTransition = (draw) => {
    const asked = router.shouldViewTransition;
    delete router.shouldViewTransition;
    const from = router.stores.resolvedLocation.get()?.pathname;
    if (
      asked === false ||
      !carriesTitle(from, router.latestLocation.pathname) ||
      !("startViewTransition" in document)
    )
      return draw();
    const trip = document.startViewTransition(draw);
    // Someone went on before the title landed, so it never sets out. The router leaves that as an error of the page.
    trip.ready.catch(() => undefined);
    return trip.updateCallbackDone;
  };
  return router;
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
