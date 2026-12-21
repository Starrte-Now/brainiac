import { fillPage } from "./fill.ts";
import type { Filled, Released } from "./fill.ts";
import { said, siteOrigin } from "./site.ts";
import type { Answer, Ask, Fill } from "./site.ts";

/**
 * A fill waiting for the person's passkey on the site's page: kept in session storage, since Chrome can stop this
 * worker while the person signs. Ids only, never a value.
 */
interface Signing {
  readonly fillId: string;
  readonly tabId: number;
  readonly signTab: number;
  readonly url: string;
}

const NO_SITE = "Set your Kipi address in the extension's options first.";

function isReleased(value: unknown): value is Released {
  return (
    typeof value === "object" &&
    value !== null &&
    "field" in value &&
    typeof value.field === "string" &&
    "value" in value &&
    typeof value.value === "string"
  );
}

function isFill(value: unknown): value is Fill {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "url" in value &&
    typeof value.url === "string" &&
    "expiresAt" in value &&
    typeof value.expiresAt === "number" &&
    "fields" in value &&
    Array.isArray(value.fields) &&
    value.fields.every(
      (entry: unknown) =>
        isReleased(entry) ||
        (typeof entry === "object" &&
          entry !== null &&
          "field" in entry &&
          typeof entry.field === "string" &&
          "secret" in entry &&
          typeof entry.secret === "string"),
    )
  );
}

async function call(path: string, body?: object): Promise<{ status: number; body: object }> {
  const site = await siteOrigin();
  if (!site) return { status: 0, body: { error: NO_SITE } };
  const res = await fetch(`${site}${path}`, {
    credentials: "include",
    ...(body !== undefined && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  }).catch(() => undefined);
  if (!res) return { status: 0, body: { error: "Kipi can't be reached. Check you're online." } };
  // Clerk's session cookie lives a minute and only an open tab of the site renews it, so signed in or not, the fix
  // is the same.
  if (res.status === 401)
    return { status: 401, body: { error: `Open Kipi at ${site} in a tab and sign in, then try again.` } };
  const answer: unknown = await res.json().catch(() => ({}));
  return { status: res.status, body: typeof answer === "object" && answer !== null ? answer : {} };
}

const errorOf = (body: object, fallback: string): Answer => ({
  error: "error" in body && typeof body.error === "string" ? body.error : fallback,
});

async function urlOf(tabId: number): Promise<string | undefined> {
  return (await chrome.tabs.get(tabId).catch(() => undefined))?.url;
}

async function fills(tabId: number): Promise<Answer> {
  const url = await urlOf(tabId);
  if (!url?.startsWith("https://")) return { fills: [] };
  const { status, body } = await call(`/api/fills?${new URLSearchParams({ url })}`);
  return status === 200 && "fills" in body && Array.isArray(body.fills) && body.fills.every(isFill)
    ? { fills: body.fills }
    : errorOf(body, "Your fills didn't load.");
}

const MOVED = "The page changed. Open Kipi on it again and press Fill.";
const page = (url: string) => url.split("#")[0];

async function fill(
  tabId: number,
  fillId: string,
  passkey?: { challenge: string; pressed: string },
): Promise<Answer> {
  const url = await urlOf(tabId);
  if (!url || (passkey && page(url) !== page(passkey.pressed))) return { error: MOVED };
  const approved = passkey?.challenge;
  const { status, body } = await call(`/api/fills/${fillId}`, {
    url,
    ...(approved !== undefined && { challenge: approved }),
  });
  if (
    status === 409 &&
    approved === undefined &&
    "challenge" in body &&
    typeof body.challenge === "string" &&
    "host" in body &&
    typeof body.host === "string"
  )
    return sign({ tabId, fillId, url }, body.host);
  if (status !== 200 || !("fields" in body) || !Array.isArray(body.fields) || !body.fields.every(isReleased))
    return errorOf(body, "That fill didn't go through.");
  const fields = body.fields;
  const [ran] = await chrome.scripting
    .executeScript({ target: { tabId }, func: fillPage, args: [fields, url] })
    .catch(() => []);
  const filled: Filled | undefined = ran?.result;
  if (!filled) return { error: "Chrome didn't let Kipi into this page, so nothing was filled." };
  return "refused" in filled ? { error: filled.refused } : filled;
}

async function sign(asked: Pick<Signing, "tabId" | "fillId" | "url">, host: string): Promise<Answer> {
  const site = await siteOrigin();
  if (!site) return { error: NO_SITE };
  const signPage = `${site}/fill?${new URLSearchParams({ id: asked.fillId, host })}`;
  const window = await chrome.windows.create({ url: signPage, type: "popup", width: 460, height: 620 });
  const signTab = window?.tabs?.[0]?.id;
  if (signTab === undefined) return { error: "The passkey page didn't open." };
  const waiting: Signing = { ...asked, signTab };
  await chrome.storage.session.set({ signing: waiting });
  return { signing: true };
}

async function signing(): Promise<Signing | undefined> {
  const { signing: kept } = await chrome.storage.session.get("signing");
  if (
    typeof kept !== "object" ||
    kept === null ||
    !("fillId" in kept && "tabId" in kept && "signTab" in kept && "url" in kept)
  )
    return undefined;
  const { fillId, tabId, signTab, url } = kept;
  return typeof fillId === "string" &&
    typeof tabId === "number" &&
    typeof signTab === "number" &&
    typeof url === "string"
    ? { fillId, tabId, signTab, url }
    : undefined;
}

function relay(fillId: string) {
  // Chrome can report the page loaded more than once, and each report injects this again: one listener per page,
  // and one signature passed on, since a second press of Fill finds the fill already used.
  if ("kipiRelay" in globalThis) return;
  Object.assign(globalThis, { kipiRelay: true });
  const onMessage = (event: MessageEvent) => {
    const data: unknown = event.data;
    if (event.source !== window || typeof data !== "object" || data === null) return;
    if (!("type" in data) || data.type !== "kipi:fill-signed") return;
    if (!("fill" in data) || data.fill !== fillId) return;
    if (!("challenge" in data) || typeof data.challenge !== "string") return;
    removeEventListener("message", onMessage);
    void chrome.runtime.sendMessage({ kind: "signed", fillId, challenge: data.challenge });
  };
  addEventListener("message", onMessage);
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== "complete") return;
  void signing().then((waiting) => {
    if (waiting?.signTab !== tabId) return;
    return chrome.scripting.executeScript({ target: { tabId }, func: relay, args: [waiting.fillId] });
  });
});

