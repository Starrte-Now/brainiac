import { connectionName } from "@kipi/base";
import type { AuditCall, Connection, PlanView } from "@kipi/base";

import type { ApprovalPasskey } from "./approval-passkeys.ts";
import { ACCOUNT_SCRIPT, ACCOUNT_STYLES } from "./account-client.ts";
import { grantForm, levelForm } from "./levels.ts";
import { escape, page } from "./pages.ts";
import { picker } from "./selection.ts";

const CHEVRON = `<svg class="chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5"/></svg>`;

/** On a part of an agent's sentence: there are other answers under this one. */
const CARET = `<svg class="caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 6 4.5 4.5L12.5 6"/></svg>`;

const ADDED = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

const COUNTS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];

/** What an agent did, as the page says it. A tool with no words here shows by its own name. */
const DID: Readonly<Record<string, string>> = {
  describe: "Looked at how your record is set up",
  query: "Listed",
  get: "Read",
  search: "Searched",
  related: "Followed links from",
  ask: "Asked",
  draft: "Drafted",
  add: "Added",
  create: "Added",
  import: "Imported",
  update: "Changed",
  undo: "Undid",
  organize: "Organized",
  request_info: "Asked you",
  photos: "Looked at photos",
  fill_form: "Filled a form",
  report: "Reported a problem to the Kipi team",
};

/** Something that opens under its button. Closed, nothing in it can be reached. */
const fold = (id: string, body: string) =>
  `<div class="fold" id="${id}"><div><div class="pad">${body}</div></div></div>`;

/** A part of an agent's sentence that can be changed. `about` tells a screen reader which part it is. */
const pick = (opens: string, words: string, about: string, data = "") =>
  `<button type="button" class="pick" aria-expanded="false" aria-controls="${opens}" aria-label="${about}: ${words}"${data}>${words}${CARET}</button>`;

const row = (label: string, value: string, action = "", note = "") =>
  `<div class="row"><span class="label">${label}</span><span class="value">${value}${note && `<small>${note}</small>`}</span>${action}</div>`;

const opening = (id: string, label: string, value: string, body: string, note = "") =>
  `<div class="row opens"><button type="button" aria-expanded="false" aria-controls="${id}"><span class="label">${label}</span><span class="value">${value}${note && `<small>${note}</small>`}</span>${CHEVRON}</button>${fold(id, body)}</div>`;

/** `data` names what the switch saves. The script reads it. */
const toggle = (on: boolean, label: string, data: string) =>
  `<button type="button" class="switch" role="switch" aria-checked="${on}" aria-label="${label}" ${data}><i></i></button>`;

function reachOf(selection: Connection["selection"]): string {
  if (!selection) return "all your notes";
  const { notes, folders, types } = selection;
  if (folders.length > 0 || types.length > 0) return "the notes you chose";
  if (notes.length === 0) return "no notes yet";
  return `${notes.length} ${notes.length === 1 ? "note" : "notes"} you chose`;
}

const seesNothing = ({ selection }: Pick<Connection, "selection">) => reachOf(selection) === "no notes yet";

const DOES = { read: "reads", propose: "suggests changes to", write: "edits" } as const;

/** The days open the same form as what it can do, where they are chosen. */
const holds = (days: number, opens: string) =>
  days === 0
    ? ""
    : ` Changed facts wait <span class="keep">${pick(opens, days === 1 ? "1 day" : `${days} days`, "How long changed facts wait", ' data-field="holdDays"')}.</span>`;

