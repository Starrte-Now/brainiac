import { connectionName } from "@kipi/base";
import type { AuditCall, Connection, PlanView } from "@kipi/base";

import { NEW_AGENT_SELECTION } from "../mcp/resource.ts";
import { doesNow, editLevels, LEVEL_STYLES, levelForm } from "./levels.ts";
import { picker, choose, editSelection } from "./selection.ts";
import type { ApprovalPasskey } from "./approval-passkeys.ts";

const escape = (text: string) => text.replaceAll(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const AUTHORIZE = new Set(["/oauth/authorize", "/oauth/authorize-with-immediate-redirect"]);

/**
 * Where to land after signing in, as an absolute URL: somewhere on this origin, or back to Clerk's authorize step on
 * its Frontend API (`clerk`) when an MCP client's sign-in sent the person here. Browsers read `/\\host` as `//host`,
 * and `/.//host` normalizes to a path of `//host`, so neither a prefix check nor a bare path is safe.
 */
export const landing = (next: string | null, origin: string, clerk?: string) => {
  const target = next ? URL.parse(next, origin) : null;
  if (target?.origin === origin) return target.href;
  if (clerk && target?.origin === clerk && AUTHORIZE.has(target.pathname)) return target.href;
  return `${origin}/`;
};

const MARK = `<svg viewBox="0 0 100 100" aria-hidden="true"><path fill-rule="evenodd" fill="currentColor" d="M16 50a34 34 0 1 0 68 0a34 34 0 1 0 -68 0zM32.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0zM45.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0zM58.5 37a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0zM32.5 50a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0zM45.5 50a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0zM32.5 63a4.5 4.5 0 1 0 9 0a4.5 4.5 0 1 0 -9 0zM56.5 63a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0 -13 0z"/></svg>`;

const page = (title: string, body: string, script: string, head = "", heading = title, back = false) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Kipi</title><meta name="theme-color" content="#000000"><script src="/theme.js"></script><link rel="stylesheet" href="/fonts.css">${head}
<style>
:root{--bg:#000;--raised:#131313;--input:#1c1c1c;--hover:#262626;--line:#262626;--line-2:#3a3a3a;--fg:#fff;--muted:#a3a3a3;--faint:#949494;--accent:#fff;--on-accent:#000;--danger:#ff9a8c;--ink:#000;--ease:cubic-bezier(.23,1,.32,1);--mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;--display:"Funnel Display Variable",system-ui,sans-serif;color-scheme:dark}
[data-theme=white]{--bg:#f6f1e6;--raised:#fffaf0;--input:#ebe3d2;--hover:#e1d7c2;--line:#ddd3be;--line-2:#bfb39a;--fg:#211c14;--muted:#5e5546;--faint:#6a604f;--accent:#211c14;--on-accent:#fffaf0;--danger:#a62b1f;color-scheme:light}
*{box-sizing:border-box}[hidden],input[type=hidden]{display:none!important}
body{margin:0;min-height:100dvh;display:flex;flex-direction:column;font:16px/1.5 "Funnel Sans Variable",system-ui,sans-serif;color:var(--fg);background:var(--bg);-webkit-font-smoothing:antialiased}
[data-theme=white] body{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='2'/%3E%3CfeColorMatrix values='0 0 0 0 .35 0 0 0 0 .27 0 0 0 0 .12 0 0 0 .055 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E")}
header,footer{display:flex;align-items:center;padding:14px clamp(18px,3vw,40px)}
header a{display:flex;align-items:center;gap:9px;min-height:44px;font:600 20px var(--display);letter-spacing:-.03em;color:inherit;text-decoration:none}header svg{width:30px;height:30px}
header a.back{margin-left:auto;font:500 16px "Funnel Sans Variable",system-ui,sans-serif;letter-spacing:0;color:var(--muted)}header a.back:hover{color:var(--fg)}
main{width:100%;max-width:calc(36rem + 32px);margin:clamp(1.5rem,8vh,6rem) auto 4rem;padding:0 16px}
footer{margin-top:auto;justify-content:flex-end;font-size:15px}footer a{color:var(--faint);text-decoration:none}
h1{font:600 clamp(42px,6vw,76px)/.98 var(--display);letter-spacing:-.045em;text-wrap:balance;margin:0 0 34px}h1 span{display:block}
h2{font-size:22px;font-weight:600;letter-spacing:-.015em;margin:0 0 8px}a{color:var(--accent)}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
form,section{margin:0 0 2.2rem}label{display:block;font-size:15px;font-weight:500;color:var(--muted)}
input{display:block;width:100%;height:52px;margin:6px 0 10px;padding:0 16px;font:inherit;font-size:17px;color:inherit;background:var(--input);border:1px solid transparent;border-radius:12px}
.scope li{display:grid;grid-template-columns:minmax(0,1fr);gap:.6rem}.scope button{justify-self:start;max-width:100%;height:auto;min-height:44px}
.picker{overflow-wrap:anywhere;margin:10px 0}.picker label{display:flex;align-items:center;gap:10px;padding:7px 0;min-height:44px;font-size:16px;color:var(--fg)}.picker input{width:17px;height:17px;flex:none;margin:0;accent-color:var(--accent)}[data-choices],[data-groups],[data-preview]{max-height:14rem;overflow:auto;padding:6px 10px;background:var(--raised);border:0;border-radius:12px}[data-count]{font-weight:500;margin:12px 0 4px}
input[name=otp]{font:500 20px var(--mono);letter-spacing:.4em}
button{display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:44px;padding:0 20px;font:inherit;font-weight:600;color:var(--on-accent);background:var(--accent);border:0;border-radius:99px;cursor:pointer;transition:background .12s var(--ease),transform .12s var(--ease)}
button:hover{background:color-mix(in srgb,var(--accent) 86%,var(--bg))}button:active{transform:scale(.97)}button svg{width:16px;height:16px}
button.quiet{color:var(--fg);background:var(--input)}button.quiet:hover{background:var(--hover)}
button.link{height:auto;padding:0;color:var(--muted);background:none;border:0;font-size:15px;font-weight:400;text-decoration:underline;text-decoration-color:var(--line-2);text-underline-offset:3px}
.wide{width:100%;min-height:52px}.center{margin:12px 0 0;text-align:center}.pair{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:10px}.links{display:flex;justify-content:space-between}
.or{display:flex;align-items:center;gap:12px;margin:22px 0 18px;font-size:15px;color:var(--faint)}.or::before,.or::after{content:"";flex:1;height:1px;background:var(--line)}
.note{color:var(--muted);font-size:15px}#error{color:var(--danger)}code{font:14px var(--mono);overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}
ul{padding:0;margin:0 0 12px;list-style:none}li{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:.6rem 0;border-bottom:1px solid var(--line)}#connection-permissions li{flex-direction:column;align-items:stretch;gap:.5rem}.scope span{min-width:0;overflow-wrap:anywhere}.scope button{flex:none}.activity li{flex-direction:column;align-items:flex-start;gap:2px}.activity span{min-width:0;overflow-wrap:anywhere}
.agents{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:14px 0}
.agents a,.agents button{display:block;height:auto;text-align:left;padding:16px 18px;color:inherit;background:var(--raised);border:0;border-radius:18px;font:inherit;font-weight:600;text-decoration:none;overflow-wrap:anywhere}
.agents :is(a,button):hover{background:var(--hover)}.agents span{display:block;font-size:15px;font-weight:400;color:var(--muted)}
details{padding:.5rem 0;border-bottom:1px solid var(--line)}summary{min-height:44px;display:flex;align-items:center;cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}summary::before{content:"\\203A";display:inline-block;flex:none;width:1em;color:var(--faint);transition:transform .15s var(--ease)}details[open]>summary::before{transform:rotate(90deg)}
:where(#consent) ul{margin:0}:where(#consent) li{display:revert;padding:0;border-bottom:0}
h3{font-size:16px;font-weight:600;margin:28px 0 0}.steps{margin:22px 0;padding:0;list-style:none;counter-reset:s}.steps li{justify-content:flex-start;align-items:baseline;gap:14px;border:0;padding:5px 0;counter-increment:s;display:block;padding-left:34px;position:relative}.steps li::before{content:counter(s);position:absolute;left:0;font:600 20px/1.2 var(--display)}
.can{border-top:1px solid var(--line);margin-bottom:18px}.can li{justify-content:flex-start;align-items:flex-start;gap:10px}.can svg{flex:none;width:16px;height:16px;margin-top:3px;color:var(--muted)}
.account{display:grid;gap:0 clamp(40px,7vw,120px)}.account>div{min-width:0}.account section{margin:0;padding:34px 0;border-top:1px solid var(--line);scroll-margin-top:12px}.account section:first-of-type{padding-top:0;border-top:0}.account h2{font:600 32px/1.05 var(--display);letter-spacing:-.035em;margin:0 0 14px}
.index a{display:flex;align-items:center;min-height:44px;color:var(--muted);text-decoration:none;white-space:nowrap}.index a:hover,.index a[aria-current]{color:var(--fg)}.who{margin:-18px 0 34px;color:var(--muted);font-size:18px;overflow-wrap:anywhere}
.background{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:0;padding:0;border:0}.background legend{padding:0;margin-bottom:14px;color:var(--muted)}.background label{display:grid;gap:9px;font-size:16px;cursor:pointer}.background input{position:absolute;width:1px;height:1px;margin:0;opacity:0}.background label:has(:checked){color:var(--fg)}
.background i{display:grid;align-content:center;gap:6px;height:112px;padding:0 18px;border-radius:18px;background:#000;box-shadow:inset 0 0 0 1px var(--line-2);color:#fff}.background i::before{content:"Aa";font:600 40px/1 var(--display);letter-spacing:-.05em}.background i::after{content:"";width:62%;height:6px;border-radius:9px;background:currentColor;opacity:.3}
.background [value=white]+i{background:#f6f1e6;color:#211c14}.background [value=device]+i::before,.background [value=device]+i::after{content:none}.background [value=device]+i{background:linear-gradient(115deg,#000 49.8%,#f6f1e6 50%)}.background :checked+i{outline:2px solid var(--fg);outline-offset:3px}.background :focus-visible+i{outline:3px solid var(--fg);outline-offset:4px}
@media (min-width:900px){main:has(.account){max-width:1080px}.account{grid-template-columns:190px minmax(0,1fr)}.index{position:sticky;top:32px;align-self:start}.index a{min-height:38px}}
@media (max-width:899px){.index{position:sticky;top:0;z-index:2;display:flex;gap:20px;margin:0 -16px 26px;padding:4px 16px;overflow-x:auto;scrollbar-width:none;background:var(--bg)}.account section{scroll-margin-top:60px}}
${LEVEL_STYLES}
@media (max-width:600px){header,footer{padding:16px}main{margin-top:2.25rem}.scope li{flex-direction:column;align-items:flex-start;gap:.5rem}}@media (prefers-reduced-motion:reduce){button,summary::before{transition:none}}
</style></head><body><header><a href="/">${MARK}Kipi</a>${back ? '<a class="back" href="/record">← Back to your record</a>' : ""}</header>
<main><h1>${heading}</h1>${body}<p id="error" role="alert"></p></main>
<footer><a href="https://github.com/Starrte-Now/kipi">GitHub</a></footer>
<script src="/auth.js"></script>
<script>
const run = (fn) => async (event) => {
  event?.preventDefault();
  document.getElementById("error").textContent = "";
  try { await fn(event); } catch (error) { document.getElementById("error").textContent = error.message; }
};
${script}
</script></body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "frame-ancestors 'none'",
      },
    },
  );

export function signInPage(landsOn: string): Response {
  return page(
    "Sign in",
    `<section id="passkeys" hidden><button type="button" class="wide" id="passkey">Sign in with your passkey</button>
<p class="center"><button type="button" class="link" id="older-passkey">Use an older passkey on this browser</button></p>
<div class="or">Continue with email</div></section>
<div id="clerk"></div><p class="note" id="no-clerk" hidden>This server has no Clerk keys, so nobody can sign in here by hand. Use the dev sign-in link: <code>vp run dev:sign-in --stage &lt;stage&gt;</code>.</p>`,
    `const landsOn = ${JSON.stringify(landsOn).replaceAll("<", String.raw`\u003c`)};
// Clerk's sign-in and sign-up forms redeem a ticket in their address by themselves, and anyone with a passkey can now
// get a ticket for their own account: a link carrying one would sign the visitor in to someone else's record. They also
// take a landing from their address, the fragment their router reads included, and a forced one there beats landsOn.
// So tickets go, and so does any landing parameter that isn't landsOn alone, written once (Clerk joins a repeated
// one's values into one address): Clerk's own round trips (a social sign-up that turns into a sign-in) carry landsOn
// there, once, and keep it. The fragment is read as Clerk's router reads it: only from "#/". This runs before Clerk
// loads. If another window that opened this one plants something later by changing only the fragment, Clerk's router
// may already hold it, so the page loads again, clean, rather than trust a cleaned address.
const tickets = ["__clerk_ticket", "__clerk_invitation_token"];
const landings = ["redirect_url", "sign_in_force_redirect_url", "sign_up_force_redirect_url", "sign_in_fallback_redirect_url", "sign_up_fallback_redirect_url"];
const clean = () => {
  const address = new URL(location.href);
  const inFragment = address.hash.startsWith("#/") ? new URL(location.origin + address.hash.slice(1)) : null;
  const strip = (params) => [...tickets, ...landings.filter((name) => { const all = params.getAll(name); return !(all.length === 1 && all[0] === landsOn); })]
    .filter((name) => params.has(name))
    .map((name) => params.delete(name)).length;
  if (!(strip(address.searchParams) + (inFragment ? strip(inFragment.searchParams) : 0))) return false;
  if (inFragment) address.hash = inFragment.pathname + inFragment.search;
  history.replaceState(history.state, "", address);
  return true;
};
clean();
// Nothing on the old page can be used while it loads again.
const cleanAgain = () => { if (clean()) { document.body.inert = true; location.reload(); } };
addEventListener("hashchange", cleanAgain, true);
addEventListener("popstate", cleanAgain, true);
run(async () => {
  await kipiAuth.ready;
  if (await kipiAuth.signedIn()) kipiAuth.go(landsOn);
  else if (!kipiAuth.signIn(document.getElementById("clerk"), landsOn)) document.getElementById("no-clerk").hidden = false;
  else if (window.PublicKeyCredential) document.getElementById("passkeys").hidden = false;
})();
// A password manager can hold the request for seconds before any prompt shows, so the button says it's working.
const passkey = document.getElementById("passkey");
passkey.onclick = run(async () => {
  const label = passkey.textContent;
  passkey.disabled = true;
  passkey.textContent = "Waiting for your passkey…";
  try {
    if (await kipiAuth.passkeySignIn()) kipiAuth.go(landsOn);
  } finally {
    passkey.disabled = false;
    passkey.textContent = label;
  }
});
document.getElementById("older-passkey").onclick = run(async () => {
  if (await kipiAuth.olderPasskeySignIn()) kipiAuth.go(landsOn);
});`,
    "",
    "Sign in <span>to your record.</span>",
  );
}

function reachOf(selection: Connection["selection"]) {
  if (!selection) return "All notes";
  return selection.notes.length || selection.folders.length || selection.types.length
    ? "Selected notes only"
    : "No notes";
}

const CAN = [
  [
    `<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>`,
    `<b>Starts with ${reachOf(NEW_AGENT_SELECTION).toLowerCase()}.</b> After its first call, choose notes in Connection permissions on your account page.`,
  ],
  [
    `<path d="M3 13h10M4 10.5 11 3.5l1.5 1.5-7 7H4z"/>`,
    "<b>Proposes changes</b>, which wait for you to accept.",
  ],
  [
    `<path d="M8 1.5 13.5 4v4c0 3-2.5 5.5-5.5 6.5C5 13.5 2.5 11 2.5 8V4z"/>`,
    "<b>Needs your passkey</b> for anything on the approval list.",
  ],
];

/**
 * Letting an MCP client into the record. Clerk's authorize step sends the person here once they're signed in (the
 * instance's Paths, "OAuth consent"), with the client's request in the address; Clerk's card does the allowing, and
 * above it the page says what a new connection can do. The card posts to Clerk's Frontend API, which refuses a form
 * whose `Origin` is `null`, hence the referrer policy Clerk asks for. Someone signed out is sent to sign in first.
 */
export function consentPage(): Response {
  return page(
    "Connect an agent",
    `<h2>A new agent</h2><ul class="can">${CAN.map(([icon, text]) => `<li><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${icon}</svg><span>${text}</span></li>`).join("")}</ul>
<div id="consent"></div><p class="note">An agent you connected before keeps what you allowed it. You can disconnect one on your account page, and it stays out until you allow it again there, when it starts over as a new agent.</p><p class="note" id="no-clerk" hidden>A dev session can't connect an agent through sign-in. Use <code>vp run dev:token</code>.</p>`,
    `run(async () => {
  await kipiAuth.ready;
  if (!(await kipiAuth.signedIn())) location.replace("/sign-in?next=" + encodeURIComponent(location.pathname + location.search));
  else if (!kipiAuth.consent(document.getElementById("consent"))) document.getElementById("no-clerk").hidden = false;
})();`,
    `<meta name="referrer" content="strict-origin-when-cross-origin">`,
    "Connect an agent <span>to your record.</span>",
  );
}

const appOf = ({ connection }: Activity) =>
  connection.kind === "oauth" && connection.oauthClientId !== null ? connection.oauthClientId : undefined;

const hostOf = (oauthClientId: string) => connectionName({ kind: "oauth", oauthClientId });

const ADDED = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "long",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
  timeZone: "UTC",
});

const named = (connection: Activity["connection"]) =>
  `<span data-connection="${escape(connection.id)}" data-at="${connection.createdAt}">${escape(connectionName(connection))}</span>`;

export const LABELS = `{
  const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
  const minute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  const rows = [...document.querySelectorAll("#connection-permissions [data-at]")];
  const onDay = (el) => el.textContent + ", connected " + day.format(Number(el.dataset.at));
  const counts = new Map();
  for (const el of rows) counts.set(onDay(el), (counts.get(onDay(el)) ?? 0) + 1);
  const labels = new Map(rows.map((el) => [el.dataset.connection, counts.get(onDay(el)) > 1 ? el.textContent + ", connected " + minute.format(Number(el.dataset.at)) : onDay(el)]));
  for (const el of document.querySelectorAll("[data-connection]")) el.textContent = labels.get(el.dataset.connection) ?? el.textContent;
}`;

export function accountPage(
  email: string | undefined,
  passkeys: ReadonlyArray<ApprovalPasskey>,
  connections: ReadonlyArray<Activity> = [],
  blocked: ReadonlyArray<string> = [],
  github?: GithubSection,
  orcid?: OrcidSection,
  plan?: PlanSection,
  sharing?: SharingSection,
  usage?: UsageSection,
  inCompany = false,
): Response {
  const appRows = connections
    .map(appOf)
    .filter((clientId) => clientId !== undefined)
    .map(
      (
        clientId,
      ) => `<li><span>${escape(hostOf(clientId))}<br><span class="note">${escape(clientId)}</span></span>
<button type="button" class="quiet" data-disconnect="${escape(clientId)}" data-name="${escape(hostOf(clientId))}">Disconnect</button></li>`,
    )
    .join("");
  const blockedRows = blocked
    .map(
      (
        clientId,
      ) => `<li><span>${escape(hostOf(clientId))}<br><span class="note">Disconnected. It can't use your record.</span></span>
<button type="button" class="quiet" data-allow="${escape(clientId)}">Allow again</button></li>`,
    )
    .join("");
  const scopeRows = connections
    .map(({ connection }) => {
      const { sensitive, directReads, companies, level } = connection;
      const id = escape(connection.id);
      const fills = level === "write" && !connection.selection ? " · Can request fills by name" : "";
      const reach = reachOf(connection.selection);
      return `<li><strong>${named(connection)}</strong>
<span class="note">${doesNow(connection)} · ${reach}<br>Sensitive notes ${sensitive ? "on" : "off"} · Direct reads ${directReads ? "on" : "off"}${companies ? " · Works in your companies" : ""}${fills}</span>
<button type="button" class="quiet" data-change>Change what it can do</button>${levelForm(id, escape(connectionName(connection)), connection)}
<button type="button" class="quiet" data-select="${escape(connection.id)}">Choose notes</button>${picker}
<button type="button" data-save hidden>Save access</button>
${connection.kind === "cli" ? `<button type="button" class="quiet" data-laptop="${escape(connection.id)}">Disconnect laptop</button>` : ""}
<button type="button" class="quiet" data-limited-grant="${!!connection.selection}" data-sensitive="${id}" data-on="${!sensitive}">${sensitive ? "Stop it seeing sensitive notes" : "Let it see sensitive notes"}</button>
${sensitive && !connection.selection ? `<button type="button" class="quiet" data-direct="${id}" data-on="${!directReads}">${directReads ? "Stop direct reads" : "Allow direct reads"}</button>` : ""}
${inCompany || companies ? `<button type="button" class="quiet" data-companies="${id}" data-on="${!companies}">${companies ? "Stop it working in your companies" : "Let it work in your companies"}</button>` : ""}
</li>`;
    })
    .join("");
  const activityRows = connections
    .map(({ connection, calls }) => {
      const items = calls.map(
        (call) =>
          `<li><span>${escape(call.tool)}${describeNotes(call)}</span><span class="note">${new Date(call.at).toUTCString()}</span></li>`,
      );
      return `<details><summary>${named(connection)}</summary>${items.length ? `<ul class="activity">${items.join("")}</ul>` : '<p class="note">No calls yet.</p>'}</details>`;
    })
    .join("");
  const githubRows = (github?.installations ?? [])
    .map((i) => {
      const state = i.suspended
        ? "Suspended on GitHub"
        : i.member?.lapsed
          ? 'Your GitHub sign-in ran out, so nothing is read. <a href="/connectors/github/install">Connect again</a>'
          : i.checkedAt
            ? `Checked ${i.checkedAt.toUTCString()}`
            : "Waiting for its first daily check";
      const repos = i.member?.lapsed
        ? ""
        : i.member?.repos.length
          ? `<br><span class="note">Reads the repos you can see: ${i.member.repos.map(escape).join(", ")}</span>`
          : i.member
            ? '<br><span class="note">You can see none of its repos on GitHub, so nothing is read.</span>'
            : "";
      return `<li><span>${escape(i.account || `Installation ${i.id}`)}<br><span class="note">${state} · <a href="https://github.com/apps/${escape(github?.slug ?? "")}/installations/new">Pick repos on GitHub</a></span>${repos}</span>
<button type="button" class="quiet" data-github="${i.id}" data-name="${escape(i.account)}">Disconnect</button></li>`;
    })
    .join("");
  const outcome = github?.outcome ? GITHUB_OUTCOMES[github.outcome] : undefined;
  const githubSection = github
    ? `<section id="github"><h2>GitHub</h2>${outcome ? `<p role="status">${outcome}</p>` : ""}${githubRows ? `<ul>${githubRows}</ul>` : ""}<a href="/connectors/github/install">${githubRows ? "Connect more repos" : "Connect GitHub repos"}</a>
<p class="note">You pick the repos on GitHub. Each one becomes a project for you to accept, private repos as sensitive notes. Stars, language and archived status stay up to date; everything else on a project is yours. On an organization, only the repos you can see there are read, checked again each day.</p></section>`
    : "";
  const orcidOutcome = orcid?.outcome ? ORCID_OUTCOMES[orcid.outcome] : undefined;
  const orcidSection = orcid
    ? `<section id="orcid"><h2>ORCID</h2>${orcidOutcome ? `<p role="status">${orcidOutcome}</p>` : ""}${
        orcid.linked
          ? `<ul><li><span><a href="${escape(orcid.profile)}">${escape(orcid.linked)}</a><br><span class="note">Your verified iD</span></span>
<button type="button" class="quiet" id="orcid-unlink">Unlink</button></li></ul><a href="/connectors/orcid/link">Link again to bring in new works</a>`
          : `<a href="/connectors/orcid/link">Link your ORCID iD</a>`
      }
<p class="note">You sign in to ORCID to prove the iD is yours. Each of your works that isn't in your record yet becomes a paper for you to accept, and a paper whose registry names your iD shows which author you are.</p></section>`
    : "";
  const limits = plan?.view.limits;
  const planSection =
    plan && limits
      ? `<section id="plan"><h2>Plan</h2>${plan.paid && plan.view.plan === "free" ? '<p role="status">Thanks. Pro turns on as soon as Polar confirms the payment, usually within a minute. Reload to see it.</p>' : ""}
<p>${plan.view.plan === "pro" ? "Pro" : "Free"}: ${plan.view.notes}${Number.isFinite(limits.notes) ? ` of ${limits.notes}` : ""} notes, ${megabytes(plan.view.bytes)} of ${megabytes(limits.bytes)} of files.</p>
${
  plan.view.plan === "pro"
    ? '<button type="button" class="quiet" id="billing-portal">Manage billing</button><p class="note">Invoices, your card, and cancelling, on Polar.</p>'
    : '<button type="button" id="billing-checkout">Upgrade to Pro, $6 a month</button><p class="note">Pro has no note limit and holds 10 GB of files. Polar takes the payment and handles tax. Every file you have uploaded counts, deleted ones too.</p>'
}</section>`
      : "";
  const samples = `${sharing?.samples ?? 0} ${sharing?.samples === 1 ? "sample" : "samples"}`;
  const sharingSection = sharing
    ? `<section id="search-sharing"><h2>Help improve search</h2><ul class="scope"><li>${
        sharing.on
          ? `<span>On<br><span class="note">${samples} shared, each kept 30 days. Turning it off deletes them now, with no passkey.</span></span>
<button type="button" class="quiet" data-sharing="false">Turn off</button>`
          : `<span>Off<br><span class="note">Your agents' searches stay in your record. Turning it on needs your passkey.</span></span>
<button type="button" class="quiet" data-sharing="true">Turn on</button>`
      }</li></ul>
<details><summary>What gets shared</summary><p>After each search or ask your agent makes, the Kipi team gets the question, with ID, passport, card and phone numbers, links and logins removed; the title and type of each normal note it found, and how it matched; sensitive notes as their type only; and the notes your agent opened that search missed.</p><p class="note">Never files, note text, field values or secrets. Each sample is kept 30 days, and deleting your account deletes them too.</p></details></section>`
    : "";
  const usageSection = usage
    ? `<section id="usage-sharing"><h2>Help improve Kipi</h2><ul class="scope"><li>${
        usage.on
          ? `<span>On<br><span class="note">${usage.events} ${usage.events === 1 ? "event" : "events"} shared, each kept 90 days. Turning it off deletes them now.</span></span>
<button type="button" class="quiet" data-usage="false">Turn off</button>`
          : `<span>Off<br><span class="note">Nothing about how you or your agents use Kipi is shared.</span></span>
<button type="button" class="quiet" data-usage="true">Turn on</button>`
      }</li></ul>
<details><summary>What gets shared</summary><p>So the Kipi team can see where people get stuck, tied to your account: the pages you open, the controls you press, how long things take, errors, and forms you start and leave. For your agents: which tools they call, whether each call worked, why one failed, and problems they report to the team in their own words, with IDs, links and logins removed.</p><p class="note">Never what you type, what a note says, files or secrets, except a message you write to the team yourself.</p></details></section>`
    : "";
  const places = [
    ["background", "Background", true],
    ["connect-agent", "Connect an agent", true],
    ["connected-apps", "Connected apps", true],
    ["connection-permissions", "What they can do", activityRows !== ""],
    ["activity", "What they did", activityRows !== ""],
    ["passkeys", "Passkeys", true],
    ["sign-in", "Sign-in", true],
    ["emails", "Emails", true],
    ["github", "GitHub", githubSection !== ""],
    ["orcid", "ORCID", orcidSection !== ""],
    ["plan", "Plan", planSection !== ""],
    ["search-sharing", "Improve search", sharingSection !== ""],
    ["usage-sharing", "Improve Kipi", usageSection !== ""],
  ] as const;
  return page(
    "Your account",
    `<p class="who">${email ? `Signed in as ${escape(email)}.` : "Signed in."}</p>
<div class="account"><nav class="index" aria-label="On this page">${places
      .filter(([, , here]) => here)
      .map(([id, label]) => `<a href="#${id}">${label}</a>`)
      .join("")}</nav><div>
<section id="background"><h2>Background</h2><fieldset class="background"><legend>Easy on your eyes, on this device.</legend>
<label><input type="radio" name="background" value="black"><i aria-hidden="true"></i>Black</label>
<label><input type="radio" name="background" value="white"><i aria-hidden="true"></i>Cream</label>
<label><input type="radio" name="background" value="device"><i aria-hidden="true"></i>Like my device</label></fieldset></section>
<section id="connect-agent"><h2>Connect an agent</h2>
<p>A new agent sees nothing until you choose notes for it, and its changes wait for you. Grades, scores and IDs stay hidden until your passkey allows them. Passwords and ID numbers need a separate yes.</p>
<div class="agents">
<a id="connect-claude" target="_blank" rel="noopener noreferrer">Claude<span>Open prefilled form ↗</span></a>
<a id="connect-codex">Codex<span>Open setup prompt ↗</span></a>
<button type="button" id="connect-antigravity">Antigravity<span>Copy CLI command</span></button>
<a id="connect-grok" href="https://grok.com/connectors" target="_blank" rel="noopener noreferrer">Grok<span>Copy URL and open ↗</span></a>
</div>
<p id="copy-status" class="note" role="status"></p>
<label for="mcp-url">Remote MCP URL</label><input id="mcp-url" readonly aria-describedby="copy-status">
<button type="button" class="quiet" id="copy-mcp">Copy MCP URL</button>
<ol class="steps"><li>Connect it above, then ask it to run Kipi describe.</li><li><a id="reload-connections" href="/account#connected-apps">Reload connections and permissions</a>, and choose the notes it can see.</li><li><a href="/record">Return to your record</a>. What it suggests shows up on Today.</li></ol>
<p class="note">By default the Kipi team gets redacted search questions, note titles and result types, and how you and your agents use Kipi, never what a note says. Turn off <a href="#search-sharing">Help improve search</a> or <a href="#usage-sharing">Help improve Kipi</a> to stop and delete it.</p>
<h3>Step by step</h3>
<details><summary>Claude web or desktop</summary><p>Open Customize → Connectors in Claude, add a custom connector, and paste the URL above. Choose OAuth sign-in and “Claude’s OAuth client (CIMD)”, then connect and authorize Kipi. Enable the connector in your chat. Your organization may need to allow custom connectors first.</p><a href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp">Claude connector guide</a></details>
<details><summary>Claude Code</summary><p>Run this in your terminal:</p><pre><code id="claude-command"></code></pre><p>In Claude Code, open <code>/mcp</code> and authenticate Kipi in the browser.</p><a href="https://code.claude.com/docs/en/mcp">Claude Code MCP guide</a></details>
<details><summary>Codex</summary><p>Review and send the setup prompt in the desktop app, or run these commands in your terminal:</p><pre><code id="codex-command"></code></pre><p>Complete the browser authorization, then start a new Codex session.</p><a href="https://developers.openai.com/codex/mcp">Codex MCP guide</a></details>
<details id="antigravity-setup"><summary>Antigravity</summary><p>Run this in your terminal:</p><pre><code id="antigravity-command"></code></pre><p>Then open <code>/mcp</code> in the Antigravity CLI, choose kipi, choose Authenticate, sign in to Kipi in the browser, and paste the code it shows back into Antigravity. In the Antigravity app or IDE (2.6.0 or later), add <code>"kipi": { "serverUrl": "&lt;the URL above&gt;" }</code> under <code>mcpServers</code> in its MCP config file (app: Customizations → Installed → MCP Servers → Copy Config File Path; IDE: Manage MCP Servers → View raw config), then sign in when Antigravity asks (in the app: Authenticate next to kipi, then paste the code). Remote Agents can't sign in to Kipi; use Antigravity on your own computer.</p><a href="https://antigravity.google/docs/mcp">Antigravity MCP guide</a></details>
<details><summary>Grok and Grok Bot</summary><p>On Grok web, choose Add a custom connector, name it Kipi and paste the remote MCP URL.</p><p>In Grok Bot, add a custom remote MCP server using the URL above and complete OAuth sign-in. Grok Bot documents support for Streamable HTTP and OAuth with a client metadata URL (CIMD), which Kipi uses. Availability depends on your Grok client; other bots may need an MCP-capable client or bridge.</p><a href="https://docs.grok.com/grok-bot/mcp">Grok Bot MCP support</a></details>
<details><summary>Other MCP client or local stdio</summary><p>For remote connections, use the URL above with Streamable HTTP and OAuth. Kipi requires a client that identifies itself with a client metadata URL (CIMD). If your client cannot do that, use the local stdio bridge below.</p><p>For a client that launches local commands, install the Kipi CLI, then sign in once:</p><pre><code id="login-command"></code></pre><p>Configure its stdio server command as <code>kipi</code> with arguments <code>mcp serve</code>. The CLI uses your saved sign-in. Online it forwards to your record; offline reads use your last synced local copy and writes are refused.</p></details>
<p class="note">Setup and authorization need an internet connection. Cloud agents cannot reach a localhost URL; use your deployed Kipi site.</p>
</section>
<section id="connected-apps"><h2>Connected apps</h2>${appRows || blockedRows ? `<ul>${appRows}${blockedRows}</ul>` : '<p>No remote MCP apps connected yet. <a href="#connect-agent">Choose an agent above</a> to get started.</p>'}${activityRows ? '<p><a href="#connection-permissions">Connection permissions and recent activity</a></p>' : ""}<p class="note">A disconnected app can't use your record at all until you allow it again. Then it starts from nothing: it can propose changes, sees no sensitive notes (grades, test scores, IDs, health, money, family), and asks you for anything more.</p></section>
${
  activityRows
    ? `<section id="connection-permissions"><h2>What your connections can see and do</h2><p>Sensitive access covers notes and eligible files. Even if you granted it before, each connection needs separate passkey approval to read saved secrets directly.</p>
<p class="note">Selections turn off direct reads and named fills. Letting a connection see or do more needs your passkey. Offline devices update on reconnect. Prior downloads and chats can remain.</p>
<ul class="scope">${scopeRows}</ul>
<p class="note">For a fill by name, press Fill on the saved domain. The extension puts the value in the form without showing it to the agent.</p>
<p class="note">Direct reads send eligible values to the agent’s model. Stop them at any time and keep note access. Stopping sensitive access also stops direct reads.</p></section>
<section id="activity"><h2>What your connections did</h2>${activityRows}<p class="note">The last 50 entries show calls, direct read decisions and secrets read by name. Background filing is marked.</p></section>`
    : ""
}
<section id="passkeys"><h2>Passkeys</h2><p class="note">Use your Kipi passkeys to sign in and approve changes.</p>${
      passkeys.length
        ? `<ul>${passkeys
            .map(
              (passkey) =>
                `<li><span>Added ${ADDED.format(passkey.addedAt)}</span>
<button type="button" class="quiet" data-passkey="${escape(passkey.credentialId)}">Remove</button></li>`,
            )
            .join("")}</ul>`
        : `<p role="status">You have no Kipi passkey yet. Add one here, or your first approval makes one.</p>`
    }<button type="button" id="add-passkey">Add a passkey on this device</button>
<p class="note">If your old passkey only signed you in, use it or your email to get in, then add a Kipi passkey. After that, use your Kipi passkey for both.</p></section>
<section id="sign-in"><h2>Sign-in</h2><button type="button" class="quiet" id="manage">Manage sign-in</button></section>
<section id="emails"><h2>Emails</h2><p>Expiry reminders and the weekly questions email each have a switch. <a href="/emails">Change your emails</a></p></section>
${githubSection}
${orcidSection}
${planSection}
${sharingSection}
${usageSection}
<section><button type="button" class="quiet" id="sign-out">Sign out</button></section></div></div>`,
    `const KEY = "kipi:theme";
let kept = "device";
try { kept = localStorage.getItem(KEY) ?? "device"; } catch {}
for (const choice of document.getElementsByName("background")) {
  choice.checked = choice.value === kept;
  choice.onchange = () => {
    try {
      if (choice.value === "device") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, choice.value);
    } catch {}
    const light = choice.value === "device" ? matchMedia("(prefers-color-scheme: light)").matches : choice.value === "white";
    document.documentElement.toggleAttribute("data-theme", light);
    if (light) document.documentElement.dataset.theme = "white";
    document.querySelector("meta[name=theme-color]").content = light ? "#f6f1e6" : "#000000";
  };
}
document.getElementById("reload-connections").onclick = (event) => {
  event.preventDefault();
  location.hash = "connected-apps";
  location.reload();
};
const mcpUrl = location.origin + "/mcp";
document.getElementById("mcp-url").value = mcpUrl;
document.getElementById("claude-command").textContent = "claude mcp add --transport http kipi " + mcpUrl;
const codexCommand = "codex mcp add kipi --url " + mcpUrl;
const agyCommand = "agy mcp add kipi " + mcpUrl;
document.getElementById("codex-command").textContent = codexCommand + "\\ncodex mcp login kipi";
document.getElementById("antigravity-command").textContent = agyCommand;
document.getElementById("login-command").textContent = "kipi login --server " + location.origin;
document.getElementById("connect-claude").href = "https://claude.ai/customize/connectors?" +
  new URLSearchParams({ modal: "add-custom-connector", connectorName: "Kipi", connectorUrl: mcpUrl });
document.getElementById("connect-codex").href = "codex://new?" + new URLSearchParams({
  prompt: "Help me connect Kipi to Codex. If kipi is not configured, run " + codexCommand +
    " and guide me through browser sign-in. Do not replace an existing connection."
});
const copyStatus = document.getElementById("copy-status");
async function copyMcp() {
  try {
    await navigator.clipboard.writeText(mcpUrl);
    copyStatus.textContent = "Copied MCP URL. Paste it in your agent to connect.";
  } catch {
    document.getElementById("mcp-url").select();
    copyStatus.textContent = "Copy was blocked. Copy the selected URL manually.";
  }
}
document.getElementById("copy-mcp").onclick = copyMcp;
// Let the link open normally while the clipboard request still has user activation.
document.getElementById("connect-grok").onclick = copyMcp;
document.getElementById("connect-antigravity").onclick = async () => {
  const setup = document.getElementById("antigravity-setup");
  setup.open = true;
  try {
    await navigator.clipboard.writeText(agyCommand);
    copyStatus.textContent = "Command copied. Run it in your terminal, then open /mcp in Antigravity to authenticate.";
  } catch {
    copyStatus.textContent = "Copy was blocked. Copy the command under Antigravity manually.";
    setup.scrollIntoView({ block: "nearest" });
  }
};
document.getElementById("manage").onclick = run(async () => {
  await kipiAuth.ready;
  if (!kipiAuth.manage()) throw new Error("A dev session has no sign-in to manage.");
});
document.getElementById("add-passkey").onclick = run(async () => {
  await kipiAuth.ready;
  if (!(await kipiAuth.addPasskey())) throw new Error("No passkey was added.");
  location.reload();
});
for (const button of document.querySelectorAll("[data-passkey]")) {
  button.onclick = run(async () => {
    if (!confirm("Remove this passkey? It can't sign in or approve anything after this. Remove it from your device's passkeys too.")) return;
    const remove = () => fetch("/account/passkeys/remove", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credentialId: button.dataset.passkey }) });
    let res = await remove();
    // One that can approve goes only with a passkey check just now.
    if (res.status === 403 && (await res.clone().json().catch(() => ({}))).needsPasskey) {
      await kipiAuth.ready;
      if (!(await kipiAuth.passkey())) throw new Error("No passkey answered, so it wasn't removed.");
      res = await remove();
    }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Couldn't remove it. Try again.");
    location.reload();
  });
}
for (const button of document.querySelectorAll("[data-disconnect]")) {
  button.onclick = run(async () => {
    if (!confirm("Disconnect " + button.dataset.name + "? It loses everything you granted it, and can't use your record until you allow it again.")) return;
    const res = await fetch("/api/apps/disconnect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: button.dataset.disconnect }) });
    if (!res.ok) throw new Error("Couldn't disconnect. Try again.");
    location.reload();
  });
}
${LABELS}
${editLevels}
${editSelection}
for (const button of document.querySelectorAll("[data-sensitive], [data-direct], [data-companies]")) {
  button.onclick = run(async () => {
    const on = button.dataset.on === "true";
    const name = button.closest("li").querySelector("[data-connection]").textContent;
    const { direct, companies } = button.dataset;
    const effect = companies
      ? "work in your companies? It reads and changes each one as you, within your role there and what you let it do here."
      : direct
      ? "read saved secrets directly? Its model can receive passwords, including those set to ask before filling, without another prompt or a domain check. Identity numbers stay masked and Never entries stay private. File access and named fills stay the same."
      : button.dataset.limitedGrant==="true" ? "see sensitive notes and eligible file text within this selection? Secrets stay private." : "see all sensitive notes, including grades, test scores, IDs and eligible file text, and list secret names? This keeps direct reads off. Named fills stay the same.";
    if (on && !confirm("Let " + name + " " + effect)) return;
    const path = "/api/connections/" + encodeURIComponent(companies ?? direct ?? button.dataset.sensitive) + (companies ? "/companies" : direct ? "/directReads" : "/sensitive");
    const send = (challenge) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(challenge === undefined ? { on } : { on, challenge }) });
    let res = await send();
    // Letting it is a grant: the record names the exact change, and the person's passkey signs that.
    if (res.status === 409) {
      const { challenge } = await res.json();
      await kipiAuth.ready;
      if (!(await kipiAuth.passkey(challenge))) throw new Error("No passkey answered, so nothing changed.");
      res = await send(challenge);
    }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "That didn't save. Try again.");
    location.reload();
  });
}
for (const button of document.querySelectorAll("[data-sharing]")) {
  button.onclick = run(async () => {
    const on = button.dataset.sharing === "true";
    if (!on && !confirm("Turn off Help improve search? Every sample already shared is deleted now.")) return;
    const send = (challenge) => fetch("/api/search-sharing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(challenge === undefined ? { on } : { on, challenge }) });
    let res = await send();
    // Turning it on lets the record's searches out: the record names that change, and the person's passkey signs it.
    if (res.status === 409) {
      const { challenge } = await res.json();
      await kipiAuth.ready;
      if (!(await kipiAuth.passkey(challenge))) throw new Error("No passkey answered, so nothing changed.");
      res = await send(challenge);
    }
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "That didn't save. Try again.");
    location.reload();
  });
}
for (const button of document.querySelectorAll("[data-usage]")) {
  button.onclick = run(async () => {
    const on = button.dataset.usage === "true";
    if (!on && !confirm("Turn off Help improve Kipi? Everything already shared, messages to the team included, is deleted now.")) return;
    const res = await fetch("/api/usage-sharing", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "That didn't save. Try again.");
    location.reload();
  });
}
for (const button of document.querySelectorAll("[data-allow]")) {
  button.onclick = run(async () => {
    const res = await fetch("/api/apps/allow", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: button.dataset.allow }) });
    if (!res.ok) throw new Error("Couldn't allow it. Try again.");
    location.reload();
  });
}
for (const button of document.querySelectorAll("[data-github]")) {
  button.onclick = run(async () => {
    if (!confirm("Stop reading " + button.dataset.name + "'s repos? Your projects stay as they are. To remove the app from GitHub too, do it on GitHub.")) return;
    const res = await fetch("/connectors/github/disconnect", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ installationId: Number(button.dataset.github) }) });
    if (!res.ok) throw new Error("Couldn't disconnect. Try again.");
    location.reload();
  });
}
for (const [id, path] of [["billing-checkout", "/billing/checkout"], ["billing-portal", "/billing/portal"]]) {
  const button = document.getElementById(id);
  if (button) button.onclick = run(async () => {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    if (!res.ok) throw new Error("Couldn't reach Polar. Try again.");
    location.href = (await res.json()).url;
  });
}
const orcidUnlink = document.getElementById("orcid-unlink");
if (orcidUnlink) orcidUnlink.onclick = run(async () => {
  if (!confirm("Unlink your ORCID iD? Your papers stay, without the author positions it gave them.")) return;
  const res = await fetch("/connectors/orcid/unlink", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  if (!res.ok) throw new Error("Couldn't unlink. Try again.");
  location.href = "/account";
});
document.getElementById("sign-out").onclick = run(async () => {
  await kipiAuth.ready;
  await kipiAuth.signOut();
  // The site's copy of the record (apps/web/src/record.ts) leaves with the session. Every open tab of the site
  // closes its socket and its connection to the copy first; one that doesn't answer in a few seconds (an old
  // build) keeps it until it closes, when the deletion still queued here goes through.
  try { new BroadcastChannel("kipi:session").postMessage("signed-out"); } catch {}
  try { localStorage.removeItem("kipi:user"); } catch {}
  const names = ((await indexedDB.databases?.()) ?? []).map((db) => db.name).filter((name) => name?.startsWith("kipi:"));
  await Promise.all(names.map((name) => new Promise((done) => {
    const deleting = indexedDB.deleteDatabase(name);
    deleting.onsuccess = deleting.onerror = done;
    deleting.onblocked = () => setTimeout(done, 3000);
  })));
  location.href = "/sign-in";
});`,
    "",
    "Your account",
    true,
  );
}

const GITHUB_OUTCOMES: Readonly<Record<string, string>> = {
  connected: "GitHub is connected. Its repos wait for you as projects to accept.",
  requested:
    "Your organization's owner has to approve the app on GitHub first. Connect again once they have.",
  failed:
    "That didn't connect. Start again from Connect GitHub repos, signed in to GitHub as the account that has the repos.",
};

const ORCID_OUTCOMES: Readonly<Record<string, string>> = {
  linked: "ORCID is linked. Works that aren't in your record yet wait for you as papers to accept.",
  denied: "ORCID wasn't linked: you didn't allow it on ORCID.",
  failed: "That didn't link. Start again from Link your ORCID iD.",
};

export interface PlanSection {
  readonly view: PlanView;
  readonly paid: boolean;
}

const megabytes = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${Number((bytes / 1024 ** 3).toFixed(1))} GB`
    : `${Number((bytes / 1024 ** 2).toFixed(1))} MB`;

export interface SharingSection {
  readonly on: boolean;
  readonly samples: number;
}

/** "Help improve Kipi" (usage.ts): whether it's on, and how many events are kept now. */
export interface UsageSection {
  readonly on: boolean;
  readonly events: number;
}

export interface OrcidSection {
  readonly linked: string | null;
  readonly profile: string;
  readonly outcome?: string | null;
}

export interface GithubSection {
  readonly slug: string;
  readonly outcome?: string | null;
  readonly installations: ReadonlyArray<{
    readonly id: number;
    readonly account: string;
    readonly checkedAt: Date | null;
    readonly suspended: boolean;
    readonly member?: { readonly repos: ReadonlyArray<string>; readonly lapsed: boolean };
  }>;
}

export interface Activity {
  readonly connection: Pick<
    Connection,
    | "id"
    | "kind"
    | "oauthClientId"
    | "level"
    | "sensitive"
    | "directReads"
    | "companies"
    | "holdDays"
    | "rev"
    | "createdAt"
    | "selection"
  >;
  readonly calls: ReadonlyArray<AuditCall>;
}

function describeNotes(call: AuditCall): string {
  const paths = call.notes.map((note) => note.path ?? "a deleted note");
  const shown = paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");
  return (
    (shown ? `: ${escape(shown)}` : "") +
    (call.approvalId ? ' <span class="note">with your approval</span>' : "") +
    (call.background ? ' <span class="note">by background filing</span>' : "")
  );
}

export interface CliLoginOptions {
  email: string | undefined;
  device: string;
  port: number;
  state: string;
}

export function cliLoginPage({ email, device, port, state }: CliLoginOptions): Response {
  return page(
    "Connect a laptop",
    `<p>The <strong>kipi</strong> command on <strong>${escape(device)}</strong> wants to sync your Kipi record.</p>
<p class="note">Continue only if you just ran <code>kipi login</code>. It won't see your sensitive notes unless you allow it.${email ? ` You're signed in as ${escape(email)}.` : ""}</p>
<form method="post"><input type="hidden" name="port" value="${port}"><input type="hidden" name="state" value="${escape(state)}"><input type="hidden" name="device" value="${escape(device)}">
<input type="hidden" name="selection">${picker}<button disabled>Connect</button></form>`,
    `${choose}
run(async()=>{
  const form=document.querySelector("form");
  const {value}=await choose(form.querySelector(".picker"),"/api/selection");
  form.onsubmit=()=>{form.elements.selection.value=JSON.stringify(value());};
  form.querySelector("button").disabled=false;
})();`,
  );
}

