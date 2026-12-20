import { must } from "./must.ts";

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

function hostOf(url: URL): string {
  return url.hostname.replace(/\.$/, "");
}

export function savedDomain(input: string): string | undefined {
  const text = input.trim().toLowerCase();
  let url: URL;
  try {
    url = new URL(text.includes("://") ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  const host = hostOf(url);
  const labels = host.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) return undefined;
  if (/^\d+$/.test(labels.at(-1) ?? "")) return undefined;
  return host;
}

export function pageHost(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") return undefined;
    return hostOf(parsed);
  } catch {
    return undefined;
  }
}

export type Placement = "on" | "lookalike" | "elsewhere";

export function placement(host: string, domain: string): Placement {
  if (host === domain || host.endsWith(`.${domain}`)) return "on";
  return lookalike(host, domain) ? "lookalike" : "elsewhere";
}

const CONFUSABLE: ReadonlyArray<readonly [RegExp, string]> = [
  [/rn/g, "m"],
  [/vv/g, "w"],
  [/cl/g, "d"],
  [/0/g, "o"],
  [/[1i]/g, "l"],
  [/5/g, "s"],
];
const fold = (text: string) => CONFUSABLE.reduce((out, [from, to]) => out.replace(from, to), text);

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_row, i) =>
    Array.from({ length: b.length + 1 }, (_cell, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  const at = (i: number, j: number) => must(d[i]?.[j], "distance cell");
  for (let i = 1; i <= a.length; i++) {
    const row = must(d[i], "distance row");
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        best = Math.min(best, at(i - 2, j - 2) + 1);
      row[j] = best;
    }
  }
  return at(a.length, b.length);
}

function lookalike(host: string, domain: string): boolean {
  const labels = host.split(".");
  if (labels.some((label) => label.startsWith("xn--"))) return true;
  const names = new Set(
    domain
      .split(".")
      .slice(0, -1)
      .filter((label) => label.length >= 3)
      .map(fold),
  );
  if (host.split(/[.-]/).some((token) => names.has(fold(token)))) return true;
  const tail = labels.slice(-domain.split(".").length).join(".");
  return distance(fold(tail), fold(domain)) <= 1;
}
