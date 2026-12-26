// The page's working search: values, each with the line of the document that proves it.
import { find } from "./facts.ts";
import type { Fact } from "./facts.ts";
import { inputAt, one } from "./math.ts";

/** Slides a copy of the document behind the window until its line is in the middle. */
function show(window: HTMLElement, { paper, line }: NonNullable<Fact["source"]>) {
  let sheet = window.querySelector<HTMLElement>(".pp");
  if (!sheet || window.dataset["paper"] !== paper) {
    const original = one(`.stage [data-paper=${paper}]`);
    const copy = original.cloneNode(true);
    if (!(copy instanceof HTMLElement)) return;
    copy.removeAttribute("style");
    copy.classList.remove("sheet");
    for (const styled of copy.querySelectorAll("[style]")) styled.removeAttribute("style");
    window.replaceChildren(copy);
    window.dataset["paper"] = paper;
    sheet = copy;
  }
  const across = Number(sheet.dataset["across"] ?? 42);
  sheet.style.fontSize = `${window.clientWidth / (across - 1)}px`;
  const target = one(`[data-line=${line}]`, sheet);
  for (const other of sheet.querySelectorAll(".ln")) other.classList.toggle("hit", other === target);
  let y = target.offsetTop + target.offsetHeight / 2;
  for (let up = target.offsetParent; up instanceof HTMLElement && up !== sheet; up = up.offsetParent)
    y += up.offsetTop;
  const top = Math.min(0, Math.max(window.clientHeight - sheet.offsetHeight, window.clientHeight / 2 - y));
  sheet.style.transform = `translate(-1%,${top}px)`;
}

export function startSearch(still: boolean, changed: () => void) {
  const input = inputAt("#find");
  const typed = one(".ghost span");
  const list = one("#found");
  const preview = one(".ans .strip");
  const said = one("[data-said]");
  let results: ReadonlyArray<Fact> = [];
  let chosen = 0;
  let touched = false;

  function choose(index: number) {
    chosen = index;
    for (const [i, option] of [...list.children].entries())
      option.setAttribute("aria-selected", String(i === index));
    const fact = results[index];
    if (fact) input.setAttribute("aria-activedescendant", `found-${fact.id}`);
    else input.removeAttribute("aria-activedescendant");
    preview.style.visibility = fact?.source ? "" : "hidden";
    if (fact?.source) show(preview, fact.source);
  }

  function row(fact: Fact, index: number) {
    const item = document.createElement("li");
    item.id = `found-${fact.id}`;
    item.role = "option";
    const name = document.createElement("span");
    name.className = "n";
    const detail = document.createElement("small");
    detail.textContent = fact.detail;
    name.append(fact.name, detail);
    const value = document.createElement("span");
    value.className = "v";
    value.textContent = fact.value;
    item.append(name, value);
    item.addEventListener("pointerenter", () => choose(index));
    item.addEventListener("click", () => void copy(fact));
    return item;
  }

  function draw() {
    typed.textContent = input.value;
    results = find(input.value);
    list.replaceChildren(...results.map(row));
    const none = input.value.trim() !== "" && results.length === 0;
    said.textContent = none ? "Nothing in this memory matches that." : "Try";
    choose(0);
    changed();
  }

  async function copy(fact: Fact) {
    try {
      await navigator.clipboard.writeText(fact.value);
      said.textContent = `Copied ${fact.value}`;
    } catch {
      said.textContent = `${fact.name}: ${fact.value}`;
    }
  }

  input.addEventListener("input", () => {
    touched = true;
    draw();
  });
  input.addEventListener("focus", () => {
    touched = true;
    changed();
  });
  input.addEventListener("blur", changed);
  input.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0 && results.length > 0) {
      event.preventDefault();
      choose((chosen + step + results.length) % results.length);
    }
    const fact = results[chosen];
    if (event.key === "Enter" && fact) void copy(fact);
  });
  for (const example of document.querySelectorAll<HTMLButtonElement>("[data-try]"))
    example.addEventListener("click", () => {
      touched = true;
      input.value = example.dataset["try"] ?? "";
      draw();
    });

  // The preview measures lines of text, so it lines up again once the documents' fonts arrive.
  void document.fonts.ready.then(() => choose(chosen));

  // It types once when you reach it, unless you got there first.
  const word = "warranty";
  if (still) {
    input.value = word;
    draw();
    return;
  }
  const seen = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      let length = 0;
      const type = () => {
        if (touched) return;
        length++;
        input.value = word.slice(0, length);
        draw();
        if (length < word.length) setTimeout(type, 95);
      };
      setTimeout(type, 420);
    },
    { rootMargin: "0px 0px -42% 0px" },
  );
  seen.observe(input);
  draw();
}
