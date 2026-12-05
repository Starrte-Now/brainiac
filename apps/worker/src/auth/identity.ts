// Who a request speaks for (docs/internals/security.md, "Auth"). Clerk signs people in: its session token, a
// 60-second JWT in the `__session` cookie that Clerk's script keeps fresh, is checked here against Clerk's keys,
// with no call to Clerk once an isolate has them. A stage with dev sign-in (dev.ts) also takes a dev session,
// signed with the dev token, for the fixture accounts agents and scenarios use, so those never reach Clerk.

/**
 * The settings identity reads (env.ts). Its own type, so the dev scripts that import dev.ts for its types don't pull
 * in the Worker's bindings.
 */
interface Settings {
  readonly CLERK_PUBLISHABLE_KEY?: string;
  readonly CLERK_SECRET_KEY?: string;
  readonly CLERK_JWT_KEY?: string;
  readonly DEV_SIGN_IN_TOKEN?: string;
  readonly STAGE: string;
}

/** How long a passkey check lets a session open an unclassified or vault file's original (contract §5). */
const VOUCH_MS = 10 * 60_000;
/**
 * How fresh a passkey check must be to approve the change it was made for, or to remove a passkey (contract §4).
 */
export const APPROVE_MS = 2 * 60_000;
/** The longest change a passkey check names: a plan's hash, a record's challenge and a review's nonce are 43. */
export const ACTION_LENGTH = 128;

/** The signed-in person of a request. */
export interface Who {
  readonly userId: string;
  readonly sessionId: string;
  /**
   * When this session last signed with one of the person's Brainiac passkeys (ms since epoch), if it ever did: from
   * the Worker's own check (approval-passkeys.ts), or a dev session's stand-in. Never from Clerk, which counts a
   * passkey as a first factor, the same as an email code.
   */
  readonly passkeyAt?: number;
}

/** Whether the session checked a passkey in the last 10 minutes. */
export const vouched = (who: Who, now = Date.now()) =>
  who.passkeyAt !== undefined && now - who.passkeyAt < VOUCH_MS;

/** What a session's passkey check allows right now. */
export interface Checked {
  /** It checked a passkey in the last 10 minutes, which an unclassified or vault file's original needs (contract §5). */
  readonly passkey: boolean;
}

/**
 * What `who`'s check for no change in particular allows: opening originals, never approving a change, which takes a
 * check made for that change (approval-passkeys.ts `approvalOf`).
 */
export const checkedOf = (who: Who, now = Date.now()): Checked => ({ passkey: vouched(who, now) });

export interface Identity {
  /**
   * The signed-in person, or `undefined`. A page whose one-minute token ran out reads as signed out here, though
   * the person may still be signed in with Clerk: the sign-in page finds that out and sends them straight back.
   */
  who(request: Request): Promise<Who | undefined>;
  /** The person's verified primary address, for the pages and emails that name it. */
  emailOf(userId: string): Promise<string | undefined>;
  /** The verified primary address of each of `userIds` that has one, for the weekly email and reminders. */
  emailsOf(userIds: readonly string[]): Promise<Map<string, string>>;
  /**
   * Clerk sign-in tickets for a Brainiac passkey the Worker verified. Absent on a stage without Clerk. `open()` says
   * whether they may be handed out now, and `mint()` makes one only then (`undefined` otherwise): see `ticketsOpen`.
   */
  readonly passkeyTickets?: {
    open(): Promise<boolean>;
    /** A one-use ticket that lasts 60 seconds. */
    mint(userId: string): Promise<string | undefined>;
  };
  /** Clerk, as the OAuth server MCP clients sign in through. Absent on a stage without Clerk. */
  readonly oauth?: {
    /** Its issuer, which `/mcp`'s protected-resource metadata names. */
    readonly issuer: string;
    /**
     * The person and client an OAuth access token in `request` is for, or `undefined` for none or a bad one.
     * Throws when Clerk's keys couldn't be loaded, which is never the token's fault.
     */
    client(request: Request): Promise<{ readonly userId: string; readonly clientId: string } | undefined>;
  };
}

