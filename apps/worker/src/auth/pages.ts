import { choose, picker } from "./selection.ts";

export const escape = (text: string) => text.replaceAll(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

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

const icon = (path: string) =>
  `<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="${path}"/></svg>`;

/** The site's places, as its own bars have them (apps/web/src/places.ts): in words on top, and on a phone in a bar at
 * the bottom, with Add among them and Find beside. Adding and finding are the site's to do, so each opens there. */
const PLACES = [
  {
    to: "/",
    label: "Home",
    icon: "M219.31,108.68l-80-80a16,16,0,0,0-22.62,0l-80,80A15.87,15.87,0,0,0,32,120v96a8,8,0,0,0,8,8h64a8,8,0,0,0,8-8V160h32v56a8,8,0,0,0,8,8h64a8,8,0,0,0,8-8V120A15.87,15.87,0,0,0,219.31,108.68ZM208,208H160V152a8,8,0,0,0-8-8H104a8,8,0,0,0-8,8v56H48V120l80-80,80,80Z",
  },
  {
    to: "/today",
    label: "Needs you",
    icon: "M208,32H48A16,16,0,0,0,32,48V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V48A16,16,0,0,0,208,32Zm0,16V152h-28.7A15.86,15.86,0,0,0,168,156.69L148.69,176H107.31L88,156.69A15.86,15.86,0,0,0,76.69,152H48V48Zm0,160H48V168H76.69L96,187.31A15.86,15.86,0,0,0,107.31,192h41.38A15.86,15.86,0,0,0,160,187.31L179.31,168H208v40Z",
  },
  {
    to: "/files",
    label: "Files",
    icon: "M213.66,66.34l-40-40A8,8,0,0,0,168,24H88A16,16,0,0,0,72,40V56H56A16,16,0,0,0,40,72V216a16,16,0,0,0,16,16H168a16,16,0,0,0,16-16V200h16a16,16,0,0,0,16-16V72A8,8,0,0,0,213.66,66.34ZM168,216H56V72h76.69L168,107.31v84.53c0,.06,0,.11,0,.16s0,.1,0,.16V216Zm32-32H184V104a8,8,0,0,0-2.34-5.66l-40-40A8,8,0,0,0,136,56H88V40h76.69L200,75.31Zm-56-32a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16h48A8,8,0,0,1,144,152Zm0,32a8,8,0,0,1-8,8H88a8,8,0,0,1,0-16h48A8,8,0,0,1,144,184Z",
  },
  { to: "/diary", label: "Diary" },
] as const;
const ADD =
  "M228,128a12,12,0,0,1-12,12H140v76a12,12,0,0,1-24,0V140H40a12,12,0,0,1,0-24h76V40a12,12,0,0,1,24,0v76h76A12,12,0,0,1,228,128Z";
const FIND =
  "M232.49,215.51,185,168a92.12,92.12,0,1,0-17,17l47.53,47.54a12,12,0,0,0,17-17ZM44,112a68,68,0,1,1,68,68A68.07,68.07,0,0,1,44,112Z";
const YOU =
  "M230.92,212c-15.23-26.33-38.7-45.21-66.09-54.16a72,72,0,1,0-73.66,0C63.78,166.78,40.31,185.66,25.08,212a8,8,0,1,0,13.85,8c18.84-32.56,52.14-52,89.07-52s70.23,19.44,89.07,52a8,8,0,1,0,13.85-8ZM72,96a56,56,0,1,1,56,56A56.06,56.06,0,0,1,72,96Z";
const HEADER = `<nav aria-label="Main">${PLACES.map(({ to, label }) => `<a href="${to}">${label}</a>`).join("")}</nav><span class="tools"><a href="/#find">${icon(FIND)}Find anything</a><a class="add" href="/#add">${icon(ADD)}Add</a></span><a class="corner" href="/settings" aria-label="Settings">${icon(YOU)}</a>`;
const BACK = `<a class="back" href="/settings">${icon("M228,128a12,12,0,0,1-12,12H69l51.52,51.51a12,12,0,0,1-17,17l-72-72a12,12,0,0,1,0-17l72-72a12,12,0,0,1,17,17L69,116H216A12,12,0,0,1,228,128Z")}Settings</a>`;
/** Add stands in the middle, where the diary is not: on a phone Home leads there. */
const TABS = `<nav class="tabs" aria-label="Main, at the bottom"><div>${PLACES.map((place) =>
  "icon" in place ? `<a href="${place.to}">${icon(place.icon)}${place.label}</a>` : "",
)
  .toSpliced(2, 0, `<a class="add" href="/#add">${icon(ADD)}Add</a>`)
  .join("")}</div><a class="find" href="/#find" aria-label="Find">${icon(FIND)}</a></nav>`;

interface Page {
  readonly title: string;
  readonly body: string;
  readonly script: string;
  readonly head?: string;
  readonly heading?: string;
  readonly styles?: string;
  /** Signed in, so the site's places are in the bar, and Settings is the way back. */
  readonly places?: boolean;
}

export const page = ({
  title,
  body,
  script,
  head = "",
  heading = title,
  styles = "",
  places = false,
}: Page) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Kipi</title><meta name="theme-color" content="#000000"><script src="/theme.js"></script><link rel="stylesheet" href="/fonts.css">${head}
<style>
:root{--bg:#000;--raised:#131313;--input:#1c1c1c;--hover:#262626;--line:#262626;--line-2:#3a3a3a;--fg:#fff;--muted:#a3a3a3;--faint:#949494;--accent:#fff;--on-accent:#000;--danger:#ff9a8c;--ink:#000;--shadow:rgb(0 0 0/.5);--ease:cubic-bezier(.23,1,.32,1);--mono:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;--display:"Funnel Display Variable",system-ui,sans-serif;color-scheme:dark}
[data-theme=white]{--bg:#f6f1e6;--raised:#fffaf0;--input:#ebe3d2;--hover:#e1d7c2;--line:#ddd3be;--line-2:#bfb39a;--fg:#211c14;--muted:#5e5546;--faint:#6a604f;--accent:#211c14;--on-accent:#fffaf0;--danger:#a62b1f;--shadow:rgb(66 50 20/.18);color-scheme:light}
*{box-sizing:border-box}[hidden],input[type=hidden]{display:none!important}
body{margin:0;min-height:100dvh;display:flex;flex-direction:column;font:16px/1.5 "Funnel Sans Variable",system-ui,sans-serif;color:var(--fg);background:var(--bg);-webkit-font-smoothing:antialiased}
[data-theme=white] body{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.8' numOctaves='2'/%3E%3CfeColorMatrix values='0 0 0 0 .35 0 0 0 0 .27 0 0 0 0 .12 0 0 0 .055 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E")}
header,footer{display:flex;align-items:center;padding:12px max(24px,50% - 656px)}
header a{display:flex;align-items:center;gap:9px;min-height:44px;font:600 20px var(--display);letter-spacing:-.03em;color:inherit;text-decoration:none}header svg{width:30px;height:30px}
header nav{display:flex;margin-left:10px}header nav a{padding:0 15px;border-radius:99px;font:500 16px "Funnel Sans Variable",system-ui,sans-serif;letter-spacing:0;color:var(--muted)}header nav a:hover{color:var(--fg)}.tools{display:flex;gap:8px;margin-left:auto}header .tools a{padding:0 16px;border-radius:99px;font:500 16px "Funnel Sans Variable",system-ui,sans-serif;letter-spacing:0;color:var(--muted);background:var(--raised)}header .tools .add{gap:7px;padding-left:14px;font-weight:600;color:var(--fg);background:var(--input)}header .tools svg{width:17px;height:17px}header .tools a{gap:9px}header .corner{justify-content:center;width:44px;color:var(--muted)}header .corner svg{width:24px;height:24px}
main{width:100%;max-width:calc(36rem + 32px);margin:clamp(1.5rem,8vh,6rem) auto 4rem;padding:0 16px}
footer{margin-top:auto;justify-content:flex-end;font-size:15px}footer a{color:var(--faint);text-decoration:none}
.in main{max-width:calc(36rem + 48px);margin:clamp(18px,5vh,56px) auto 4rem max(0px,50% - 474px);padding:0 24px}
main>.back{display:inline-flex;align-items:center;gap:7px;min-height:44px;margin:-14px 0 6px;color:var(--muted);font-weight:500;text-decoration:none}main>.back:hover{color:var(--fg)}.back svg{width:16px;height:16px}
h1{font:600 clamp(42px,6vw,76px)/.98 var(--display);letter-spacing:-.045em;text-wrap:balance;margin:0 0 34px}h1 span{display:block}
h2{font-size:22px;font-weight:600;letter-spacing:-.015em;margin:0 0 8px}a{color:var(--accent)}:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
form,section{margin:0 0 2.2rem}label{display:block;font-size:15px;font-weight:500;color:var(--muted)}
input{display:block;width:100%;height:52px;margin:6px 0 10px;padding:0 16px;font:inherit;font-size:17px;color:inherit;background:var(--input);border:1px solid transparent;border-radius:12px}
.picker{overflow-wrap:anywhere;margin:10px 0}.picker label{display:flex;align-items:center;gap:10px;padding:7px 0;min-height:44px;font-size:16px;color:var(--fg)}.picker input{width:17px;height:17px;flex:none;margin:0;accent-color:var(--accent)}[data-choices],[data-groups],[data-preview]{max-height:14rem;overflow:auto;padding:6px 10px;background:var(--raised);border:0;border-radius:12px}[data-count]{font-weight:500;margin:12px 0 4px}
input[name=otp]{font:500 20px var(--mono);letter-spacing:.4em}
button{display:inline-flex;align-items:center;justify-content:center;gap:9px;min-height:44px;padding:0 20px;font:inherit;font-weight:600;color:var(--on-accent);background:var(--accent);border:0;border-radius:99px;cursor:pointer;transition:background .12s var(--ease),transform .12s var(--ease)}
button:hover{background:color-mix(in srgb,var(--accent) 86%,var(--bg))}button:active{transform:scale(.97)}button svg{width:16px;height:16px}
button.quiet{color:var(--fg);background:var(--input)}button.quiet:hover{background:var(--hover)}
button.link{height:auto;padding:0;color:var(--muted);background:none;border:0;font-size:15px;font-weight:400;text-decoration:underline;text-decoration-color:var(--line-2);text-underline-offset:3px}
.wide{width:100%;min-height:52px}.center{margin:12px 0 0;text-align:center}.pair{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:10px}.links{display:flex;justify-content:space-between}
.or{display:flex;align-items:center;gap:12px;margin:22px 0 18px;font-size:15px;color:var(--faint)}.or::before,.or::after{content:"";flex:1;height:1px;background:var(--line)}
.note{color:var(--muted);font-size:15px}#error{color:var(--danger)}code{font:14px var(--mono);overflow-wrap:anywhere}pre{white-space:pre-wrap;overflow-wrap:anywhere}
ul{padding:0;margin:0 0 12px;list-style:none}li{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:.6rem 0;border-bottom:1px solid var(--line)}
details{padding:.5rem 0;border-bottom:1px solid var(--line)}summary{min-height:44px;display:flex;align-items:center;cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}summary::before{content:"\\203A";display:inline-block;flex:none;width:1em;color:var(--faint);transition:transform .15s var(--ease)}details[open]>summary::before{transform:rotate(90deg)}
:where(#consent) ul{margin:0}:where(#consent) li{display:revert;padding:0;border-bottom:0}

.can{border-top:1px solid var(--line);margin-bottom:18px}.can li{justify-content:flex-start;align-items:flex-start;gap:10px}.can svg{flex:none;width:16px;height:16px;margin-top:3px;color:var(--muted)}
@keyframes fade{from{opacity:0}}
@keyframes arrive{from{opacity:0;translate:0 10px}}@keyframes no{20%{translate:-5px}45%{translate:4px}70%{translate:-2px}}main>*{animation:arrive .32s var(--ease) .12s backwards}main>:nth-child(1){animation-delay:0s}main>:nth-child(2){animation-delay:.05s}main>:nth-child(3){animation-delay:.09s}main>#error:not(:empty){animation:no .34s ease}
.tabs{display:none}
@media (max-width:760px){header :is(nav,.tools){display:none}header .corner{margin-left:auto}body:has(.tabs){--tabs-h:calc(62px + max(14px,env(safe-area-inset-bottom)));padding-bottom:var(--tabs-h)}
.tabs{position:fixed;inset:auto 0 0;z-index:10;display:flex;gap:10px;height:var(--tabs-h);padding:0 14px max(14px,env(safe-area-inset-bottom));background:linear-gradient(transparent,var(--bg) 70%);pointer-events:none}
.tabs>*{background:var(--input);box-shadow:0 0 0 1px var(--line-2),0 10px 30px var(--shadow);pointer-events:auto}.tabs>div{display:flex;flex:1;min-width:0;padding:4px;border-radius:99px}
.tabs a{display:flex;align-items:center;justify-content:center;text-decoration:none}.tabs div .add{color:var(--fg)!important}.tabs div a{flex:1;flex-direction:column;gap:4px;min-width:0;border-radius:99px;color:var(--muted);font-size:12px;font-weight:600;line-height:1}.tabs svg{width:23px;height:23px}
.tabs .find{flex:none;width:62px;border-radius:50%;color:var(--fg)}.tabs .find svg{width:25px;height:25px}}
@media (max-width:359px){.tabs div a{font-size:11px}}
@media (max-width:760px){.in main{padding:0 16px}}@media (max-width:600px){header,footer{padding:16px}main{margin-top:2.25rem}}@media (prefers-reduced-motion:reduce){button,summary::before{transition:none}main>*,main>#error:not(:empty){animation:fade .18s ease backwards}}
${styles}</style></head><body${places ? ' class="in"' : ""}><header>${places ? `<a href="/" aria-label="Home">${MARK}</a>` : `<a href="/">${MARK}Kipi</a>`}${places ? HEADER : ""}</header>
<main>${places ? BACK : ""}<h1>${heading}</h1>${body}<p id="error" role="alert"></p></main>
<footer><a href="https://github.com/Starrte-Now/kipi">GitHub</a></footer>${places ? TABS : ""}
<script src="/auth.js"></script>
<script>
const run = (fn) => async (event) => {
  event?.preventDefault();
  document.getElementById("error").textContent = "";
  try { await fn(event); } catch (error) { document.getElementById("error").textContent = error.message; }
};
// Another tab opened someone else's record: this page is about the one before.
addEventListener("storage", ({ key, oldValue, newValue }) => { if (key === "kipi:user" && oldValue && newValue && newValue !== oldValue) location.reload(); });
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

const KEY = `<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M216.57,39.43A80,80,0,0,0,83.91,120.78L28.69,176A15.86,15.86,0,0,0,24,187.31V216a16,16,0,0,0,16,16H72a8,8,0,0,0,8-8V208H96a8,8,0,0,0,8-8V184h16a8,8,0,0,0,5.66-2.34l9.56-9.57A79.73,79.73,0,0,0,160,176h.1A80,80,0,0,0,216.57,39.43ZM224,98.1c-1.09,34.09-29.75,61.86-63.89,61.9H160a63.7,63.7,0,0,1-23.65-4.51,8,8,0,0,0-8.84,1.68L116.69,168H96a8,8,0,0,0-8,8v16H72a8,8,0,0,0-8,8v16H40V187.31l58.83-58.82a8,8,0,0,0,1.68-8.84A63.72,63.72,0,0,1,96,95.92c0-34.14,27.81-62.8,61.9-63.89A64,64,0,0,1,224,98.1ZM192,76a12,12,0,1,1-12-12A12,12,0,0,1,192,76Z"/></svg>`;

/** Clerk's form without its card, so it reads as the rest of the page. Its first step needs no title of its own. */
const SIGN_IN_STYLES = `main{max-width:540px}#passkeys{margin:0}#passkey{min-height:54px;font-size:17px}#passkey svg{width:20px;height:20px}#error{margin-top:18px;text-align:center}
[data-been] .is-new,html:not([data-been]) .is-back{display:none!important}.lead{margin:-14px 0 28px;font-size:18px;color:var(--muted);text-wrap:pretty}
.cl-signIn-start .cl-header,[data-been] :is(.cl-signIn-start,.cl-signUp-start) .cl-dividerRow{display:none}
html:not([data-been]) #clerk :is(.cl-signIn-start,.cl-signUp-start) .cl-socialButtonsBlockButton,html:not([data-been]) #clerk :is(.cl-signIn-start,.cl-signUp-start) .cl-socialButtonsBlockButton:hover{background:var(--accent)!important}html:not([data-been]) #clerk :is(.cl-signIn-start,.cl-signUp-start) .cl-socialButtonsBlockButtonText{color:var(--on-accent)!important}
main:has(.cl-cardBox):not(:has(.cl-signIn-start,.cl-signUp-start)) :is(#passkeys,.lead,.is-new.center,.is-back.center){display:none!important}
#clerk :is(.cl-cardBox,.cl-card){width:100%;max-width:none}#clerk .cl-formFieldInput{max-height:none;height:54px}#clerk :is(.cl-socialButtonsBlockButton,.cl-formButtonPrimary,.cl-formFieldInput):not(:focus-visible){border-color:transparent!important;box-shadow:none!important}
#clerk :is(.cl-signIn-start,.cl-signUp-start) .cl-formButtonPrimary{color:var(--fg)!important;background:var(--input)!important}#clerk :is(.cl-signIn-start,.cl-signUp-start) .cl-formButtonPrimary:hover{background:var(--hover)!important}`;

export function signInPage(landsOn: string): Response {
  return page({
    title: "Sign in",
    // Someone new is told what this is and given the two ways in. A browser someone has signed in on before gets the
    // passkey first. Known before anything is drawn, so the page never changes under a finger.
    head: `<script>try{if(localStorage.getItem("kipi:been")||new URLSearchParams(location.search).has("add"))document.documentElement.dataset.been=""}catch{}</script>`,
    heading: `<span class="is-new">Start your record.</span><span class="is-back">Sign in <span>to your record.</span></span>`,
    styles: SIGN_IN_STYLES,
    body: `<p class="lead is-new">Keep every grade, score and date a form asks for, beside the page that proves it. Free for 300 notes.</p>
<section id="passkeys" class="is-back" hidden><button type="button" class="wide" id="passkey">${KEY}<span>Sign in with your passkey</span></button>
<p class="center" hidden><button type="button" class="link" id="older-passkey">Use an older passkey on this browser</button></p>
<div class="or">or</div></section>
<div id="clerk"></div>
<p class="center is-new" id="been-before" hidden>Been here before? <button type="button" class="link">Sign in with your passkey</button></p>
<p class="center is-back">New here? <button type="button" class="link" id="new-here">Start your record</button></p><p class="note" id="no-clerk" hidden>This server has no Clerk keys, so nobody can sign in here by hand. Use the dev sign-in link: <code>vp run dev:sign-in --stage &lt;stage&gt;</code>.</p>`,
    script: `const landsOn = ${JSON.stringify(landsOn).replaceAll("<", String.raw`\u003c`)};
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
  const adding = new URL(location.href).searchParams.has("add") && (await kipiAuth.accounts()).canAdd;
  if (!adding && (await kipiAuth.signedIn())) {
    // The site sends signed-out people here at once, so it has to know when that didn't help (apps/web/src/auth.ts).
    let again = false;
    try { again = sessionStorage.getItem("kipi:sent-back") !== null; sessionStorage.setItem("kipi:sent-back", "1"); } catch {}
    // A second time without the site opening in between goes to the page that can say so and stop.
    kipiAuth.go(again ? location.origin + "/" : landsOn);
  }
  else if (!kipiAuth.signIn(document.getElementById("clerk"), landsOn, adding)) document.getElementById("no-clerk").hidden = false;
  else if (window.PublicKeyCredential) document.getElementById("passkeys").hidden = document.getElementById("been-before").hidden = false;
})();
// A password manager can hold the request for seconds before any prompt shows, so the button says it's working.
const passkey = document.getElementById("passkey");
const older = document.getElementById("older-passkey");
passkey.onclick = run(async () => {
  const says = passkey.querySelector("span");
  const label = says.textContent;
  passkey.disabled = true;
  says.textContent = "Waiting for your passkey…";
  try {
    if (await kipiAuth.passkeySignIn()) return kipiAuth.go(landsOn);
    older.parentElement.hidden = false;
  } catch (error) {
    // Someone whose only passkey is Clerk's finds out here, so its button comes up once this one didn't work.
    older.parentElement.hidden = false;
    throw error;
  } finally {
    passkey.disabled = false;
    says.textContent = label;
  }
});
document.querySelector("#been-before button").onclick = () => { document.documentElement.dataset.been = ""; passkey.click(); };
document.getElementById("new-here").onclick = () => { delete document.documentElement.dataset.been; };
older.onclick = run(async () => {
  if (await kipiAuth.olderPasskeySignIn()) kipiAuth.go(landsOn);
});`,
  });
}

const CAN = [
  [
    `<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>`,
    "<b>Starts with no notes.</b> After its first call, choose its notes on your account page.",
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
const AS_STYLES = `#as:not([hidden]){display:grid;gap:4px;justify-items:start;margin:0 0 28px}#as>div{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:56px;padding:8px 16px;border-radius:14px}#as>div:first-child{background:var(--raised)}#as span{display:grid;min-width:0;overflow-wrap:anywhere}#as small{font-size:15px;color:var(--muted)}`;

export function consentPage(): Response {
  return page({
    title: "Connect an AI",
    heading: "Connect an AI <span>to your record.</span>",
    head: `<meta name="referrer" content="strict-origin-when-cross-origin">`,
    styles: AS_STYLES,
    body: `<div id="as" hidden></div><h2>A new agent</h2><ul class="can">${CAN.map(([icon, text]) => `<li><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">${icon}</svg><span>${text}</span></li>`).join("")}</ul>
<div id="consent"></div><p class="note">An agent you connected before keeps what you allowed it. You can disconnect one on your account page, and it stays out until you allow it again there, when it starts over as a new agent.</p><p class="note" id="no-clerk" hidden>A dev session can't connect an agent through sign-in. Use <code>vp run dev:token</code>.</p>`,
    script: `run(async () => {
  await kipiAuth.ready;
  if (!(await kipiAuth.signedIn())) location.replace("/sign-in?next=" + encodeURIComponent(location.pathname + location.search));
  else {
    if (!kipiAuth.consent(document.getElementById("consent"))) document.getElementById("no-clerk").hidden = false;
    showAccount(await kipiAuth.accounts());
  }
})();
// Letting an agent into the wrong record is the costly mistake, so whose it is stands above everything else.
const showAccount = ({ list, canAdd }) => {
  const as = document.getElementById("as");
  const here = list.find((one) => one.current);
  if (!here) return;
  const line = (one, end) => {
    const row = document.createElement("div");
    const who = document.createElement("span");
    const name = document.createElement("strong");
    name.textContent = one.name || one.email;
    who.append(name);
    if (one.name && one.email) { const email = document.createElement("small"); email.textContent = one.email; who.append(email); }
    row.append(who, ...(end ? [end] : []));
    return row;
  };
  const button = (text, act) => {
    const made = document.createElement("button");
    made.type = "button";
    made.className = "quiet";
    made.textContent = text;
    made.onclick = run(act);
    return made;
  };
  const others = list.filter((one) => !one.current);
  as.append(line(here), ...others.map((one) => line(one, button("Use this one", async () => { if (await kipiAuth.use(one.session)) location.reload(); }))));
  if (canAdd) as.append(button("Use another account", async () => { location.href = "/sign-in?add=1&next=" + encodeURIComponent(location.pathname + location.search); }));
  as.hidden = false;
};`,
  });
}

export interface CliLoginOptions {
  user: string;
  email: string | undefined;
  device: string;
  port: number;
  state: string;
}

export function cliLoginPage({ user, email, device, port, state }: CliLoginOptions): Response {
  return page({
    title: "Connect a laptop",
    body: `<p>The <strong>kipi</strong> command on <strong>${escape(device)}</strong> wants to sync your Kipi record.</p>
<p class="note">Continue only if you just ran <code>kipi login</code>. It won't see your sensitive notes unless you allow it.${email ? ` You're signed in as ${escape(email)}.` : ""}</p>
<form method="post"><input type="hidden" name="user" value="${escape(user)}"><input type="hidden" name="port" value="${port}"><input type="hidden" name="state" value="${escape(state)}"><input type="hidden" name="device" value="${escape(device)}">
<input type="hidden" name="selection">${picker}<button disabled>Connect</button></form>`,
    script: `${choose}
run(async()=>{
  const form=document.querySelector("form");
  const {value}=await choose(form.querySelector(".picker"),"/api/selection");
  form.onsubmit=()=>{form.elements.selection.value=JSON.stringify(value());};
  form.querySelector("button").disabled=false;
})();`,
  });
}

export function cliLoginDone({
  port,
  state,
  token,
}: Omit<CliLoginOptions, "user" | "email" | "device"> & { token: string }) {
  return page({
    title: "Connect a laptop",
    body: `<p>Handing the connection to your terminal…</p>
<form id="hand" method="post" action="http://127.0.0.1:${port}/callback"><input type="hidden" name="state" value="${escape(state)}"><input type="hidden" name="token" value="${escape(token)}">
<noscript><button>Continue</button></noscript></form>`,
    script: `document.getElementById("hand").submit();`,
  });
}

export const cliLoginInvalid = () =>
  new Response("This link isn't one kipi login made. Run kipi login again in your terminal.", {
    status: 400,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

/** Clerk's script and the components it shows, which it ships apart and hands to each other by an internal call. */
const CLERK_JS = "6.48.1";
const CLERK_UI = "1.46.0";

/**
 * This browser's copies of records (apps/web/src/record.ts): one for each person, and whose is open. Every tab hears
 * when that changes, and goes to the same person's record, so none saves to the one before. A tab closes its copy
 * first; one that doesn't answer in a few seconds (an old build) keeps it until it closes, when the deletion still
 * queued here goes through.
 */
const LOCAL = `const tell = (said) => { try { new BroadcastChannel("kipi:session").postMessage(said); } catch {} };
// That someone signed in here once is kept after they leave: it says nothing of who, and brings their passkey up first.
const remember = (user) => { try { localStorage.setItem("kipi:user", user); localStorage.setItem("kipi:been", "1"); } catch {} };
const forget = async (user) => {
  if (user === undefined) {
    tell("signed-out");
    try { localStorage.removeItem("kipi:user"); } catch {}
  }
  const all = ((await indexedDB.databases?.()) ?? []).map((db) => db.name).filter((name) => name?.startsWith("kipi:"));
  const theirs = user === undefined ? all : all.filter((name) => name === "kipi:" + user || name.startsWith("kipi:" + user + ":"));
  await Promise.all(theirs.map((name) => new Promise((done) => {
    const deleting = indexedDB.deleteDatabase(name);
    deleting.onsuccess = deleting.onerror = done;
    deleting.onblocked = () => setTimeout(done, 3000);
  })));
};`;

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
    accounts: async () => ({ list: [], canAdd: false }),
    use: async () => false,
    leave: async () => { ${mode.dev ? 'await fetch("/dev/sign-out", { method: "POST" });' : ""} await forget(); return "/sign-in"; },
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
    // Everyone signed in on this browser. Clerk keeps more than one only where the instance allows it.
    const roster = () => (window.Clerk.client?.signedInSessions ?? []).filter((session) => session.user).map(({ id, user }) => ({
      session: id, user: user.id, current: id === window.Clerk.session?.id,
      name: user.fullName ?? "", email: user.primaryEmailAddress?.emailAddress ?? "",
    }));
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
    // Its sign-in without the card: the page's own buttons and fields, straight on the page.
    const none = { background: "none", border: 0, borderRadius: 0, boxShadow: "none" };
    const pill = { minHeight: "54px", border: 0, borderRadius: "99px", boxShadow: "none", fontSize: "17px", fontWeight: 600 };
    const FLAT = {
      cardBox: { ...none, width: "100%", overflow: "visible" },
      card: { ...none, padding: 0, gap: "20px" },
      main: { gap: "12px" },
      footer: { ...none, "& > div": { background: "none", border: 0, padding: "18px 0 0" } },
      socialButtonsBlockButton: { ...pill, background: "var(--input)", "&:hover": { background: "var(--hover)" } },
      socialButtonsBlockButtonText: { color: "var(--fg)", fontSize: "17px", fontWeight: 600 },
      formFieldLabel: { color: "var(--muted)", fontSize: "15px" },
      formFieldInput: { height: "54px", border: 0, borderRadius: "12px", boxShadow: "none", padding: "0 18px", fontSize: "17px" },
      formButtonPrimary: { ...pill, backgroundImage: "none", "&::after": { display: "none" } },
      buttonArrowIcon: { display: "none" },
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
      accounts: async () => { await ready; return { list: roster(), canAdd: window.Clerk.__internal_environment?.authConfig?.singleSessionMode === false }; },
      use: async (session) => {
        await ready;
        const next = roster().find((one) => one.session === session);
        if (!next) return false;
        await window.Clerk.setActive({ session });
        remember(next.user);
        return true;
      },
      // Leaves this account only. Another one signed in here takes its place, with its own copy on this device.
      leave: async (user) => {
        await ready;
        const here = roster().find((one) => one.current);
        // Asked by a page about someone who isn't the one open now: it shows who is, and signs nobody out.
        if (user && here && here.user !== user) return "/account";
        const next = roster().find((one) => !one.current);
        if (!here || !next) {
          await window.Clerk.signOut();
          await forget();
          return "/sign-in";
        }
        await window.Clerk.setActive({ session: next.session });
        await window.Clerk.signOut({ sessionId: here.session });
        remember(next.user);
        tell("signed-out " + here.user);
        await forget(here.user);
        return "/";
      },
      signIn: (element, landsOn, adding) => {
        // It lands on landsOn (from landing), never on a redirect_url in the address, which Clerk would follow itself.
        // Adding an account, Google has to ask which: left alone, it signs in the one it used last without a word.
        // Without Clerk's own "Use passkey instead": "Use an older passkey on this browser" above is that, and points a
        // Kipi passkey to the right button.
        form = { element, props: { forceRedirectUrl: landsOn, signUpForceRedirectUrl: landsOn, withSignUp: true, ...(adding && { oidcPrompt: "select_account" }), appearance: skin({ rootBox: { width: "100%" }, ...FLAT, footerAction__usePasskey: { display: "none" } }) } };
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
  return new Response(`{\n${LOCAL}\nwindow.kipiAuth = ${mode.dev || !clerk ? none : clerk};\n}\n`, {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
