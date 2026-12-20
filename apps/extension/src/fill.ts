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
  const SKIP = new Set(["hidden", "submit", "button", "reset", "image", "file", "checkbox", "radio"]);
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- Chrome sends only this function's source.
  const norm = (text: string) =>
    text
      .replaceAll(/\s+/g, " ")
      .replace(/[\s*:]+$/, "")
      .trim()
      .toLowerCase();
  const controls = [...document.querySelectorAll<Control>("input, select, textarea")].filter(
    (el) =>
      !(el instanceof HTMLInputElement && SKIP.has(el.type)) &&
      !el.disabled &&
      !(el instanceof HTMLSelectElement ? false : el.readOnly) &&
      // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- older Chrome lacks checkVisibility, and undefined counts as visible.
      el.checkVisibility?.() !== false,
  );
  const namesOf = (el: Control) =>
    [
      el.id,
      el.name,
      el.getAttribute("aria-label") ?? "",
      ...[...(el.labels ?? [])].map((l) => l.textContent ?? ""),
    ]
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

  const put = (el: Control, value: string) => {
    if (el instanceof HTMLSelectElement) {
      const option = [...el.options].find((o) => o.value === value || norm(o.text) === norm(value));
      if (!option) return false;
      el.value = option.value;
    } else {
      // The prototype's setter, so a framework that wraps `value` (React) sees the change as the person's.
      const proto =
        el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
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