function agentRow({ connection, calls }: Activity, inCompany: boolean): string {
  const { level, sensitive, directReads, companies, selection, holdDays, filesOpenSince } = connection;
  const id = escape(connection.id);
  const name = escape(connectionName(connection));
  const at = (part: string) => `${part}-${id}`;
  const does = pick(at("level"), DOES[level], "What it can do");
  const reach = pick(at("notes"), reachOf(selection), "Notes it can see", ` data-select="${id}"`);
  const last = calls[0]?.at;
  const did = calls
    .map(
      (call) =>
        `<li><span>${describeCall(call)}</span><time data-ago="${call.at}">${new Date(call.at).toUTCString()}</time></li>`,
    )
    .join("");
  const leave =
    connection.oauthClientId !== null && connection.kind === "oauth"
      ? `<button type="button" class="quiet leave" data-disconnect="${escape(connection.oauthClientId)}" data-name="${name}">Disconnect</button>`
      : connection.kind === "cli"
        ? `<button type="button" class="quiet leave" data-laptop="${id}">Disconnect laptop</button>`
        : "";
  const works = inCompany || companies;
  const adds = connection.kind === "cli" && !selection && !inCompany;
  const opens = filesOpenSince !== undefined;
  return `<li class="agent" data-group>
<header><h2><span data-connection="${id}" data-at="${connection.createdAt}">${name}</span></h2>
<button type="button" class="when" aria-expanded="false" aria-controls="${at("did")}" aria-label="What it did, and disconnecting">${last === undefined ? "Not used yet" : `<time data-ago="${last}">${new Date(last).toUTCString()}</time>`}${CHEVRON}</button></header>
<p class="sentence">${
    seesNothing(connection)
      ? `It can see <span class="keep">${reach}.</span> Once it can, it ${does} them.`
      : `It ${does} <span class="keep">${reach}.</span>`
  }${level === "write" ? holds(holdDays, at("level")) : ""} Grades, scores and IDs are <span class="keep">${pick(at("sensitive"), sensitive ? "shown" : "hidden", "Grades, scores and IDs")}.</span>${
    sensitive && !selection
      ? ` It ${pick(at("direct"), directReads ? "can read" : "can’t read", "Saved passwords")} your saved passwords.`
      : ""
  }${works ? ` It ${pick(at("companies"), companies ? "works" : "doesn’t work", "Your companies")} in your companies.` : ""}${adds ? ` Files it adds ${pick(at("files"), opens ? "open to your agents" : "wait for you", "Files it adds")}.` : ""}</p>
${fold(at("level"), levelForm(id, name, connection))}
${fold(at("notes"), `${picker}<div class="choices"><button type="button" data-save disabled>Save access</button><button type="button" class="quiet" data-cancel>Cancel</button></div>`)}
${fold(
  at("sensitive"),
  grantForm({
    path: `${id}/sensitive`,
    on: sensitive,
    asks: `Can ${name} see grades, scores and IDs?`,
    off: ["Hidden", "It can’t see sensitive notes, or the secrets behind them."],
    allow: [
      "Shown",
      selection
        ? "Sensitive notes and their files, within the notes you chose. Secrets stay private."
        : "Every sensitive note and its files: grades, test scores, IDs, health, money and family. It sees the names of saved secrets, never what they are.",
    ],
  }),
)}
${
  sensitive && !selection
    ? fold(
        at("direct"),
        grantForm({
          path: `${id}/directReads`,
          on: directReads,
          asks: `Can ${name} read saved passwords?`,
          off: ["No", "It can still ask to fill one, and you press Fill."],
          allow: [
            "Yes",
            "Its model receives passwords, including ones set to ask first, with no further prompt. ID numbers stay masked, and secrets set to Never stay private.",
          ],
        }),
      )
    : ""
}
${
  works
    ? fold(
        at("companies"),
        grantForm({
          path: `${id}/companies`,
          on: companies,
          asks: `Can ${name} work in your companies?`,
          off: ["No", "It stays in your own record."],
          allow: ["Yes", "It reads and changes each one as you, within your role there."],
        }),
      )
    : ""
}
${
  adds
    ? fold(
        at("files"),
        grantForm({
          path: `${id}/opensFiles`,
          on: opens,
          asks: "Can agents read the files it adds before you’ve looked at them?",
          off: [
            "They wait for you",
            "No agent reads one until you say what it is. Files that already opened stay open.",
          ],
          allow: [
            "They open by themselves",
            "From now on, agents you let see sensitive notes can read each one once Kipi’s checks have read all of it and found nothing. The checks can miss something. Photos, scans, IDs, visas and bank statements still wait for you.",
          ],
        }),
      )
    : ""
}
${fold(at("did"), `${did ? `<ul class="did">${did}</ul><p class="note">Its last 50 calls. Copies it already downloaded can remain after you disconnect it.</p>` : '<p class="note">No calls yet.</p>'}${leave}`)}</li>`;
}

const blockedRow = (clientId: string) => {
  const name = escape(connectionName({ kind: "oauth", oauthClientId: clientId }));
  return `<li class="agent"><header><h2>${name}</h2><button type="button" class="quiet" data-allow="${escape(clientId)}">Allow again</button></header>
<p class="sentence">Disconnected. It can’t use your record. If you allow it again, it starts with no access.</p></li>`;
};

