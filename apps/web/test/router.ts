import { getRouter } from "../src/router.tsx";

/** The app's own router, without the document it draws around itself: a test's page has one. */
export function routerInPage() {
  const router = getRouter();
  Object.assign(router.routeTree.options, { shellComponent: undefined });
  return router;
}
