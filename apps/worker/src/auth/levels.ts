import type { Connection, Level } from "@kipi/base";

const DAYS = [1, 3, 7, 14, 30];

const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);

type Shown = Pick<Connection, "kind" | "level" | "holdDays" | "rev" | "selection">;

/** What a connection does now, on its row. */
export const doesNow = ({ level, holdDays }: Shown): string =>
  ({ read: "Reads", propose: "Suggests changes", write: `Edits, and changed facts wait ${days(holdDays)}` })[
    level
  ];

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
  return `<form class="levels" data-levels="${id}" data-level="${level}" data-hold="${holdDays}" data-rev="${rev}" hidden>
<fieldset><legend>What can ${kind === "cli" ? "agents on this laptop" : name} do?</legend>
${choices(connection)
  .map(
    ([value, label, note]) =>
      `<label><input type="radio" name="level" value="${value}"${value === level ? " checked" : ""}><strong>${label}</strong><span class="note">${note}</span></label>`,
  )
  .join("\n")}</fieldset>
<label class="wait" hidden>Changed facts wait <select name="holdDays">${options.map((n) => `<option value="${n}"${n === holdDays ? " selected" : ""}>${days(n)}</option>`).join("")}</select></label>
<p class="failed" role="alert"></p>
<div class="row"><button>Save</button><button type="button" class="quiet" data-cancel>Cancel</button></div>
</form>`;
}

export const LEVEL_STYLES = `.levels{margin:0}.levels fieldset{border:0;margin:0;padding:0;min-width:0}.levels legend{padding:0 0 9px;font-weight:600}
.levels fieldset label{display:grid;grid-template-columns:17px minmax(0,1fr);gap:2px 10px;padding:11px 0;border-bottom:1px solid var(--line);font-size:14px;color:var(--fg);cursor:pointer}.levels fieldset label:first-of-type{border-top:1px solid var(--line)}
.levels input{width:17px;height:17px;margin:2px 0 0;padding:0;accent-color:var(--accent)}.levels label strong{font-weight:600}.levels label .note{grid-column:2;font-weight:400}
.levels .wait{display:flex;align-items:center;gap:10px;margin:12px 0 0;font-size:14px;font-weight:400;color:var(--fg)}.levels select{min-height:40px;padding:0 10px;font:inherit;color:inherit;background:var(--raised);border:1px solid var(--line-2);border-radius:6px}
.levels .row{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.changing>:not(.levels,strong){display:none!important}.failed{margin:10px 0 0;color:var(--danger)}.failed:empty{display:none}button:disabled{opacity:.5;cursor:default}`;

export const editLevels = `
for (const form of document.querySelectorAll("[data-levels]")) {
  const row = form.closest("li");
  const open = row.querySelector("[data-change]");
  const save = form.querySelector("button:not([type])");
  const levels = ["read", "propose", "write"];
  const was = { level: form.dataset.level, holdDays: Number(form.dataset.hold) };
  const picked = () => {
    const level = form.elements.level.value;
    return { level, holdDays: level === "write" ? Number(form.elements.holdDays.value) : was.holdDays };
  };
  const show = () => {
    const { level, holdDays } = picked();
    const more = levels.indexOf(level) > levels.indexOf(was.level) || holdDays < was.holdDays;
    form.querySelector(".wait").hidden = level !== "write";
    save.textContent = more ? "Save with your passkey" : "Save";
    save.disabled = level === was.level && holdDays === was.holdDays;
  };
  form.onchange = show;
  open.onclick = () => {
    form.reset();
    show();
    failed.textContent = "";
    form.hidden = false;
    row.classList.add("changing");
    form.querySelector("input:checked").focus();
  };
  form.querySelector("[data-cancel]").onclick = () => {
    form.hidden = true;
    row.classList.remove("changing");
    open.focus();
  };
  const failed = form.querySelector(".failed");
  const lock = (on) => { for (const control of form.elements) control.disabled = on; };
  form.onsubmit = run(async () => {
    const url = "/api/connections/" + encodeURIComponent(form.dataset.levels) + "/level";
    const change = { ...picked(), rev: Number(form.dataset.rev) };
    const send = (challenge) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...change, challenge }) });
    lock(true);
    failed.textContent = "";
    try {
      let res = await send();
      if (res.status === 409) {
        const { challenge } = await res.json();
        await kipiAuth.ready;
        if (!challenge || !(await kipiAuth.passkey(challenge))) throw new Error("No passkey answered, so nothing changed.");
        res = await send(challenge);
      }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "That didn't save. Try again.");
      location.reload();
    } catch (error) {
      lock(false);
      show();
      failed.textContent = error.message;
      save.focus();
      failed.scrollIntoView({ block: "nearest" });
    }
  });
}`;