async function signed(sender: chrome.runtime.MessageSender, fillId: string, challenge: string) {
  const waiting = await signing();
  const site = await siteOrigin();
  if (!waiting || waiting.fillId !== fillId || sender.tab?.id !== waiting.signTab || sender.origin !== site)
    return;
  await chrome.storage.session.remove("signing");
  await chrome.windows.remove(sender.tab.windowId).catch(() => {});
  const portal = await chrome.tabs.update(waiting.tabId, { active: true }).catch(() => undefined);
  if (portal?.windowId !== undefined) await chrome.windows.update(portal.windowId, { focused: true });
  await show(await fill(waiting.tabId, fillId, { challenge, pressed: waiting.url }));
}

async function show(answer: Answer) {
  const ok = "filled" in answer && answer.missing.length === 0;
  await chrome.action.setBadgeBackgroundColor({ color: ok ? "#4ade80" : "#f87171" });
  await chrome.action.setBadgeText({ text: ok ? "✓" : "!" });
  await chrome.storage.session.set({ last: said(answer) });
}

function askOf(message: object): Ask | undefined {
  if (!("kind" in message)) return undefined;
  const { kind } = message;
  if (kind === "fills" && "tabId" in message && typeof message.tabId === "number")
    return { kind, tabId: message.tabId };
  if (!("fillId" in message) || typeof message.fillId !== "string") return undefined;
  const { fillId } = message;
  if (kind === "fill" && "tabId" in message && typeof message.tabId === "number")
    return { kind, tabId: message.tabId, fillId };
  if (kind === "dismiss") return { kind, fillId };
  return undefined;
}

chrome.runtime.onMessage.addListener((message: unknown, sender, reply) => {
  if (sender.id !== chrome.runtime.id || typeof message !== "object" || message === null) return false;
  if ("kind" in message && message.kind === "signed" && "fillId" in message && "challenge" in message) {
    if (typeof message.fillId === "string" && typeof message.challenge === "string")
      void signed(sender, message.fillId, message.challenge);
    return false;
  }
  if (!sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  const ask = askOf(message);
  if (!ask) return false;
  const answer =
    ask.kind === "fills"
      ? fills(ask.tabId)
      : ask.kind === "fill"
        ? fill(ask.tabId, ask.fillId)
        : call(`/api/fills/${ask.fillId}/dismiss`, {}).then(({ status, body }) =>
            status === 200
              ? { dismissed: "dismissed" in body && body.dismissed === true }
              : errorOf(body, "That didn't work."),
          );
  void answer.then(reply);
  return true;
});