const CONNECT = `<div class="connect" data-group><div class="chips">
${[
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
  ["grok", "Grok"],
  ["other", "Another agent"],
]
  .map(
    ([id, name]) =>
      `<button type="button" class="chip" aria-expanded="false" aria-controls="with-${id}">${name}</button>`,
  )
  .join("\n")}</div>
${fold(
  "with-claude",
  `<p>On the web or desktop, this opens Claude’s form with Kipi filled in. Choose “Claude’s OAuth client (CIMD)”, connect, and turn Kipi on in your chat.</p>
<a class="button" id="connect-claude" target="_blank" rel="noopener noreferrer">Open Claude</a>
<p>In Claude Code, run this, then open <code>/mcp</code> and authenticate Kipi.</p><pre><code id="claude-command"></code></pre>
<a href="https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp">Claude’s guide</a> <a href="https://code.claude.com/docs/en/mcp">Claude Code’s guide</a>`,
)}
${fold(
  "with-codex",
  `<p>This opens Codex with the setup written for you. Read it, then send it.</p>
<a class="button" id="connect-codex">Open Codex</a>
<p>Or run these, then start a new Codex session.</p><pre><code id="codex-command"></code></pre>
<a href="https://developers.openai.com/codex/mcp">Codex’s guide</a>`,
)}
${fold(
  "with-antigravity",
  `<p>Run this in your terminal. Then open <code>/mcp</code> in Antigravity, choose kipi, authenticate, and paste back the code Kipi shows.</p><pre><code id="antigravity-command"></code></pre>
<button type="button" id="connect-antigravity">Copy command</button>
<p>In the app or IDE (2.6.0 or later), add <code>"kipi": { "serverUrl": "&lt;your address&gt;" }</code> under <code>mcpServers</code> in its MCP config file. Your address is under Another agent. Remote Agents can’t sign in to Kipi.</p>
<a href="https://antigravity.google/docs/mcp">Antigravity’s guide</a>`,
)}
${fold(
  "with-grok",
  `<p>This copies your address and opens Grok’s connectors. Add a custom connector, name it Kipi and paste. Grok Bot takes the same address as a remote MCP server.</p>
<a class="button" id="connect-grok" href="https://grok.com/connectors" target="_blank" rel="noopener noreferrer">Copy and open Grok</a>
<p><a href="https://docs.grok.com/grok-bot/mcp">Grok Bot’s guide</a></p>`,
)}
${fold(
  "with-other",
  `<label for="mcp-url">Remote MCP URL</label><input id="mcp-url" readonly aria-describedby="copy-status">
<button type="button" id="copy-mcp">Copy MCP URL</button>
<p>It needs Streamable HTTP, OAuth and a client metadata URL (CIMD). An agent in the cloud can’t reach a localhost address.</p>
<p>For one that runs local commands, install the Kipi CLI, sign in once, and set its server command to <code>kipi mcp serve</code>. Offline it reads your last synced copy and changes nothing.</p><pre><code id="login-command"></code></pre>`,
)}
<p id="copy-status" class="note" role="status"></p>
<p class="note">It shows up here after its first call, so ask it to run Kipi describe. Then <a id="reload-connections" href="/account#connection-permissions">reload</a> and choose its notes. It sees nothing until you do.</p></div>`;

/** The person's own choices about their emails (base.ts `emails`). */
export interface EmailSection {
  readonly reminders: boolean;
  readonly questions: boolean;
}

export interface Account {
  /** Whose page it is, which every change it sends names. */
  readonly user?: string | undefined;
  readonly email?: string | undefined;
  readonly passkeys?: ReadonlyArray<ApprovalPasskey>;
  readonly connections?: ReadonlyArray<Activity>;
  readonly blocked?: ReadonlyArray<string>;
  readonly github?: GithubSection | undefined;
  readonly orcid?: OrcidSection | undefined;
  readonly plan?: PlanSection | undefined;
  readonly emails?: EmailSection | undefined;
  readonly sharing?: SharingSection | undefined;
  readonly usage?: UsageSection | undefined;
  readonly inCompany?: boolean;
}

function passkeyRow(passkeys: ReadonlyArray<ApprovalPasskey>): string {
  const add = `<button type="button" id="add-passkey"${passkeys.length > 0 ? ' class="quiet"' : ""}>Add a passkey</button>`;
  if (passkeys.length === 0)
    return row(
      "Passkey",
      "None yet",
      add,
      "It signs you in and approves changes. Your first approval makes one too.",
    );
  return opening(
    "passkeys",
    "Passkeys",
    `${passkeys.length} ${passkeys.length === 1 ? "passkey" : "passkeys"}`,
    `<ul class="keys">${passkeys
      .map(
        ({ addedAt, credentialId }) =>
          `<li><span>Added ${ADDED.format(addedAt)}</span><button type="button" class="quiet" data-passkey="${escape(credentialId)}">Remove</button></li>`,
      )
      .join("")}</ul>${add}`,
    "They sign you in and approve changes",
  );
}

