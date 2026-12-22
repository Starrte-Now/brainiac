interface Settings {
  readonly CLERK_PUBLISHABLE_KEY?: string;
  readonly CLERK_SECRET_KEY?: string;
  readonly CLERK_JWT_KEY?: string;
  readonly CLERK_PORTAL_OFF?: string;
  readonly DEV_SIGN_IN_TOKEN?: string;
  readonly STAGE: string;
}

const VOUCH_MS = 10 * 60_000;
export const APPROVE_MS = 2 * 60_000;
export const ACTION_LENGTH = 128;

export interface Who {
  readonly userId: string;
  readonly sessionId: string;
  /**
   * When this session last signed with one of the person's Kipi passkeys (ms since epoch), if it ever did: from
   * the Worker's own check (approval-passkeys.ts), or a dev session's stand-in. Never from Clerk, which counts a
   * passkey as a first factor, the same as an email code.
   */
  readonly passkeyAt?: number;
}

export const vouched = (who: Who, now = Date.now()) =>
  who.passkeyAt !== undefined && now - who.passkeyAt < VOUCH_MS;

export interface Checked {
  readonly passkey: boolean;
}

export const checkedOf = (who: Who, now = Date.now()): Checked => ({ passkey: vouched(who, now) });

export interface Identity {
  who(request: Request): Promise<Who | undefined>;
  emailOf(userId: string): Promise<string | undefined>;
  emailsOf(userIds: ReadonlyArray<string>): Promise<Map<string, string>>;
  readonly passkeyTickets?: {
    open(): Promise<boolean>;
    mint(userId: string): Promise<string | undefined>;
  };
  readonly oauth?: {
    readonly issuer: string;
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

const PORTAL_LOOK_MS = 60_000;
/** A look that got no answer is tried again sooner, so one network error doesn't shut sign-in for a minute. */
const PORTAL_RETRY_MS = 5_000;
const portalLooks = new Map<string, { readonly until: number; readonly seen: PortalState }>();

/** What a portal's `/sign-in` answers. Clerk puts it behind a Cloudflare bot challenge on a production instance, and a
 * Worker can't pass one, so the page behind it may be live or gone. */
export type PortalState = "off" | "on" | "challenged" | "unreachable";

export async function lookAtPortal(portal: string): Promise<PortalState> {
  try {
    const res = await fetch(`${portal}/sign-in`, { redirect: "manual", signal: AbortSignal.timeout(3_000) });
    await res.body?.cancel();
    if (res.status === 404) return "off";
    if (res.headers.get("cf-mitigated") === "challenge") return "challenged";
    return res.status >= 500 ? "unreachable" : "on";
  } catch {
    return "unreachable";
  }
}

/**
 * Whether passkey sign-in tickets may be handed out: only once the instance's Account Portal is off. A ticket is a
 * bearer token, and whoever asks for one holds it, so anyone with a Kipi passkey can get one for their own
 * account. The portal's sign-in page redeems a `__clerk_ticket` in its address on load (seen on the development
 * instance, December 5, 2026), so a link carrying one would sign a visitor in to that account. Clerk's docs say a
 * disabled portal answers 404 for every page. Behind a challenge the 404 can't be seen, so there the operator's
 * `CLERK_PORTAL_OFF` decides, and only when it names this portal's host. Anything else counts as on. Only the settled
 * answer is kept, never a request's pending one, which dies with a request that hangs up.
 */
async function ticketsOpen(api: string, statedOff: string | undefined): Promise<boolean> {
  const portal = accountPortal(api);
  if (!portal) {
    console.warn("Clerk Account Portal look: no portal known for this Frontend API", { api });
    return false;
  }
  const now = Date.now();
  let look = portalLooks.get(portal);
  if (!look || now >= look.until) {
    const seen = await lookAtPortal(portal);
    look = { until: now + (seen === "unreachable" ? PORTAL_RETRY_MS : PORTAL_LOOK_MS), seen };
    portalLooks.set(portal, look);
    if (seen === "unreachable" || (seen === "challenged" && statedOff !== new URL(portal).host))
      console.warn("Clerk Account Portal look", { portal, seen });
  }
  return look.seen === "off" || (look.seen === "challenged" && statedOff === new URL(portal).host);
}

/** Clerk's Backend API allows 500 users a page. */
const PAGE = 500;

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
      const state = await clerk.authenticateRequest(request, {
        authorizedParties: [new URL(request.url).origin],
      });
      if (state.status !== "signed-in") return undefined;
      const auth = state.toAuth();
      return { userId: auth.userId, sessionId: auth.sessionId };
    },
    passkeyTickets: {
      open: () => ticketsOpen(api, env.CLERK_PORTAL_OFF),
      async mint(userId) {
        if (!(await ticketsOpen(api, env.CLERK_PORTAL_OFF))) return undefined;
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
          if (KEY_LOADING.has(state.reason)) throw new Error(`Clerk: ${state.reason} ${state.message}`);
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

const DEV_USER = "dev:";

export const devUserId = (email: string) => `${DEV_USER}${email}`;

export const isDevUser = (userId: string) => userId.startsWith(DEV_USER);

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