export function cliLoginDone({
  port,
  state,
  token,
}: Omit<CliLoginOptions, "email" | "device"> & { token: string }) {
  return page(
    "Connect a laptop",
    `<p>Handing the connection to your terminal…</p>
<form id="hand" method="post" action="http://127.0.0.1:${port}/callback"><input type="hidden" name="state" value="${escape(state)}"><input type="hidden" name="token" value="${escape(token)}">
<noscript><button>Continue</button></noscript></form>`,
    `document.getElementById("hand").submit();`,
  );
}

export const cliLoginInvalid = () =>
  new Response("This link isn't one kipi login made. Run kipi login again in your terminal.", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

/** Clerk's script and the components it shows, which it ships apart and hands to each other by an internal call. */
const CLERK_JS = "6.48.1";
const CLERK_UI = "1.46.0";

export function authScript(mode: {
  readonly dev: boolean;
  readonly clerk?: { key: string; frontendApi: string };
}) {
  const none = `{
    ready: Promise.resolve(),
    signedIn: async () => ${mode.dev},
    fresh: async () => {},
    passkey: async (action) => ${mode.dev ? '(await fetch("/dev/passkey", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(action === undefined ? {} : { action }) })).ok' : "false"},
    addPasskey: async () => false,
    signOut: async () => { ${mode.dev ? 'await fetch("/dev/sign-out", { method: "POST" });' : ""} },
    signIn: () => false,
    passkeySignIn: async () => false,
    olderPasskeySignIn: async () => false,
    manage: () => false,
    consent: () => false,
    // Clerk's authorize step would find no Clerk session for a dev one and send it straight back here, forever.
    go: (url) => {
      if (new URL(url, location.href).origin !== location.origin) throw new Error("A dev session can't sign an agent in. Use vp run dev:token.");
      location.replace(url);
    },
  }`;
  const clerk =
    mode.clerk &&
    `(() => {
    const load = (src, key) => new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = ${JSON.stringify(`${mode.clerk.frontendApi}/npm/@clerk/`)} + src;
      script.async = true;
      script.crossOrigin = "anonymous";
      if (key) script.dataset.clerkPublishableKey = key;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Couldn't load sign-in. Check your connection and reload."));
      document.head.append(script);
    });
    const ready = Promise.all([
      load(${JSON.stringify(`ui@${CLERK_UI}/dist/ui.browser.js`)}),
      load(${JSON.stringify(`clerk-js@${CLERK_JS}/dist/clerk.browser.js`)}, ${JSON.stringify(mode.clerk.key)}),
    ]).then(() => {
      // Clerk's form asks this before it opens a passkey autofill request, which it would hold open for good: unmounting
      // the form doesn't abort it, and a browser refuses a second passkey request, so the button above would fail.
      window.Clerk.__internal_isWebAuthnAutofillSupported = async () => false;
      return window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
    });
    const fresh = async (force) => { await ready; await window.Clerk.session?.getToken({ skipCache: force === true }); };
    // One step of a ceremony with the Worker (index.ts, /account/passkeys/*).
    const ask = async (step, body) => {
      await fresh();
      const res = await fetch("/account/passkeys/" + step, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(answer.error ?? "Your passkey couldn't be checked. Try again.");
      return answer;
    };
    // The person cancelling the device's prompt is an answer, not an error.
    const prompt = (make) => make().catch((error) => { if (error?.name === "NotAllowedError") return null; throw error; });
    // WebAuthn's JSON helpers where the browser has them (Chrome 129, Safari 18.4, Firefox 119), by hand where not.
    const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
    const withIds = (list) => list?.map((credential) => ({ ...credential, id: bytes(credential.id) }));
    const creation = (options) => PublicKeyCredential.parseCreationOptionsFromJSON?.(options)
      ?? { ...options, challenge: bytes(options.challenge), user: { ...options.user, id: bytes(options.user.id) }, excludeCredentials: withIds(options.excludeCredentials) };
    const request = (options) => PublicKeyCredential.parseRequestOptionsFromJSON?.(options)
      ?? { ...options, challenge: bytes(options.challenge), allowCredentials: withIds(options.allowCredentials) };
    const json = (credential) => {
      if (typeof credential.toJSON === "function") return credential.toJSON();
      const { response } = credential;
      return {
        id: credential.id, rawId: text(credential.rawId), type: credential.type, clientExtensionResults: {},
        response: "attestationObject" in response
          ? { clientDataJSON: text(response.clientDataJSON), attestationObject: text(response.attestationObject), transports: response.getTransports?.() ?? [] }
          : { clientDataJSON: text(response.clientDataJSON), authenticatorData: text(response.authenticatorData), signature: text(response.signature), ...(response.userHandle && { userHandle: text(response.userHandle) }) },
      };
    };
    const register = async (options) => {
      const made = await prompt(() => navigator.credentials.create({ publicKey: creation(options) }));
      if (!made) return false;
      await ask("add", { response: json(made) });
      return true;
    };
    const addPasskey = async () => {
      const { options } = await ask("options", { purpose: "add" });
      return register(options);
    };
    // A sign-in Clerk finished starts its session here.
    const finish = async (signIn) => {
      // A ticket is the first factor only: an account with a second factor signs in by email and that factor instead.
      if (signIn.status !== "complete") throw new Error("Your account needs another sign-in step. Sign in with email below.");
      await window.Clerk.setActive({ session: signIn.createdSessionId });
      return true;
    };
    // Clerk's form comes down while a passkey signs in, so it can't act on that sign-in, and goes back up if it didn't.
    // A second press while one runs does nothing.
    let form;
    let busy = false;
    const showForm = () => form && window.Clerk.mountSignIn(form.element, form.props);
    const withoutForm = async (ceremony) => {
      if (busy) return false;
      busy = true;
      try {
        await ready;
        if (form) window.Clerk.unmountSignIn(form.element);
        let signedIn = false;
        try {
          signedIn = await ceremony();
          return signedIn;
        } finally {
          if (!signedIn) showForm();
        }
      } finally {
        busy = false;
      }
    };
    // Clerk's cards in the page's own colours. It mixes shades from them, so it needs values, not var(--bg).
    const skin = (elements) => {
      const page = getComputedStyle(document.documentElement);
      const of = (name) => page.getPropertyValue(name).trim();
      return {
        variables: {
          colorBackground: of("--raised"), colorForeground: of("--fg"), colorMutedForeground: of("--muted"),
          colorPrimary: of("--accent"), colorPrimaryForeground: of("--on-accent"), colorNeutral: of("--fg"),
          colorInput: of("--input"), colorInputForeground: of("--fg"), colorDanger: of("--danger"),
          borderRadius: "0.75rem", fontFamily: '"Funnel Sans Variable", system-ui, sans-serif',
        },
        elements,
      };
    };
    return {
      ready,
      signedIn: async () => { await ready; return Boolean(window.Clerk.session); },
      fresh,
      passkey: async (action) => {
        const { options, registration } = await ask("options", { purpose: "check", action });
        if (registration) return register(registration);
        const signed = await prompt(() => navigator.credentials.get({ publicKey: request(options) }));
        if (!signed) return false;
        await ask("check", { response: json(signed) });
        return true;
      },
      addPasskey,
      signOut: async () => { await ready; await window.Clerk.signOut(); },
      signIn: (element, landsOn) => {
        // It lands on landsOn (from landing), never on a redirect_url in the address, which Clerk would follow itself.
        // Without Clerk's own "Use passkey instead": "Use an older passkey on this browser" above is that, and points a
        // Kipi passkey to the right button.
        form = { element, props: { forceRedirectUrl: landsOn, signUpForceRedirectUrl: landsOn, withSignUp: true, appearance: skin({ rootBox: { width: "100%" }, cardBox: { width: "100%" }, footerAction__usePasskey: { display: "none" } }) } };
        showForm();
        return true;
      },
      passkeySignIn: () => withoutForm(async () => {
        const step = async (name, body) => {
          const res = await fetch("/sign-in/passkey/" + name, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          const answer = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(answer.error ?? "Your passkey couldn't sign you in. Try again.");
          return answer;
        };
        const { options } = await step("options", {});
        const signed = await prompt(() => navigator.credentials.get({ publicKey: request(options) }));
        if (!signed) return false;
        const { ticket } = await step("check", { response: json(signed) });
        return finish(await window.Clerk.client.signIn.create({ strategy: "ticket", ticket }));
      }),
      olderPasskeySignIn: () => withoutForm(async () => {
        const signIn = await window.Clerk.client.signIn.authenticateWithPasskey({ flow: "discoverable" }).catch((error) => {
          if (error?.code === "passkey_retrieval_cancelled") return null;
          // Most likely a Kipi passkey for the same site, which the device offers here too.
          throw new Error("That passkey couldn't sign you in this way. If it's a Kipi passkey, press \\"Sign in with your passkey\\".");
        });
        return signIn ? finish(signIn) : false;
      }),
      // Clerk's consent card for the MCP client its authorize step sent here: it reads the request from the address and
      // posts the answer to Clerk itself. As wide as the page's column, not Clerk's 25rem.
      consent: (element) => { window.Clerk.mountOAuthConsent(element, { appearance: skin({ cardBox: { width: "100%" } }) }); return true; },
      go: (url) => location.replace(window.Clerk.buildUrlWithAuth(url)),
      // Clerk's profile, without its button to add a Clerk passkey, which would be a second one that approves nothing.
      // Its list stays, so an older one can be removed.
      manage: () => { window.Clerk.openUserProfile({ appearance: skin({ profileSectionPrimaryButton__passkeys: { display: "none" } }) }); return true; },
    };
  })()`;
  return new Response(`window.kipiAuth = ${mode.dev || !clerk ? none : clerk};\n`, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
