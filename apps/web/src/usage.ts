// "Help improve Kipi", the site's half: what happened in this tab and where the
// person got stuck, sent to `/api/usage` in batches. It never reads what the person types or what a note says: a
// control is named by its markup (`data-usage`, or its tag and classes, which come from our code), a page by its
// route, and a field by its name in Kipi's own types.
import { BUILT_IN_TYPES } from "@kipi/core";
import { useSyncExternalStore } from "react";

import { jsonObject, stringField } from "./decode.ts";
import { fresh } from "./auth.ts";

type Name =
  | "open"
  | "live"
  | "view"
  | "click"
  | "rage"
  | "dead"
  | "alert"
  | "field"
  | "abandon"
  | "request"
  | "crash"
  | "passkey"
  | "sync"
  | "find"
  | "steps"
  | "prompt";
type Data = Readonly<Record<string, string | number | boolean | undefined>>;

const SEND_MS = 5_000;
/** The most events one tab sends in a visit: a loop that fails forever must not fill the store. */
const MOST = 2_000;
/** The most one request takes (apps/worker usage.ts `SiteEvents`). */
const BATCH = 100;

const PAGES = new Set([
  "n",
  "files",
  "approvals",
  "proposals",
  "review",
  "questions",
  "secrets",
  "emails",
  "settings",
  "new",
  "today",
  "values",
  "diary",
  "deleted",
  "backup",
  "fill",
  "c",
  "companies",
  "join",
]);

/** The page by its route, `/n/:id`: no note's id, and nothing a mistyped address holds. */
function pageOf(pathname: string): string {
  const [first = "", second] = pathname.split("/").filter(Boolean);
  if (first === "") return "/";
  if (!PAGES.has(first)) return "/:unknown";
  return second === undefined ? `/${first}` : `/${first}/:id`;
}

/** An API path with everything but its fixed words masked. */
const endpointOf = (path: string) =>
  (path.split("?")[0] ?? "")
    .split("/")
    .map((part) => (part === "" || /^[a-z][a-z-]{1,20}$/.test(part) ? part : ":x"))
    .join("/");

/** A field by its name in Kipi's types; one the person's own type made says only that. */
const KNOWN = new Set(Object.values(BUILT_IN_TYPES).flatMap((type) => Object.keys(type.fields)));
export const fieldName = (name: string) => (KNOWN.has(name) ? name : "custom");

const CONTROL = "a, button, select, summary, input, textarea, [role=button], [role=option], [role=switch]";

const named = (node: Element) => {
  const classes = [...node.classList].filter((name) => /^[a-z][a-z-]*$/.test(name)).slice(0, 2);
  return [node.tagName.toLowerCase(), ...classes].join(".");
};

/** An element by our markup, never its words: `div.decide > button.primary`, or the `data-usage` we gave it. */
function controlOf(target: Element): string {
  const element = target.closest(CONTROL) ?? target;
  const given = element.closest<HTMLElement>("[data-usage]")?.dataset["usage"];
  if (given) return given;
  const parts = [named(element)];
  // Buttons side by side share their markup, so each also says which it is.
  const alike = [...(element.parentElement?.children ?? [])].filter(
    (node) => node.tagName === element.tagName,
  );
  if (alike.length > 1 && element.matches("button")) parts[0] += `:${alike.indexOf(element) + 1}`;
  if (element instanceof HTMLAnchorElement)
    parts[0] +=
      element.origin === location.origin
        ? `[${element.pathname === "/account" ? "/account" : pageOf(element.pathname)}]`
        : "[external]";
  let above = element.parentElement;
  while (above && above !== document.body && parts.length < 3) {
    if (above.classList.length > 0) parts.unshift(named(above));
    above = above.parentElement;
  }
  return parts.join(" > ").slice(0, 200);
}

const session = crypto.randomUUID();
let queue: Array<{ readonly name: Name; readonly at: number; readonly data: Data }> = [];
let sent = 0;
/** Undefined until `watch` runs; false once the record says the person doesn't share usage. */
let on: boolean | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