/** Why the Clerk SDK couldn't check a token at all: its keys, not the token. */
const KEY_LOADING = new Set([
  "jwk-remote-failed-to-load",
  "jwk-remote-invalid",
  "jwk-remote-missing",
  "jwk-failed-to-resolve",
  "unexpected-error",
]);

/**
 * Clerk's Frontend API origin, which a publishable key carries (`pk_<env>_<base64 of "host$">`): where its script
 * loads from, and its issuer as an OAuth server.
 */
export const frontendApi = (publishableKey: string) =>
  `https://${atob(publishableKey.split("_")[2] ?? "").replace(/\$$/, "")}`;

/**
 * Clerk's hosted Account Portal for its Frontend API origin: `accounts.<domain>` beside `clerk.<domain>`, and on a
 * development instance `<slug>.accounts.dev` beside `<slug>.clerk.accounts.dev`. `undefined` for any other host,
 * whose portal we can't name.
 */
export function accountPortal(api: string): string | undefined {
  const { protocol, host } = new URL(api);
  const DEV = ".clerk.accounts.dev";
  if (host.endsWith(DEV)) return `${protocol}//${host.slice(0, -DEV.length)}.accounts.dev`;
  if (host.startsWith("clerk.")) return `${protocol}//accounts.${host.slice("clerk.".length)}`;
  return undefined;
}

/** How long one look at whether the Account Portal is off stands, per isolate. */
const PORTAL_LOOK_MS = 60_000;
const portalLooks = new Map<string, { readonly until: number; readonly off: boolean }>();

/**
 * Whether passkey sign-in tickets may be handed out: only once the instance's Account Portal is off. A ticket is a
 * bearer token, and whoever asks for one holds it, so anyone with a Brainiac passkey can get one for their own
 * account. The portal's sign-in page redeems a `__clerk_ticket` in its address on load (seen on the development
 * instance, December 5, 2026), so a link carrying one would sign a visitor in to that account. Clerk's docs say a
 * disabled portal answers 404 for every page; anything else, no answer, or a host whose portal we can't name counts
 * as on. Only the settled answer is kept, never a request's pending one, which dies with a request that hangs up.
 */
async function ticketsOpen(api: string): Promise<boolean> {
  const portal = accountPortal(api);
  if (!portal) {
    console.warn("Clerk Account Portal look: no portal known for this Frontend API", { api });
    return false;
  }
  const now = Date.now();
  const look = portalLooks.get(portal);
  if (look && now < look.until) return look.off;
  const seen = await fetch(`${portal}/sign-in`, { redirect: "manual", signal: AbortSignal.timeout(3_000) })
    .then(async (res) => {
      await res.body?.cancel();
      return res.status;
    })
    .catch((error: unknown) => String(error));
  // 200 is a live portal and 404 an off one; anything else is worth seeing in the logs when sign-in stays shut.
  if (seen !== 200 && seen !== 404) console.warn("Clerk Account Portal look", { portal, seen });
  const off = seen === 404;
  portalLooks.set(portal, { until: now + PORTAL_LOOK_MS, off });
  return off;
}

/** Clerk's Backend API allows 500 users a page. */
const PAGE = 500;