function planRow({ view, paid }: PlanSection): string {
  const { limits, plan } = view;
  if (!limits) return "";
  const pro = plan === "pro";
  const used = `${view.notes}${Number.isFinite(limits.notes) ? ` of ${limits.notes}` : ""} notes, ${megabytes(view.bytes)} of ${megabytes(limits.bytes)} of files`;
  return `${paid && !pro ? '<p role="status">Thanks. Pro turns on once Polar confirms the payment, usually within a minute. Reload to see it.</p>' : ""}${row(
    "Plan",
    pro ? "Pro" : "Free",
    pro
      ? '<button type="button" class="quiet" id="billing-portal">Manage billing</button>'
      : '<button type="button" id="billing-checkout">Go Pro, $6 a month</button>',
    pro ? used : `${used}. Pro has no note limit and 10 GB. Deleted files count too.`,
  )}`;
}

function githubRows(github: GithubSection): string {
  const outcome = github.outcome ? GITHUB_OUTCOMES[github.outcome] : undefined;
  const install = '<a class="button quiet" href="/connectors/github/install">';
  const installed = github.installations.map((i) => {
    const state = i.suspended
      ? "Suspended on GitHub"
      : i.member?.lapsed
        ? "Your GitHub sign-in ran out, so nothing is read"
        : i.checkedAt
          ? `Checked <time data-ago="${i.checkedAt.getTime()}">${i.checkedAt.toUTCString()}</time>`
          : "Waiting for its first daily check";
    const repos =
      i.member && !i.member.lapsed
        ? i.member.repos.length > 0
          ? `<p>Reads the repos you can see: ${i.member.repos.map(escape).join(", ")}</p>`
          : "<p>You can see none of its repos on GitHub, so nothing is read.</p>"
        : "";
    return opening(
      `github-${i.id}`,
      "GitHub",
      escape(i.account || `Installation ${i.id}`),
      `${repos}<div class="choices">${i.member?.lapsed ? `${install}Connect again</a>` : ""}<a class="button quiet" href="https://github.com/apps/${escape(github.slug)}/installations/new">Pick repos on GitHub</a>
<button type="button" class="quiet leave" data-github="${i.id}" data-name="${escape(i.account)}">Disconnect</button></div>`,
      state,
    );
  });
  return `${outcome ? `<p role="status">${outcome}</p>` : ""}${installed.join("")}${row(
    installed.length > 0 ? "Another account" : "GitHub",
    installed.length > 0 ? "" : "Not connected",
    `${install}Connect${installed.length > 0 ? " more" : ""} repos</a>`,
    "Each repo becomes a project for you to accept. Private ones start sensitive.",
  )}`;
}

function orcidRow(orcid: OrcidSection): string {
  const outcome = orcid.outcome ? ORCID_OUTCOMES[orcid.outcome] : undefined;
  const said = outcome ? `<p role="status">${outcome}</p>` : "";
  if (!orcid.linked)
    return `${said}${row("ORCID", "Not linked", '<a class="button quiet" href="/connectors/orcid/link">Link your ORCID iD</a>', "Each of your works becomes a paper for you to accept.")}`;
  return `${said}${opening(
    "orcid",
    "ORCID",
    escape(orcid.linked),
    `<div class="choices"><a class="button quiet" href="/connectors/orcid/link">Bring in new works</a><a class="button quiet" href="${escape(orcid.profile)}">Open on ORCID</a>
<button type="button" class="quiet leave" id="orcid-unlink">Unlink</button></div>`,
    "Your verified iD",
  )}`;
}

const shared = (label: string, what: string, control: string, more: string) =>
  `<div class="shared">${row(label, "", control, what)}<details><summary>What gets shared</summary>${more}</details></div>`;

const sharingRow = ({ on, samples }: SharingSection) =>
  `<div id="search-sharing">${shared(
    "Improve search",
    on
      ? `${samples} ${samples === 1 ? "sample" : "samples"} shared, each kept 30 days. Turning it off deletes them.`
      : "Your agents’ searches stay in your record. Turning it on needs your passkey.",
    toggle(on, "Help improve search", `data-sharing="${!on}"`),
    "<p>After each search or ask your agent makes, the Kipi team gets the question, with ID, passport, card and phone numbers, links and logins removed; the title and type of each normal note it found, and how it matched; sensitive notes as their type only; and the notes your agent opened that search missed.</p><p>Never files, note text, field values or secrets. Deleting your account deletes the samples too.</p>",
  )}</div>`;

