export const picker = `<div class="picker" hidden>
<label><input type="checkbox" data-limited>Selected notes only</label>
<p class="note">Choose a project and its supporting notes individually. They follow renames and moves. Any matching folder or type also includes new and restored notes. Moving or changing type can add or remove access.</p>
<div data-rules>
<div data-choices></div>
<details><summary>Folders and note types</summary><div data-groups></div></details>
</div>
<p role="status" data-count></p>
<details><summary>Preview included and excluded notes</summary><div data-preview class="note"></div></details>
<p class="note">Whole notes include their text and links. Links grant no access to other notes. Files follow their document notes and sharing settings. Selecting notes turns off direct reads and named fills.</p>
</div>`;

export const choose = `
async function choose(root, url) {
  const res = await fetch(url);
  const data = res.ok && await res.json();
  if (!data) throw new Error("Can't load access. Reload this page.");
  const { notes, sensitive, selection, rev } = data;
  const limited = root.querySelector("[data-limited]");
  limited.checked = selection !== null;
  const chosen = {notes:new Set(selection?.notes), folders:new Set(selection?.folders), types:new Set(selection?.types)};
  const choices = root.querySelector("[data-choices]");
  const groups = root.querySelector("[data-groups]");
  choices.replaceChildren();
  groups.replaceChildren();
  const option = (area, key, value, text) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = chosen[key].has(value);
    input.onchange = () => {
      if (input.checked) chosen[key].add(value);
      else chosen[key].delete(value);
      preview();
    };
    label.append(input, text);
    area.append(label);
  };
  const folders = new Set(chosen.folders);
  // An empty record needs a way to grant access to the first project before it exists.
  const types = new Set([...chosen.types, "Project"]);
  for (const note of notes.toSorted((a,b)=>Number(b.type==="Project")-Number(a.type==="Project"))) {
    const parts = note.path.split("/");
    for (let i=1; i<parts.length; i++) folders.add(parts.slice(0,i).join("/"));
    if (note.type) types.add(note.type);
    option(choices, "notes", note.id, (note.type || "Note") + " · " + (note.title || note.path) + (note.title ? " · " + note.path : "") + (note.class==="sensitive" ? " (sensitive)" : ""));
  }
  for (const id of chosen.notes) if (!notes.some(n=>n.id===id)) option(choices,"notes",id,"Unavailable note · "+id);
  for (const folder of [...folders].sort()) option(groups,"folders",folder,folder+"/");
  for (const type of [...types].sort()) option(groups,"types",type,type);
  const value = () => limited.checked ? {notes:[...chosen.notes],folders:[...chosen.folders],types:[...chosen.types]} : null;
  const preview = () => {
    root.querySelector("[data-rules]").hidden = !limited.checked;
    const list = root.querySelector("[data-preview]");
    list.replaceChildren();
    const paths = [...chosen.folders].map(f=>f.normalize("NFC").toLowerCase()+"/");
    let included = 0;
    for (const note of notes) {
      const allowed = (sensitive || note.class==="normal") && (!limited.checked || chosen.notes.has(note.id) || chosen.types.has(note.type) || paths.some(f=>note.path.normalize("NFC").toLowerCase().startsWith(f)));
      if (allowed) included++;
      const row = document.createElement("div");
      row.textContent = (allowed ? "Included · " : "Excluded · ") + note.path;
      list.append(row);
    }
    root.querySelector("[data-count]").textContent = included + " included · " + (notes.length-included) + " excluded" + (sensitive ? (limited.checked ? " · Sensitive access within selection" : " · All sensitive notes and secret names") : " · Sensitive notes excluded");
  };
  limited.onchange = preview;
  preview();
  root.hidden = false;
  return {value,rev};
}
`;

/** `signed` is the account page's (account-client.ts). */
export const editSelection = `${choose}
for (const button of document.querySelectorAll("[data-select]")) {
  const fold = document.getElementById(button.getAttribute("aria-controls"));
  const root = fold.querySelector(".picker");
  const save = fold.querySelector("[data-save]");
  fold.addEventListener("opened", run(async () => {
    save.disabled = true;
    const url = "/api/connections/" + encodeURIComponent(button.dataset.select) + "/selection";
    const {value,rev} = await choose(root,url);
    save.disabled = false;
    save.onclick = run(() => signed(url, { selection: value(), rev }));
  }));
}
for (const button of document.querySelectorAll("[data-laptop]")) {
  button.onclick = run(async () => {
    if(!confirm("Disconnect this laptop? Copies already downloaded may remain."))return;
    const res=await fetch("/api/connections/"+encodeURIComponent(button.dataset.laptop)+"/disconnect",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    if(!res.ok)throw new Error("Couldn't disconnect. Reload the page.");
    location.reload();
  });
}`;
