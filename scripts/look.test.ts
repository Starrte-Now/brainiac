import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vite-plus/test";

// The app, the account pages, the extension and the public site share one look. Each has its own stylesheet, so
// the app's tokens are the original and the others' copies are held to them.
const ROOT = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const APP = read("apps/web/src/styles.css");
const LOOK = read("apps/web/src/look.css");

type Tokens = Readonly<Record<string, string>>;
const hex = (color: string) => color.toLowerCase().replace(/^#([\da-f])([\da-f])([\da-f])$/, "#$1$1$2$2$3$3");
function tokens(css: string, theme: "dark" | "cream"): Tokens {
  const block = theme === "dark" ? /:root\s*\{([^}]*)\}/g : /\[data-theme="?white"?\]\s*\{([^}]*)\}/g;
  return Object.fromEntries(
    [...css.matchAll(block)]
      .flatMap((match) => [...(match[1] ?? "").matchAll(/--([\w-]+):\s*(#[\da-f]{3,6})\b/gi)])
      .map((match) => [match[1] ?? "", hex(match[2] ?? "")]),
  );
}

/** Each copy's own names for the app's tokens. */
const COPIES: Readonly<Record<string, Tokens>> = {
  "apps/worker/src/auth/pages.ts": {
    bg: "bg",
    raised: "bg-raised",
    input: "bg-input",
    hover: "bg-hover",
    line: "border",
    "line-2": "border-strong",
    fg: "fg",
    muted: "fg-muted",
    faint: "fg-faint",
    accent: "accent",
    "on-accent": "accent-ink",
    danger: "danger",
  },
  "apps/extension/src/extension.css": Object.fromEntries(
    ["bg", "bg-raised", "bg-input", "bg-hover", "border", "border-strong", "fg", "fg-muted", "fg-faint"]
      .concat(["accent", "accent-ink", "ok", "danger"])
      .map((name) => [name, name]),
  ),
  "apps/marketing/src/styles/site.css": {
    bg: "bg",
    ink: "fg",
    line: "border",
    amber: "amber",
    ok: "ok",
    paper: "paper",
  },
};

const THEMES = ["dark", "cream"] as const;

const luminance = (color: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((at) => Number.parseInt(color.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

describe("the shared look", () => {
  it.each(Object.keys(COPIES))("%s uses the app's colours", (path) => {
    const off = THEMES.flatMap((theme) => {
      const app = tokens(APP, theme);
      const copy = tokens(read(path), theme);
      return Object.entries(COPIES[path] ?? {})
        .filter(([name, original]) => copy[name] !== undefined && copy[name] !== app[original])
        .map(
          ([name, original]) =>
            `${theme} --${name} is ${copy[name]}, the app's --${original} ${app[original]}`,
        );
    });
    expect(off).toEqual([]);
  });

  it.each(THEMES)("text stays readable on every ground, in %s", (theme) => {
    const app = tokens(APP, theme);
    const faint = ["fg", "fg-prose", "fg-muted", "fg-faint", "ok", "danger"].flatMap((text) =>
      ["bg", "bg-raised", "bg-input"]
        .map((ground) => ({ text, ground, is: contrast(app[text] ?? "", app[ground] ?? "") }))
        .filter(({ is }) => !(is >= 4.5))
        .map((pair) => `--${pair.text} on --${pair.ground}: ${pair.is.toFixed(2)}`),
    );
    expect(faint, "WCAG AA needs 4.5").toEqual([]);
  });

  // Amber means "this needs you": the count beside Needs you, the point of a value being checked, what's waiting, a
  // text cursor and the highlighter. On a phone's Home it also marks the notes an AI used this week. As a warning, a
  // badge, a hover or decoration it stops meaning either.
  it("keeps amber for what needs the person, and what their AI used", () => {
    const uses = [...`${LOOK}\n${APP}`.matchAll(/([^{}]+)\{([^{}]*var\(--amber\)[^{}]*)\}/g)].map((match) =>
      (match[1] ?? "")
        .replaceAll(/\/\*[\s\S]*?\*\//g, "")
        .trim()
        .replaceAll(/\s+/g, " "),
    );
    expect(uses.toSorted()).toEqual(
      [
        ".brief-lines a[data-chosen]",
        ".brief-lines a[data-used]",
        ".brief-map [data-used]",
        ".brief-said b",
        ".card:not(:has(.focus)) .settling:not([data-done]) .fill",
        ".diary-entry mark",
        ".dot, .tray h2[data-needed]::before",
        ".drop-anywhere::before",
        ".figure .point",
        ".needs-place b",
        '.palette [data-slot="command-input"]',
        ".requirements li[data-next] > svg",
        ".requirements li[data-next] > svg path",
        "input.figure-input",
      ].toSorted(),
    );
  });

  it("sets no label in capitals", () => {
    // A first letter alone makes a sentence of a stored word.
    const loud = ["apps/web/src/styles.css", "apps/web/src/look.css", ...Object.keys(COPIES)].flatMap(
      (path) =>
        [...read(path).matchAll(/([^{}]+)\{[^{}]*text-transform:\s*uppercase/g)]
          .map((match) => (match[1] ?? "").trim())
          .filter((selector) => !selector.endsWith("::first-letter"))
          .map((selector) => `${path}: ${selector}`),
    );
    expect(loud).toEqual([]);
  });
});
