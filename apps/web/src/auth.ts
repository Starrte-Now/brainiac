// `kipiAuth`: whoever signs people in, as the Worker's `/auth.js` wraps it for every page of the site
// (apps/worker/src/auth/pages.ts `authScript`): Clerk, or a dev session's stand-ins. The shell loads that script
// before the app (routes/__root.tsx). Where it didn't load (a test, or the script unreachable offline) requests go
// out as they are and a passkey check says it couldn't be done.
import { track } from "./usage.ts";

export const fresh = () => globalThis.kipiAuth?.fresh().catch(() => undefined);

export const passkey = async (action?: string): Promise<boolean | string> => {
  const start = performance.now();
  const said = (outcome: "signed" | "unanswered" | "refused") =>
    track("passkey", { outcome, ms: Math.round(performance.now() - start) });
  try {
    const answered = (await globalThis.kipiAuth?.passkey(action)) ?? false;
    said(answered ? "signed" : "unanswered");
    return answered;
  } catch (error) {
    said("refused");
    return error instanceof Error && error.message ? error.message : false;
  }
};

/** Set by the sign-in page (apps/worker/src/auth/pages.ts) when it finds a live session and sends the person on. */
const SENT_BACK = "kipi:sent-back";

export const sentBack = () => {
  try {
    return sessionStorage.getItem(SENT_BACK) !== null;
  } catch {
    return false;
  }
};

export const forgetSentBack = () => {
  try {
    sessionStorage.removeItem(SENT_BACK);
  } catch {}
};