const usageRow = ({ on, events }: UsageSection) =>
  `<div id="usage-sharing">${shared(
    "Improve Kipi",
    on
      ? `${events} ${events === 1 ? "event" : "events"} shared, each kept 90 days. Turning it off deletes them.`
      : "Nothing about how you or your agents use Kipi is shared.",
    toggle(on, "Help improve Kipi", `data-usage="${!on}"`),
    "<p>So the Kipi team can see where people get stuck, tied to your account: the pages you open, the controls you press, how long things take, errors, and forms you start and leave. For your agents: which tools they call, whether each call worked, why one failed, and problems they report to the team in their own words, with IDs, links and logins removed.</p><p>Never what you type, what a note says, files or secrets, except a message you write to the team yourself.</p>",
  )}</div>`;

const section = (heading: string, body: string, id = "") =>
  body && `<section${id && ` id="${id}"`}><h3>${heading}</h3>${body}</section>`;

export function accountPage({
  user,
  email,
  passkeys = [],
  connections = [],
  blocked = [],
  github,
  orcid,
  plan,
  emails,
  sharing,
  usage,
  inCompany = false,
}: Account): Response {
  const open = connections.filter(({ connection }) => !seesNothing(connection)).length;
  const heading = `${COUNTS[open] ?? open} ${open === 1 || open === 0 ? "agent" : "agents"} can <span>open your record${open === 0 ? " yet" : ""}.</span>`;
  return page({
    title: "Your account",
    heading,
    places: true,
    styles: ACCOUNT_STYLES,
    script: `const ME = ${JSON.stringify(user ?? null).replaceAll("<", String.raw`\u003c`)};\n${ACCOUNT_SCRIPT}`,
    body: `<div class="account">
<div id="connection-permissions"><ul class="agents">${connections.map((one) => agentRow(one, inCompany)).join("")}${blocked.map(blockedRow).join("")}</ul></div>
${section(connections.length > 0 ? "Connect another agent" : "Connect an agent", CONNECT, "connect-agent")}
${section(
  "You",
  `${row("Signed in as", email ? escape(email) : "You", '<button type="button" class="quiet" id="manage">Manage sign-in</button>', "Email, Google and where you’re signed in")}${passkeyRow(passkeys)}${plan ? planRow(plan) : ""}`,
  "you",
)}
${section(
  "Background",
  `<fieldset class="background"><legend>Easy on your eyes, on this device.</legend>
<label><input type="radio" name="background" value="black"><i aria-hidden="true"></i>Black</label>
<label><input type="radio" name="background" value="white"><i aria-hidden="true"></i>Cream</label>
<label><input type="radio" name="background" value="device"><i aria-hidden="true"></i>Like my device</label></fieldset>`,
  "background",
)}
${section("Brings things in", `${github ? githubRows(github) : ""}${orcid ? orcidRow(orcid) : ""}`, "connectors")}
${section(
  "Emails to you",
  emails
    ? `${row("Expiry reminders", "", toggle(emails.reminders, "Expiry reminders", 'data-email="reminders"'), "Before a passport, score or other item expires")}${row("Weekly questions", "", toggle(emails.questions, "Weekly questions", 'data-email="questions"'), "On Mondays, while questions wait")}`
    : "",
  "emails",
)}
${section("Shared with the Kipi team", `${sharing ? sharingRow(sharing) : ""}${usage ? usageRow(usage) : ""}`, "sharing")}
<button type="button" class="quiet" id="sign-out">Sign out</button></div>`,
  });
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
    | "filesOpenSince"
    | "holdDays"
    | "rev"
    | "createdAt"
    | "selection"
  >;
  readonly calls: ReadonlyArray<AuditCall>;
}

function describeCall(call: AuditCall): string {
  const paths = call.notes.map((note) => note.path ?? "a deleted note");
  const shown = paths.slice(0, 3).join(", ") + (paths.length > 3 ? ` and ${paths.length - 3} more` : "");
  const how = [call.approvalId && "with your approval", call.background && "by background filing"].filter(
    Boolean,
  );
  return `${escape(DID[call.tool] ?? call.tool)}${shown && `: ${escape(shown)}`}${how.length > 0 ? ` <span class="note">${how.join(", ")}</span>` : ""}`;
}
