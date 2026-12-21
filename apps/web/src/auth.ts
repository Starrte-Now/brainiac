// `kipiAuth`: whoever signs people in, as the Worker's `/auth.js` wraps it for every page of the site
// (apps/worker/src/auth/pages.ts `authScript`): Clerk, or a dev session's stand-ins. The shell loads that script
// before the app (routes/__root.tsx). Where it didn't load (a test, or the script unreachable offline) requests go
// out as they are and a passkey check says it couldn't be done.
import { track } from "./usage.ts";

interface Auth {
  /** Renews Clerk's one-minute session cookie if it is about to run out, so the next request carries a good one. */
  fresh(): Promise<void>;
  /**
   * Has the person sign with one of their Kipi passkeys (contract §4): for the one change `action` names, which
   * only the request approving that change can then use, once; with none, for opening originals. A person with no
   * passkey yet makes one instead, which counts as the same check. False if they didn't answer. Throws with the
   * Worker's reason when their answer was refused.
   */
  passkey(action?: string): Promise<boolean>;
}

declare global {
  // Only ever set by `/auth.js`.
  var kipiAuth: Auth | undefined;
}

/** Before a request to the site's own routes: a session cookie that is still good, where there is a session. */
export const fresh = () => globalThis.kipiAuth?.fresh().catch(() => undefined);

/**
 * Whether the person just checked a passkey, for the change `action` names if it names one: `true`, `false` if they
 * didn't answer (or there is no prompt here), or why their answer didn't count, to show them. Never throws.
 */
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
