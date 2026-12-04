// `brainiacAuth`: whoever signs people in, as the Worker's `/auth.js` wraps it for every page of the site
// (apps/worker/src/auth/pages.ts `authScript`): Clerk, or a dev session's stand-ins. The shell loads that script
// before the app (routes/__root.tsx). Where it didn't load (a test, or the script unreachable offline) requests go
// out as they are and a passkey check says it couldn't be done.
interface Auth {
  /** Renews Clerk's one-minute session cookie if it is about to run out, so the next request carries a good one. */
  fresh(): Promise<void>;
  /**
   * Has the person sign with one of their approval passkeys, which an approval needs (contract §4); false if they
   * didn't answer. Throws with the Worker's reason when their answer was refused.
   */
  passkey(): Promise<boolean>;
}

declare global {
  // Only ever set by `/auth.js`.
  var brainiacAuth: Auth | undefined;
}

/** Before a request to the site's own routes: a session cookie that is still good, where there is a session. */
export const fresh = () => globalThis.brainiacAuth?.fresh().catch(() => undefined);

/**
 * Whether the person just checked a passkey: `true`, `false` if they didn't answer (or there is no prompt here), or
 * why their answer didn't count, to show them. Never throws.
 */
export const passkey = async (): Promise<boolean | string> => {
  try {
    return (await globalThis.brainiacAuth?.passkey()) ?? false;
  } catch (error) {
    return error instanceof Error && error.message ? error.message : false;
  }
};