async function send(leaving = false) {
  clearTimeout(timer);
  timer = undefined;
  if (queue.length === 0 || !on) return;
  const batch = queue.splice(0, BATCH);
  const now = Date.now();
  const body = JSON.stringify({
    session,
    events: batch.map(({ name, at, data }) => ({
      name,
      ago: Math.min(3_600_000, Math.max(0, now - at)),
      data,
    })),
  });
  try {
    // A closing tab has no time to renew its session cookie; the last one is nearly always still good.
    if (!leaving) await fresh();
    const res = await fetch("/api/usage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      keepalive: leaving,
      body,
    });
    if (res.ok && jsonObject(await res.json())?.["on"] === false) on = false;
  } catch {
    // Offline: kept for the next send, the oldest going first past the cap.
    queue = [...batch, ...queue].slice(-500);
  }
  if (!on) queue = [];
  else if (queue.length > 0) timer ??= setTimeout(() => void send(), SEND_MS);
}

/** Notes that something happened, on the page it happened on. Nothing is sent before `watch`. */
export function track(name: Name, data: Data = {}) {
  if (!on || sent >= MOST) return;
  sent++;
  queue.push({ name, at: Date.now(), data: { page: pageOf(location.pathname), ...data } });
  if (STRUGGLES.has(name)) struggled(name);
  if (queue.length >= BATCH) void send();
  else timer ??= setTimeout(() => void send(), SEND_MS);
}

/** An error as code: an engine's own TypeErrors say what broke, any other error's words may quote a note. */
export function crashed(error: unknown) {
  const known = error instanceof TypeError || error instanceof ReferenceError;
  const at = error instanceof Error ? /[\w.-]+\.(?:js|tsx?):\d+:\d+/.exec(error.stack ?? "")?.[0] : undefined;
  track("crash", {
    error: error instanceof Error ? error.name.slice(0, 60) : typeof error,
    ...(known && { message: error.message.slice(0, 200) }),
    ...(at && { at }),
  });
}

/** Wraps a request to the site's routes: one that failed, or that the person waited over three seconds for. */
export async function timed(
  path: string,
  method: string,
  request: () => Promise<Response>,
): Promise<Response> {
  const start = performance.now();
  requests++;
  const said = (status: number, ms: number, ref?: string | null) =>
    track("request", {
      method,
      path: endpointOf(path),
      status,
      ms: Math.round(ms),
      ...(ref && { ref }),
    });
  try {
    const res = await request();
    const ms = performance.now() - start;
    if (!res.ok || ms > 3_000) said(res.status, ms, res.headers.get("cf-ray"));
    return res;
  } catch (error) {
    // Leaving the page cuts its requests off too, which looks the same from here. Only a page still open a moment
    // later was let down.
    const ms = performance.now() - start;
    if (!(error instanceof DOMException && error.name === "AbortError")) setTimeout(() => said(0, ms), 1_000);
    throw error;
  }
}
/** Requests started, which a click that did something may be the only sign of. */
let requests = 0;

// Asking what went wrong: once a day at most, after several struggles close together or a form left half done.

const STRUGGLES: ReadonlySet<Name> = new Set(["rage", "dead", "alert", "crash", "abandon"]);
const ASKED = "kipi:asked-feedback";
const DAY_MS = 24 * 60 * 60_000;
let struggles: Array<number> = [];
let asking = false;
const listeners = new Set<() => void>();
const setAsking = (next: boolean) => {
  asking = next;
  for (const listener of listeners) listener();
};

function struggled(name: Name) {
  const now = Date.now();
  struggles = [...struggles.filter((at) => at > now - 3 * 60_000), now];
  if (asking || (name !== "abandon" && struggles.length < 3)) return;
  try {
    if (Number(localStorage.getItem(ASKED) ?? 0) > now - DAY_MS) return;
    localStorage.setItem(ASKED, String(now));
  } catch {
    return; // Storage is blocked, so "once a day" can't be kept: never ask.
  }
  setAsking(true);
  track("prompt", { answer: "shown", after: name });
}

/** Whether to ask the person what went wrong, and a way to settle it. */
export const useAsking = () =>
  [
    useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => asking,
      () => false,
    ),
    (answer: "opened" | "dismissed") => {
      track("prompt", { answer });
      setAsking(false);
    },
  ] as const;

/** Sends the team the person's message, which is kept whether or not they share usage. Says what went wrong. */
export async function sendFeedback(text: string): Promise<string | undefined> {
  // Their last few steps go first, so the message reads in place.
  await send();
  await fresh();
  const res = await fetch("/api/feedback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ text, page: pageOf(location.pathname), session }),
  }).catch(() => undefined);
  if (!res) return "You're offline, so this wasn't sent. Try again once you're back.";
  return res.ok
    ? undefined
    : (stringField("error")(await res.json().catch(() => undefined)) ?? "That didn't send. Try again.");
}

