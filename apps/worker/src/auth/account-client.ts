import { GRANT_SCRIPT, GRANT_STYLES } from "./levels.ts";
import { editSelection } from "./selection.ts";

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

export const ACCOUNT_SCRIPT = `// This page opened, so sign-in did its work (pages.ts, "kipi:sent-back").
try { sessionStorage.removeItem("kipi:sent-back"); } catch {}
// The site says so when a change needs the person's passkey: the record names the exact change, and they sign that.
const signed = async (url, body) => {
  const send = (challenge) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(challenge === undefined ? body : { ...body, challenge }) });
  let res = await send();
  if (res.status === 409) {
    const { challenge, error } = await res.json();
    if (!challenge) throw new Error(error ?? "Couldn't save access. Reload the page.");
    await kipiAuth.ready;
    if (!(await kipiAuth.passkey(challenge))) throw new Error("No passkey answered, so nothing changed.");
    res = await send(challenge);
  }
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "That didn't save. Try again.");
  location.reload();
};
// Two parts of a sentence can open one fold; the one that opened it is the one to close and go back to.
const opener = (fold) => {
  const opens = '[aria-controls="' + CSS.escape(fold.id) + '"]';
  return document.querySelector(opens + "[aria-expanded=true]") ?? document.querySelector(opens);
};
const setFold = (button, open) => {
  button.setAttribute("aria-expanded", String(open));
  const fold = document.getElementById(button.getAttribute("aria-controls"));
  fold.classList.toggle("open", open);
  if (open) fold.dispatchEvent(new Event("opened"));
};
const closeFold = (inside) => {
  const button = opener(inside.closest(".fold"));
  setFold(button, false);
  button.focus();
};
for (const button of document.querySelectorAll("[aria-controls]")) {
  button.onclick = () => {
    const open = button.getAttribute("aria-expanded") !== "true";
    for (const other of button.closest("[data-group]")?.querySelectorAll("[aria-expanded=true]") ?? []) setFold(other, false);
    setFold(button, open);
    if (!open || !button.dataset.field) return;
    const field = document.getElementById(button.getAttribute("aria-controls")).querySelector('[name="' + button.dataset.field + '"]');
    field.focus({ preventScroll: true });
    // Once the fold has its height, there is somewhere to scroll to.
    setTimeout(() => field.scrollIntoView({ block: "center" }), 220);
  };
}
for (const cancel of document.querySelectorAll("[data-cancel]")) cancel.onclick = () => closeFold(cancel);
// A link straight to something folded away opens it.
const linked = location.hash && document.getElementById(location.hash.slice(1))?.closest(".fold");
if (linked) setFold(opener(linked), true);
{
  const ago = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
  for (const time of document.querySelectorAll("[data-ago]")) {
    const at = Number(time.dataset.ago);
    const seconds = (at - Date.now()) / 1000;
    const [unit, size] = [["day", 86400], ["hour", 3600], ["minute", 60]].find(([, size]) => Math.abs(seconds) >= size) ?? [];
    time.title = full.format(at);
    time.dateTime = new Date(at).toISOString();
    time.textContent = unit ? ago.format(Math.round(seconds / size), unit) : "Just now";
  }
}
const KEY = "kipi:theme";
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
  location.hash = "connection-permissions";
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
    // The address to copy by hand is under Another agent.
    const other = opener(document.getElementById("with-other"));
    if (other.getAttribute("aria-expanded") !== "true") other.click();
    document.getElementById("mcp-url").select();
    copyStatus.textContent = "Copy was blocked. Copy the selected URL manually.";
  }
}
document.getElementById("copy-mcp").onclick = copyMcp;
// Let the link open normally while the clipboard request still has user activation.
document.getElementById("connect-grok").onclick = copyMcp;
document.getElementById("connect-antigravity").onclick = async () => {
  try {
    await navigator.clipboard.writeText(agyCommand);
    copyStatus.textContent = "Command copied. Run it in your terminal, then open /mcp in Antigravity to authenticate.";
  } catch {
    copyStatus.textContent = "Copy was blocked. Copy the command above manually.";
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
// The date a connection was made sits under its name, in smaller type.
for (const label of document.querySelectorAll("h2 [data-connection]")) {
  const [name, when] = label.textContent.split(", connected ");
  if (!when) continue;
  const small = document.createElement("small");
  small.textContent = "connected " + when;
  label.replaceChildren(name, " ", small);
}
${GRANT_SCRIPT}
${editSelection}
for (const button of document.querySelectorAll("[data-sharing]")) {
  button.onclick = run(async () => {
    const on = button.dataset.sharing === "true";
    if (!on && !confirm("Turn off Help improve search? Every sample already shared is deleted now.")) return;
    await signed("/api/search-sharing", { on });
  });
}
for (const button of document.querySelectorAll("[data-usage]")) {
  button.onclick = run(async () => {
    const on = button.dataset.usage === "true";
    if (!on && !confirm("Turn off Help improve Kipi? Everything already shared, messages to the team included, is deleted now.")) return;
    await signed("/api/usage-sharing", { on });
  });
}
for (const button of document.querySelectorAll("[data-email]")) {
  button.onclick = run(async () => {
    const on = button.getAttribute("aria-checked") !== "true";
    const show = (now) => button.setAttribute("aria-checked", String(now));
    show(on);
    const res = await fetch("/api/emails", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: button.dataset.email, on }) }).catch(() => undefined);
    if (res?.ok) return;
    show(!on);
    throw new Error("That didn't save. Check you're online and try again.");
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
});`;

