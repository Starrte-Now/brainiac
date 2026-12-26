import { browser } from "@anomaly/tear-browser";
import type { MountContext } from "@anomaly/tear-browser";
import { assert, choice, reply, test } from "@anomaly/tear/mbt";
import type { ReplyPart } from "@anomaly/tear/mbt";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";

import "../src/styles.css";
import "../src/look.css";
import "../src/motion.css";
import { routerInPage } from "./router.ts";

// Someone presses the places in the bar while the pages' code comes late, in whatever order the network gives it.
// `vp run test:tear` tries many such orders; a failure prints the shortest one and a token that replays it.

type Place = "Files" | "Diary";
interface Press {
  readonly press: Place;
}
/** Longer than a page may take before it's said to be on its way (router.tsx). */
const MOMENT = { env: { kind: "advance", by: { ms: 150 } } } as const;
type Action =
  | { readonly ui: Press }
  | { readonly code: { readonly call: string; readonly part: ReplyPart } }
  | typeof MOMENT;

interface Shown {
  readonly lit: ReadonlyArray<string>;
  readonly page: string | null;
  readonly loading: boolean;
  /** What the last press landed on. */
  readonly heard: string | null;
}
interface Pressed {
  last: Place | null;
  /** Whether a moment has passed since. Time stands still between steps, so a press can come mid-animation. */
  waited: boolean;
}

const ui = browser<void, Press, Shown>({
  build: { vite: { config: "test/tear.vite.config.ts" } },
  viewport: { width: 1200, height: 800 },
  // No record behind it: someone is signed in, the tab is offline, and nothing is kept on this device.
  initScript: `{
    const real = globalThis.fetch;
    globalThis.fetch = (input, init) =>
      String(input).startsWith("/api/") ? Promise.resolve(Response.json({ user: "tear" })) : real(input, init);
    Object.defineProperty(navigator, "onLine", { get: () => false });
  }`,
  act: async (page, { press }) => {
    // Where a finger goes, not the element: whatever lies over the bar gets the press.
    const box = await page.locator(".bar nav a", { hasText: press }).boundingBox();
    if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  },
  observe: (page) =>
    page.evaluate(() => ({
      lit: [...document.querySelectorAll('.bar nav a[aria-current="page"]')].map((a) => a.textContent),
      page: document.querySelector("[data-page]")?.getAttribute("data-page") ?? null,
      loading: document.querySelector(".page-loading") !== null,
      heard: document.documentElement.dataset["heard"] ?? null,
    })),
});

export default test<Action, Pressed, { readonly ui: typeof ui }, readonly ["code"]>({
  id: "shell-presses",
  maxSteps: 12,
  hosts: { ui },
  services: ["code"],
  state: () => ({ last: null, waited: false }),
  choices: (w) => [
    choice({ ui: { press: "Files" } }, 3),
    choice({ ui: { press: "Diary" } }, 3),
    choice(MOMENT, 2),
    ...w.calls.map((call) => choice<Action>({ code: { call: call.id, part: reply.json(200, {}) } }, 2)),
  ],
  act(w, action) {
    if ("code" in action) return w.services.code.reply(action.code.call, action.code.part);
    if ("env" in action) {
      w.state.waited = true;
      return w.env.advance(action.env.by.ms);
    }
    w.state = { last: action.ui.press, waited: false };
    w.hosts.ui.send(action.ui);
  },
  check(w) {
    const { last, waited } = w.state;
    if (last === null) return;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- tear leaves a browser host's snapshot untyped; it's what `observe` above answered.
    const { lit, page, loading, heard } = w.snapshots.ui as Shown;
    assert(heard === last, "press-heard", `pressed ${last}, and it landed on ${heard}`);
    assert(lit.length === 1 && lit[0] === last, "bar-lights-what-was-pressed", `${last}: lit ${lit.join()}`);
    if (waited)
      assert(page === last || loading, "says-it-is-coming", `pressed ${last}, still showing ${page}`);
    // Nothing it needs is on its way any more, so it has to be here.
    if (w.calls.length === 0) assert(page === last, "comes-when-it-can", `pressed ${last}, showing ${page}`);
  },
});

const Stand = ({ name }: { readonly name: string }) => (
  <section data-page={name}>
    <h1>{name}</h1>
  </section>
);
const Files = () => <Stand name="Files" />;
const Diary = () => <Stand name="Diary" />;
const Secrets = () => <Stand name="Secrets" />;

/** Runs in the page. */
export function mount(root: HTMLElement, { urls }: MountContext) {
  addEventListener(
    "click",
    ({ target }) => {
      const link = target instanceof Element ? target.closest("a") : null;
      document.documentElement.dataset["heard"] = link?.textContent ?? "the page";
    },
    true,
  );
  history.replaceState(null, "", "/secrets");
  const router = routerInPage();
  const { "/files/": files, "/diary": diary, "/secrets": secrets } = router.routesById;
  const code = (name: string) => () => fetch(`${urls["code"]}/${name}`).then(() => undefined);
  Object.assign(files.options, { component: Files, loader: code("files") });
  Object.assign(diary.options, { component: Diary, loader: code("diary") });
  Object.assign(secrets.options, { component: Secrets });
  createRoot(root).render(<RouterProvider router={router} />);
}
