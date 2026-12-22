// What runs inside the portal's tab when the person presses Fill. `chrome.scripting.executeScript` sends this
// function's source alone, so it closes over nothing and every helper lives inside it.

export interface Released {
  readonly field: string;
  readonly value: string;
}

export type Filled =
  | { readonly filled: ReadonlyArray<string>; readonly missing: ReadonlyArray<string> }
  | { readonly refused: string };

export function fillPage(fields: ReadonlyArray<Released>, url: string): Filled {
  if (location.href.split("#")[0] !== url.split("#")[0])
    return { refused: "The page moved after you pressed Fill, so nothing was filled. Press Fill again." };

  type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const SKIP = new Set(["hidden", "submit", "button", "reset", "image", "file"]);
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- Chrome sends only this function's source.
  const norm = (text: string) =>
    text
      .replaceAll(/\s+/g, " ")
      .replace(/[\s*:]+$/, "")
      .trim()
      .toLowerCase();
  const isRadio = (el: Control): el is HTMLInputElement =>
    el instanceof HTMLInputElement && el.type === "radio";
  const labelsOf = (el: Control) => [
    el.getAttribute("aria-label") ?? "",
    ...[...(el.labels ?? [])].map((label) => {
      // A label around its own dropdown holds every option's text too.
      const words = label.cloneNode(true);
      if (words instanceof Element)
        for (const inner of words.querySelectorAll("select, textarea")) inner.remove();
      return words.textContent ?? "";
    }),
  ];
  const visible = [...document.querySelectorAll<Control>("input, select, textarea")].filter(
    (el) =>
      !(el instanceof HTMLInputElement && SKIP.has(el.type)) &&
      !el.disabled &&
      !(el instanceof HTMLSelectElement ? false : el.readOnly) &&
      // A styled radio or checkbox hides the real one and shows its label.
      [el, ...(isRadio(el) || el.type === "checkbox" ? (el.labels ?? []) : [])].some(
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- older Chrome lacks checkVisibility.
        (shown) => shown.checkVisibility?.() ?? true,
      ),
  );
  const groupOf = (el: Control) =>
    visible
      .filter((other) => isRadio(other) && other.name === el.name && other.form === el.form)
      .filter(isRadio);
  // A question answered by radio buttons is one control: its first button stands for the group.
  const controls = visible.filter((el) => !isRadio(el) || el.name === "" || groupOf(el)[0] === el);
  /** The question over a set of choices: its fieldset's legend, or the label of its ARIA group. */
  const questionOf = (el: Control) => {
    const group = el.closest("[role=radiogroup], [role=group], fieldset");
    if (!group) return [];
    const ids = (group.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter((id) => id !== "");
    return [
      group.getAttribute("aria-label") ?? "",
      group.querySelector(":scope > legend")?.textContent ?? "",
      ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" "),
    ];
  };
  const namesOf = (el: Control) =>
    (isRadio(el) ? [el.name, ...questionOf(el)] : [el.id, el.name, ...labelsOf(el)])
      .map(norm)
      .filter((name) => name !== "");
  const named = new Map(controls.map((el) => [el, namesOf(el)]));
  const matches = fields.map(({ field }) => controls.filter((el) => named.get(el)?.includes(norm(field))));

  const holds = new Map<HTMLFormElement | null, number>();
  for (const found of matches)
    for (const form of new Set(found.map((el) => el.form))) holds.set(form, (holds.get(form) ?? 0) + 1);
  const most = Math.max(0, ...holds.values());
  const best = [...holds].filter(([, count]) => count === most);
  if (best.length > 1)
    return {
      refused: "Two forms on this page fit these fields, so nothing was filled. Fill this one yourself.",
    };
  const form = best[0]?.[0];

  /** A date or month box takes only ISO text, whatever order its page shows. A day and month that could swap stay out. */
  const isoFor = (el: Control, value: string) => {
    const text = value.trim();
    if (el.type === "month") {
      const [, m = "", y] = /^(\d{1,2})[./-](\d{4})$/.exec(text) ?? [];
      return y === undefined ? text : `${y}-${m.padStart(2, "0")}`;
    }
    const [, a = "", mark, b = "", y] = /^(\d{1,2})([./-])(\d{1,2})[./-](\d{4})$/.exec(text) ?? [];
    if (el.type !== "date" || y === undefined) return value;
    if (mark === "." || Number(a) > 12 || a === b) return `${y}-${b.padStart(2, "0")}-${a.padStart(2, "0")}`;
    return Number(b) > 12 ? `${y}-${a.padStart(2, "0")}-${b.padStart(2, "0")}` : value;
  };
  const YES = new Set(["yes", "true", "on", "checked", "x", "1", "ja", "oui", "sí", "si", "হ্যাঁ"]);
  const NO = new Set(["no", "false", "off", "unchecked", "0", "nein", "non", "না"]);
  const put = (el: Control, value: string) => {
    if (isRadio(el)) {
      const wanted = norm(value);
      const chosen = (el.name === "" ? [el] : groupOf(el)).find(
        (choice) => norm(choice.value) === wanted || labelsOf(choice).some((label) => norm(label) === wanted),
      );
      if (chosen && !chosen.checked) chosen.click();
      return chosen?.checked ?? false;
    }
    if (el.type === "checkbox" && el instanceof HTMLInputElement) {
      const wanted = norm(value);
      const on = YES.has(wanted) || norm(el.value) === wanted || labelsOf(el).some((l) => norm(l) === wanted);
      if (!on && !NO.has(wanted)) return false;
      if (el.checked !== on) el.click();
      return el.checked === on;
    }
    if (el instanceof HTMLSelectElement) {
      const option = [...el.options].find((o) => o.value === value || norm(o.text) === norm(value));
      if (!option) return false;
      el.value = option.value;
    } else {
      // The prototype's setter, so a framework that wraps `value` (React) sees the change as the person's.
      const proto =
        el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const before = el.value;
      const set = (text: string) => Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, text);
      set(isoFor(el, value));
      // A number or date box empties itself on text it can't hold, so that field isn't filled.
      if (el.value === "" && value !== "") {
        set(before);
        return false;
      }
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
  const filled: Array<string> = [];
  const missing: Array<string> = [];
  fields.forEach(({ field, value }, i) => {
    const here = (matches[i] ?? []).filter((el) => form !== undefined && el.form === form);
    const [only] = here;
    if (here.length === 1 && only && put(only, value)) filled.push(field);
    else missing.push(field);
  });
  return { filled, missing };
}