// Watching the page itself.

let page: { readonly path: string; readonly at: number } | undefined;
/** Forms typed in and not yet sent, with the page each is on and the last control used. */
const started = new Map<
  HTMLFormElement,
  { readonly at: number; readonly page: string; readonly form: string; last: string }
>();

function leaveForms(all: boolean) {
  for (const [form, { at, page: from, form: name, last }] of started) {
    if (!all && form.isConnected) continue;
    started.delete(form);
    track("abandon", { page: from, form: name, last, ms: Date.now() - at });
  }
}

/** The router says where the person is now. */
export function viewed(pathname: string) {
  const path = pageOf(pathname);
  if (!on || page?.path === path) return;
  track("view", { page: path, ...(page && { from: page.path, ms: Date.now() - page.at }) });
  page = { path, at: Date.now() };
  // After the old page is gone, so a form that went with it counts as left.
  setTimeout(() => leaveForms(false), 1_000);
}

/** Whether anything came of a click: the page changed, a request left, or the tab itself did. */
function watchClick(at: string) {
  const before = requests;
  const url = location.href;
  let changed = false;
  const observer = new MutationObserver(() => {
    changed = true;
    observer.disconnect();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  setTimeout(() => {
    observer.disconnect();
    if (!changed && requests === before && location.href === url && document.visibilityState === "visible")
      track("dead", { at });
  }, 1_200);
}

/** Starts watching this tab, once the site has a signed-in person; the switch is the record's answer to a send. */
export function watch() {
  if (on !== undefined) return;
  on = true;
  track("open", {
    width: innerWidth,
    touch: matchMedia("(pointer: coarse)").matches,
    ms: Math.round(performance.now()),
  });
  let clicks: { readonly target: EventTarget; readonly times: Array<number> } | undefined;
  addEventListener(
    "click",
    (event) => {
      const { target, timeStamp, isTrusted } = event;
      if (!isTrusted || !(target instanceof Element)) return;
      const control = target.closest(CONTROL);
      const at = controlOf(target);
      const typing = target.closest("input, textarea, select, [contenteditable]") !== null;
      if (control) track("click", { at });
      if (control && !typing) watchClick(at);
      // The note tree is a shadow root, so its rows are told apart by where the click began.
      const same = control ?? event.composedPath()[0] ?? target;
      const recent = clicks?.target === same ? clicks.times.filter((time) => time > timeStamp - 1_500) : [];
      clicks = { target: same, times: [...recent, timeStamp] };
      // The fourth quick click on one spot; a double or triple click selects text. Some buttons are made to be
      // pressed quickly, card after card (`data-repeats`).
      if (!typing && clicks.times.length === 4 && !target.closest("[data-repeats]")) track("rage", { at });
    },
    { capture: true },
  );
  addEventListener("input", ({ target }) => {
    if (!(target instanceof Element)) return;
    const form = target.closest("form");
    // A message to the team put away unsent is no struggle to ask about.
    if (!form || form.matches(".feedback")) return;
    const known = started.get(form);
    const last = controlOf(target);
    if (known) known.last = last;
    else started.set(form, { at: Date.now(), page: pageOf(location.pathname), form: controlOf(form), last });
  });
  addEventListener(
    "submit",
    ({ target }) => target instanceof HTMLFormElement && void started.delete(target),
    { capture: true },
  );
  window.addEventListener("error", (event) => crashed(event.error));
  window.addEventListener("unhandledrejection", (event) => crashed(event.reason));
  // Every error the site shows is an alert, so each one that appears is a problem the person was told about. One with
  // no words says nothing yet: every page holds an empty one that toasts are read out from.
  new MutationObserver((changes) => {
    const alerts = new Set<Element>();
    for (const { addedNodes } of changes)
      for (const node of addedNodes) {
        const element = node instanceof Element ? node : node.parentElement;
        const alert = element?.closest('[role="alert"]') ?? element?.querySelector('[role="alert"]');
        if (alert?.textContent.trim()) alerts.add(alert);
      }
    for (const alert of alerts) track("alert", { at: controlOf(alert) });
  }).observe(document.body, { subtree: true, childList: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void send(true);
  });
  addEventListener("pagehide", () => {
    leaveForms(true);
    void send(true);
  });
}
