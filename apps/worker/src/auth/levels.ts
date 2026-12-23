import type { Connection, Level } from "@kipi/base";

const DAYS = [1, 3, 7, 14, 30];

const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);

type Shown = Pick<Connection, "kind" | "level" | "holdDays" | "rev" | "selection">;

function choices({ kind, selection }: Shown): ReadonlyArray<readonly [Level, string, string]> {
  const folder = kind === "cli" ? " Notes you save in this laptop's folder still sync at once." : "";
  return [
    [
      "read",
      "Read",
      `Answers from your notes, and changes none of them.${folder && " Your own edits in this laptop's folder stop syncing too."}`,
    ],
    [
      "propose",
      "Suggest",
      `Every change to a note waits for you to accept it. Its questions and inbox items show at once.${folder}`,
    ],
    [
      "write",
      "Edit",
      `New notes save at once. A change to a role, grade or other fact waits, as does a note that replaces one, and you can stop it. Anything you've checked still needs your passkey.${selection ? "" : " It can also ask to fill forms from your saved secrets."}${folder}`,
    ],
  ];
}

/** `id` and `name` come escaped. */
export function levelForm(id: string, name: string, connection: Shown): string {
  const { kind, level, holdDays, rev } = connection;
  const options = [...new Set([...DAYS, holdDays])].toSorted((a, b) => a - b);
  return `<form class="levels" data-levels="${id}" data-level="${level}" data-hold="${holdDays}" data-rev="${rev}">
<fieldset><legend>What can ${kind === "cli" ? "agents on this laptop" : name} do?</legend>
${choices(connection)
  .map(
    ([value, label, note]) =>
      `<label><input type="radio" name="level" value="${value}"${value === level ? " checked" : ""}><strong>${label}</strong><span class="note">${note}</span></label>`,
  )
  .join("\n")}</fieldset>
<label class="wait" hidden>Changed facts wait <select name="holdDays">${options.map((n) => `<option value="${n}"${n === holdDays ? " selected" : ""}>${days(n)}</option>`).join("")}</select></label>
<p class="failed" role="alert"></p>
<div class="choices"><button disabled>Save</button><button type="button" class="quiet" data-cancel>Cancel</button></div>
</form>`;
}

interface Grant {
  /** After `/api/connections/`, and already escaped, as is `asks`. */
  readonly path: string;
  readonly on: boolean;
  readonly asks: string;
  readonly off: readonly [label: string, note: string];
  readonly allow: readonly [label: string, note: string];
}

/** A yes or no about one connection. Yes takes the person's passkey. */
export function grantForm({ path, on, asks, off, allow }: Grant): string {
  return `<form class="levels" data-grant="${path}">
<fieldset><legend>${asks}</legend>
${[
  { value: false, words: off },
  { value: true, words: allow },
]
  .map(
    ({ value, words: [label, note] }) =>
      `<label><input type="radio" name="on" value="${value}"${value === on ? " checked" : ""}><strong>${label}</strong><span class="note">${note}</span></label>`,
  )
  .join("\n")}</fieldset>
<p class="failed" role="alert"></p>
<div class="choices"><button disabled>Save</button><button type="button" class="quiet" data-cancel>Cancel</button></div>
</form>`;
}

export const GRANT_STYLES = `.levels fieldset{border:0;margin:0 -14px!important;padding:0;min-width:0}.levels legend{padding:0 14px 10px;font-weight:600}
.levels fieldset label{display:grid;grid-template-columns:20px minmax(0,1fr);gap:2px 14px;padding:13px 14px;border-radius:14px;font-size:17px;color:var(--fg);cursor:pointer;transition:background .12s var(--ease)}.levels fieldset label:hover{background:var(--raised)}.levels fieldset label:has(:checked){background:var(--input)}
.levels input{appearance:none;width:20px;height:20px;margin:3px 0 0;padding:0;background:none;border:2px solid var(--line-2);border-radius:50%}.levels input:checked{border:6px solid var(--accent)}.levels label strong{font-weight:600}.levels label .note{grid-column:2;font-size:16px;font-weight:400}
.levels .wait{display:flex;align-items:center;gap:10px;margin:12px 0 0;font-size:16px;font-weight:400;color:var(--fg)}.levels select{min-height:44px;padding:0 12px;font:inherit;color:inherit;background:var(--input);border:0;border-radius:10px}
.failed{margin-top:12px!important;color:var(--danger)!important}.failed:empty{display:none}button:disabled{opacity:.5;cursor:default}`;

/** Both kinds of form. `signed` and `closeFold` are the account page's (account-client.ts). */
export const GRANT_SCRIPT = `
for (const form of document.querySelectorAll(".levels")) {
  const save = form.querySelector("button:not([type])");
  const failed = form.querySelector(".failed");
  const { level, hold, rev, levels, grant } = form.dataset;
  const order = ["read", "propose", "write"];
  const picked = () => {
    if (grant) return { on: form.elements.on.value === "true" };
    const level = form.elements.level.value;
    return { level, holdDays: level === "write" ? Number(form.elements.holdDays.value) : Number(hold) };
  };
  form.reset();
  const was = picked();
  const show = () => {
    const now = picked();
    const more = grant ? now.on : order.indexOf(now.level) > order.indexOf(level) || now.holdDays < Number(hold);
    if (!grant) form.querySelector(".wait").hidden = now.level !== "write";
    save.disabled = JSON.stringify(now) === JSON.stringify(was);
    save.textContent = more && !save.disabled ? "Save with your passkey" : "Save";
  };
  form.onchange = show;
  form.closest(".fold").addEventListener("opened", () => {
    form.reset();
    failed.textContent = "";
    show();
  });
  const lock = (on) => { for (const control of form.elements) control.disabled = on; };
  form.onsubmit = run(async () => {
    const url = "/api/connections/" + (grant ?? encodeURIComponent(levels) + "/level");
    const change = grant ? picked() : { ...picked(), rev: Number(rev) };
    lock(true);
    failed.textContent = "";
    try {
      await signed(url, change);
    } catch (error) {
      lock(false);
      show();
      failed.textContent = error.message;
      failed.scrollIntoView({ block: "nearest" });
    }
  });
}`;
