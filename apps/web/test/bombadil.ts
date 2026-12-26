// What stays true of the app whatever someone presses. Bombadil presses, types, scrolls, resizes and goes back at
// random (`vp run test:bombadil`), and says which of these broke, with a trace that replays it.
import { always, eventually, next, now } from "@antithesishq/bombadil";
import { extract, weighted } from "@antithesishq/bombadil/browser";
import type { ActionTemplate, Fingerprint } from "@antithesishq/bombadil/browser";
import {
  back,
  clicks,
  forward,
  hovers,
  inputs,
  reload,
  scroll,
  viewports,
  waitOnce,
} from "@antithesishq/bombadil/browser/defaults/actions";

export { noHttpErrorCodes } from "@antithesishq/bombadil/browser/defaults/properties";

/** Leaving the app, or the account it runs as, ends the visit rather than testing it. */
const LEAVES = /^(?:https?:\/\/(?!localhost)|mailto:|\/account|\/sign-in)/;
const stays = ({ href, accessibleName, textContent }: Fingerprint) =>
  !LEAVES.test(href ?? "") && !/sign out|add another account/i.test(accessibleName ?? textContent ?? "");
const inApp = (action: ActionTemplate) =>
  typeof action !== "object" || !("Click" in action) || stays(action.Click.fingerprint);

export const someone = weighted([
  [20, clicks.filter(inApp)],
  [4, inputs],
  [3, scroll],
  [3, back],
  [2, forward],
  [2, hovers],
  [1, viewports],
  [1, reload],
  [2, waitOnce],
]);

const PLACES = new Set(["/today", "/", "/files", "/diary"]);

/** The place in the bar the last press was on, if it was on one. */
const pressed = extract(({ lastAction, document }) => {
  if (!lastAction || typeof lastAction !== "object" || !("Click" in lastAction)) return null;
  const { fingerprint, point } = lastAction.Click;
  const bar = [...document.querySelectorAll(".bar nav, nav.tabs")].find((nav) => {
    const box = nav.getBoundingClientRect();
    return point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
  });
  const path = fingerprint.href && new URL(fingerprint.href, document.location.href).pathname;
  return bar && path && PLACES.has(path) ? path : null;
});
const lit = extract(({ document }) => [
  ...new Set(
    [...document.querySelectorAll('.bar nav a[aria-current="page"]')].map((a) => a.getAttribute("href")),
  ),
]);
const moved = extract(({ lastAction }) => typeof lastAction === "string" && lastAction !== "Wait");
const listOpen = extract(
  ({ document }) => document.querySelector(':popover-open:not([data-slot="toast-region"])') !== null,
);
/** Painted, and the app isn't up yet (components/Frame.tsx). */
const starting = extract(({ document }) => document.querySelector(".frame") !== null);
const path = extract(({ window }) => window.location.pathname);
const loading = extract(({ document }) => document.querySelector(".page-loading") !== null);
const words = extract(({ document }) => (document.querySelector("main")?.textContent ?? "").trim().length);
const sideways = extract(({ document, window }) => document.documentElement.scrollWidth - window.innerWidth);

/** Chrome's own, as a reload takes the page down under a lock or a worker it had asked for. Nothing is left to break. */
const TORN_DOWN = "The provided callback is no longer runnable";
const errors = extract(({ errors: { uncaughtExceptions } }) =>
  uncaughtExceptions.map(({ text, remote_object: thrown }) => `${text} ${thrown?.description ?? ""}`),
);
export const nothingThrows = always(() => errors.current.every((text) => text.includes(TORN_DOWN)));

/** The bar says where someone is, or is going, whether or not the page has come. */
export const barLightsTheAddress = always(
  () => starting.current || !PLACES.has(path.current) || lit.current[0] === path.current,
);

/**
 * Whatever moves or loads, a press lands. After Back, the browser may still be on its way when the press comes, and a
 * press beside an open list only closes the list.
 */
export const everyPressIsHeard = always(
  now(() => !moved.current && !listOpen.current && !starting.current).implies(
    next(() => pressed.current === null || path.current === pressed.current),
  ),
);

export const onePlaceIsLit = always(() => lit.current.length <= 1);

export const pressedPageComes = always(
  now(() => pressed.current !== null && path.current === pressed.current).implies(
    eventually(() => !loading.current).within(5, "seconds"),
  ),
);

export const nothingLoadsForever = always(
  now(() => loading.current).implies(eventually(() => !loading.current).within(10, "seconds")),
);

/** A page may be loading or have nothing in it, and says so. It's never blank. */
export const neverBlank = always(
  now(() => words.current === 0).implies(eventually(() => words.current > 0).within(2, "seconds")),
);

/** Past the moment a window takes to lay itself out at a new size. */
export const neverScrollsSideways = always(
  now(() => sideways.current > 1).implies(eventually(() => sideways.current <= 1).within(1, "seconds")),
);
