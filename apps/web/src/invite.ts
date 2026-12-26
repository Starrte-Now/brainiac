import type { Claim } from "./companies.ts";

const KEPT = "kipi:invite";

/**
 * The invite a link carries. It sits after the #, so no server log holds it, and it leaves the address at once. Signing
 * in reloads the page, so this tab keeps it until it is answered. Someone signed out may be sent to sign in before this
 * page is up, so the shell reads it too, on their way there (Shell.tsx).
 */
export function linkHere(): Claim | undefined {
  const linked = location.hash.slice(1);
  try {
    if (linked) sessionStorage.setItem(KEPT, linked);
    const token = linked || sessionStorage.getItem(KEPT);
    if (linked) history.replaceState(history.state, "", location.pathname);
    return token ? { token } : undefined;
  } catch {
    return linked ? { token: linked } : undefined;
  }
}

export const forgetLink = () => {
  try {
    sessionStorage.removeItem(KEPT);
  } catch {}
};
