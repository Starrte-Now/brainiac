const KEY = "site";

export async function siteOrigin(): Promise<string | undefined> {
  const { [KEY]: site } = await chrome.storage.local.get(KEY);
  if (typeof site !== "string") return undefined;
  return (await chrome.permissions.contains({ origins: [`${site}/*`] })) ? site : undefined;
}

export function originOf(input: string): string | undefined {
  const text = input.trim();
  try {
    const url = new URL(text.includes("://") ? text : `https://${text}`);
    const local = url.protocol === "http:" && url.hostname === "localhost";
    return url.protocol === "https:" || local ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Asks Chrome for the site's origin (a user gesture must start this) and keeps it. */
export async function setSite(origin: string): Promise<boolean> {
  if (!(await chrome.permissions.request({ origins: [`${origin}/*`] }))) return false;
  await chrome.storage.local.set({ [KEY]: origin });
  return true;
}

export type Ask =
  | { readonly kind: "fills"; readonly tabId: number }
  | { readonly kind: "fill"; readonly tabId: number; readonly fillId: string }
  | { readonly kind: "dismiss"; readonly fillId: string };

export interface Fill {
  readonly id: string;
  readonly url: string;
  readonly expiresAt: number;
  readonly fields: ReadonlyArray<{ readonly field: string } & ({ value: string } | { secret: string })>;
}

export type Answer =
  | { readonly fills: ReadonlyArray<Fill> }
  | { readonly filled: ReadonlyArray<string>; readonly missing: ReadonlyArray<string> }
  | { readonly signing: true }
  | { readonly dismissed: boolean }
  | { readonly error: string };

export interface Line {
  readonly text: string;
  readonly tone: "ok" | "error" | "muted";
}

export function said(answer: Answer): ReadonlyArray<Line> {
  if ("error" in answer) return [{ text: answer.error, tone: "error" }];
  if (!("filled" in answer)) return [];
  return [
    ...(answer.filled.length > 0
      ? [
          {
            text: `Filled ${answer.filled.join(", ")}. Check them, then submit it yourself.`,
            tone: "ok" as const,
          },
        ]
      : []),
    ...(answer.missing.length > 0
      ? [{ text: `Not found on this page: ${answer.missing.join(", ")}.`, tone: "error" as const }]
      : []),
  ];
}

export const linesOf = (kept: unknown): ReadonlyArray<Line> =>
  Array.isArray(kept)
    ? kept.flatMap((line: unknown) =>
        typeof line === "object" &&
        line !== null &&
        "text" in line &&
        typeof line.text === "string" &&
        "tone" in line &&
        (line.tone === "ok" || line.tone === "error" || line.tone === "muted")
          ? [{ text: line.text, tone: line.tone }]
          : [],
      )
    : [];
