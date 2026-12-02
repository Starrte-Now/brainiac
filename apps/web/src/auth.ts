// `brainiacAuth`: whoever signs people in, as the Worker's `/auth.js` wraps it for every page of the site
// (apps/worker/src/auth/pages.ts `authScript`): Clerk, or a dev session's stand-ins. The shell loads that script
// before the app (routes/__root.tsx). Where it didn't load (a test, or the script unreachable offline) requests go
// out as they are and a passkey check says it couldn't be done.
interface Auth {
  /** Renews Clerk's one-minute session cookie if it is about to run out, so the next request carries a good one. */
  fresh(): Promise<void>;
  /** Has the person check a passkey, which an approval needs (contract §4); false if they didn't. */
  passkey(): Promise<boolean>;
}

declare global {
  // Only ever set by `/auth.js`.
  var brainiacAuth: Auth | undefined;
}

/** Before a request to the site's own routes: a session cookie that is still good, where there is a session. */
export const fresh = () => globalThis.brainiacAuth?.fresh().catch(() => undefined);

/** Whether the person just checked a passkey. Never throws: a prompt that failed to open counts as no. */
export const passkey = async () => (await globalThis.brainiacAuth?.passkey().catch(() => false)) ?? false;