/** Identity from Clerk alone. `undefined` on a stage without Clerk's keys (`vp run dev:standalone`). */
async function clerkIdentity(env: Settings): Promise<Identity | undefined> {
  if (!env.CLERK_SECRET_KEY || !env.CLERK_PUBLISHABLE_KEY) return undefined;
  // Loaded on the first request that needs it, never at the Worker's startup, which has a CPU limit.
  const { createClerkClient } = await import("@clerk/backend");
  const publishableKey = env.CLERK_PUBLISHABLE_KEY;
  const api = frontendApi(publishableKey);
  const clerk = createClerkClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey,
    ...(env.CLERK_JWT_KEY && { jwtKey: env.CLERK_JWT_KEY }),
  });
  const verified = (user: Awaited<ReturnType<typeof clerk.users.getUser>>) => {
    const email = user.primaryEmailAddress;
    return email?.verification?.status === "verified" ? email.emailAddress : undefined;
  };
  return {
    async who(request) {
      // The token must have been made for this origin's pages, not another site's on the same Clerk instance.
      const state = await clerk.authenticateRequest(request, {
        authorizedParties: [new URL(request.url).origin],
      });
      if (state.status !== "signed-in") return undefined;
      const auth = state.toAuth();
      return { userId: auth.userId, sessionId: auth.sessionId };
    },
    passkeyTickets: {
      open: () => ticketsOpen(api),
      async mint(userId) {
        if (!(await ticketsOpen(api))) return undefined;
        // A ticket is Clerk's first factor only; any second factor the instance requires still applies.
        const { token } = await clerk.signInTokens.createSignInToken({ userId, expiresInSeconds: 60 });
        return token;
      },
    },
    oauth: {
      issuer: api,
      async client(request) {
        const state = await clerk.authenticateRequest(request, { acceptsToken: "oauth_token" });
        if (!state.isAuthenticated) {
          if (KEY_LOADING.has(String(state.reason)))
            throw new Error(`Clerk: ${state.reason} ${state.message}`);
          return undefined;
        }
        // Clerk signs tokens for every OAuth client of its instance. Only one a client asked for by naming this
        // origin's /mcp as its resource (the `aud` claim) is for us; an opaque token names none, and is refused.
        const { decodeJwt } = await import("jose");
        const token = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
        const audience = token.split(".").length === 3 ? decodeJwt(token).aud : undefined;
        if (![audience].flat().includes(`${new URL(request.url).origin}/mcp`)) return undefined;
        const auth = state.toAuth();
        return { userId: auth.userId, clientId: auth.clientId };
      },
    },
    emailOf: async (userId) => verified(await clerk.users.getUser(userId)),
    async emailsOf(userIds) {
      const emails = new Map<string, string>();
      for (let at = 0; at < userIds.length; at += PAGE) {
        const page = await clerk.users.getUserList({ userId: userIds.slice(at, at + PAGE), limit: PAGE });
        for (const user of page.data) {
          const email = verified(user);
          if (email) emails.set(user.id, email);
        }
      }
      return emails;
    },
  };
}

/** The user id of a dev session's fixture account: its address behind this prefix, which no Clerk id starts with. */
const DEV_USER = "dev:";

export const devUserId = (email: string) => `${DEV_USER}${email}`;

/** Whether `userId` is a dev session's fixture account, which only a stage with dev sign-in ever signs in. */
export const isDevUser = (userId: string) => userId.startsWith(DEV_USER);

/**
 * Identity for a request's stage: Clerk's, and where dev sign-in exists (never prod) the dev session's first. On a
 * stage with neither, nobody is ever signed in.
 */
export async function identityOf(env: Settings): Promise<Identity> {
  const clerk = await clerkIdentity(env);
  const devToken = env.STAGE === "prod" ? undefined : env.DEV_SIGN_IN_TOKEN;
  const devEmail = (userId: string) =>
    devToken && userId.startsWith(DEV_USER) ? userId.slice(DEV_USER.length) : undefined;
  return {
    async who(request) {
      const dev = devToken ? await (await import("../dev.ts")).devSession(request, devToken) : undefined;
      return dev ?? clerk?.who(request);
    },
    ...(clerk?.oauth && { oauth: clerk.oauth }),
    ...(clerk?.passkeyTickets && { passkeyTickets: clerk.passkeyTickets }),
    emailOf: async (userId) => devEmail(userId) ?? clerk?.emailOf(userId),
    async emailsOf(userIds) {
      const emails =
        (await clerk?.emailsOf(userIds.filter((id) => !devEmail(id)))) ?? new Map<string, string>();
      for (const id of userIds) {
        const email = devEmail(id);
        if (email) emails.set(id, email);
      }
      return emails;
    },
  };
}