export const ACCOUNT_STYLES = `main{max-width:844px}h1{margin-bottom:20px}
.account p,.account ul,.account form,.account fieldset{margin:0}.account section{margin:72px 0 0;scroll-margin-top:12px}
.account h3{font-size:22px;line-height:1.2;letter-spacing:-.015em;margin:0 0 8px}#sign-out{margin-top:48px}
.agent{display:block;padding:36px 0 32px}.agent header{padding:0;justify-content:space-between;align-items:flex-start;gap:16px}
.agent h2{min-width:0;margin:0;font:600 34px/1.1 var(--display);letter-spacing:-.035em;overflow-wrap:anywhere}.agent h2 small{display:block;margin-top:6px;font:400 15px/1.4 "Funnel Sans Variable",system-ui,sans-serif;letter-spacing:0;color:var(--muted)}
.sentence{max-width:40ch;padding-top:14px;font-size:25px;line-height:1.7;letter-spacing:-.012em;color:var(--muted);text-wrap:pretty}.keep{white-space:nowrap}
.account :is(.when,.opens>button){min-height:0;padding:0;font-weight:500;color:var(--fg);background:none;border-radius:4px}.account :is(.pick,.when,.opens>button):active{transform:none}
.account .pick{position:relative;display:inline-flex;align-items:center;gap:.28em;min-height:0;padding:0 .4em 0 .46em;font-weight:500;white-space:nowrap;font-size:inherit;letter-spacing:inherit;line-height:1.36;color:var(--fg);background:var(--input);border-radius:.42em;vertical-align:baseline;transition:background .12s var(--ease),color .12s var(--ease)}.pick::after{content:"";position:absolute;inset:-5px 0}.account .pick:hover{background:var(--hover)}.account .pick[aria-expanded=true]{color:var(--on-accent);background:var(--accent)}
.caret{flex:none;width:.58em;height:.58em;margin-top:.1em;opacity:.65;transition:transform .16s var(--ease)}[aria-expanded=true]>.caret{transform:rotate(180deg)}
.account .agent .when{flex:none;gap:7px;min-height:44px;margin-top:-3px;font-weight:400;color:var(--muted)}.account .agent .when:hover{color:var(--fg)}
.account .chevron{flex:none;width:14px;height:14px;color:var(--faint);transition:transform .16s var(--ease)}[aria-expanded=true]>.chevron{transform:rotate(90deg)}
.fold{display:grid;grid-template-rows:0fr;visibility:hidden;opacity:0;transition:grid-template-rows .2s var(--ease),opacity .16s var(--ease),visibility 0s .2s}.fold.open{grid-template-rows:1fr;visibility:visible;opacity:1;transition:grid-template-rows .2s var(--ease),opacity .16s var(--ease)}
.fold>div{min-width:0;min-height:0;overflow:hidden}.agent .fold{margin:0 -14px}.agent .pad{padding:20px 14px 6px}.pad p{max-width:60ch;color:var(--muted)}
.did{margin-bottom:16px!important}.did li{align-items:baseline}.did span{min-width:0;overflow-wrap:anywhere}.did time{flex:none;color:var(--muted);font-size:15px}.pad>.leave,.did~.leave{margin-top:18px}.account .leave{color:var(--danger)}
.choices{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 20px;font-weight:600;color:var(--on-accent);background:var(--accent);border-radius:99px;text-decoration:none;transition:background .12s var(--ease),transform .12s var(--ease)}.button:hover{background:color-mix(in srgb,var(--accent) 86%,var(--bg))}.button:active{transform:scale(.97)}.button.quiet{color:var(--fg);background:var(--input)}.button.quiet:hover{background:var(--hover)}
.connect{padding-top:10px}.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{color:var(--fg);background:var(--input)}.chip:hover{background:var(--hover)}.chip[aria-expanded=true]{color:var(--on-accent);background:var(--accent)}
.connect .pad{display:grid;justify-items:start;gap:14px;padding:22px 0 10px}.connect pre{width:100%;margin:0;padding:14px 16px;background:var(--raised);border-radius:12px}.connect :is(label,input){margin:0}.connect .note{padding-top:12px}.connect .note:empty{display:none}
.row{display:grid;grid-template-columns:210px minmax(0,1fr) auto;align-items:center;gap:4px 20px;min-height:72px;padding:12px 0;border-bottom:1px solid var(--line)}.row.opens{display:block;padding:0}
.account .opens>button{display:grid;grid-template-columns:210px minmax(0,1fr) auto;align-items:center;gap:4px 20px;width:100%;min-height:72px;padding:12px 0;text-align:left}.opens>button:hover .value{text-decoration:underline;text-decoration-color:var(--line-2);text-underline-offset:5px}
.label{color:var(--muted);font-weight:400}.value{min-width:0;font-size:19px;font-weight:500;line-height:1.35;overflow-wrap:anywhere}.value small{display:block;font-size:15px;font-weight:400;line-height:1.45;color:var(--muted)}.opens .pad{padding:2px 0 26px 230px}
.keys{margin-bottom:16px!important}.keys li{border:0;padding:4px 0}
.switch{position:relative;width:50px;min-height:30px;height:30px;padding:0;background:var(--hover)}.account .switch:active{transform:none}.switch::after{content:"";position:absolute;inset:-7px 0}.switch i{position:absolute;top:4px;left:4px;width:22px;height:22px;border-radius:50%;background:var(--muted);transition:transform .16s var(--ease),background .16s var(--ease)}.switch[aria-checked=true]{background:var(--accent)}.switch[aria-checked=true] i{transform:translateX(20px);background:var(--on-accent)}
.shared{border-bottom:1px solid var(--line)}.shared .row{border:0;padding-bottom:0}.shared details{border:0;padding:0 0 10px 230px;color:var(--muted)}.shared details p{padding-bottom:12px;font-size:15px}
#error:not(:empty){position:fixed;inset:auto 16px 24px;z-index:3;width:fit-content;max-width:min(560px,calc(100% - 32px));margin:0 auto;padding:14px 20px;color:var(--danger);background:var(--raised);border-radius:14px;box-shadow:0 0 0 1px var(--line-2)}
.background{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:0;padding:0;border:0}.background legend{padding:0;margin-bottom:14px;color:var(--muted)}.background label{display:grid;gap:9px;font-size:16px;cursor:pointer}.background input{position:absolute;width:1px;height:1px;margin:0;opacity:0}.background label:has(:checked){color:var(--fg)}
.background i{display:grid;align-content:center;gap:6px;height:112px;padding:0 18px;border-radius:18px;background:#000;box-shadow:inset 0 0 0 1px var(--line-2);color:#fff}.background i::before{content:"Aa";font:600 40px/1 var(--display);letter-spacing:-.05em}.background i::after{content:"";width:62%;height:6px;border-radius:9px;background:currentColor;opacity:.3}
.background [value=white]+i{background:#f6f1e6;color:#211c14}.background [value=device]+i::before,.background [value=device]+i::after{content:none}.background [value=device]+i{background:linear-gradient(115deg,#000 49.8%,#f6f1e6 50%)}.background :checked+i{outline:2px solid var(--fg);outline-offset:3px}.background :focus-visible+i{outline:3px solid var(--fg);outline-offset:4px}
${GRANT_STYLES}
@media (max-width:640px){.account section{margin-top:56px}.agent h2{font-size:29px}.sentence{font-size:22px}.row,.account .opens>button{grid-template-columns:minmax(0,1fr) auto;gap:0 14px}:is(.row,.opens>button)>.label{grid-column:1}:is(.row,.opens>button)>.value{grid-column:1;grid-row:2}:is(.row,.opens>button)>:last-child:not(.value){grid-column:2;grid-row:1/3}.opens .pad,.shared details{padding-left:0}.did li{flex-direction:column;gap:2px}.background i{height:88px}}
@media (prefers-reduced-motion:reduce){.fold,.fold.open,.chevron,.caret,.pick,.switch i,.button{transition:none}}`;
