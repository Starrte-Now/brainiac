// Who a request speaks for (docs/internals/security.md, "Auth"). Clerk signs people in: its session token, a
// 60-second JWT in the `__session` cookie that Clerk's script keeps fresh, is checked here against Clerk's keys,
// with no call to Clerk once an isolate has them. A stage with dev sign-in (dev.ts) also takes a dev session,
// signed with the dev token, for the fixture accounts agents and scenarios use, so those never reach Clerk.
import type { Signature } from "@brainiac/base";

import type { Account } from "./passkeys.ts";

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
 * How fresh a passkey check must be to approve a change (contract §4). Clerk reports its age in whole minutes on a
 * token that lives one, so a check from this minute or the last one counts: measured from the check itself that
 * is always under three minutes, and can be more than two.
 */
const APPROVE_MS = 2 * 60_000;

/** The signed-in person of a request. */
export interface Who {
  readonly userId: string;
  readonly sessionId: string;
  /** When this session last checked one of the person's passkeys (ms since epoch), if it ever did. */
  readonly passkeyAt?: number;
}

/** Whether the session checked a passkey in the last 10 minutes. */
export const vouched = (who: Who, now = Date.now()) =>
  who.passkeyAt !== undefined && now - who.passkeyAt < VOUCH_MS;

/**
 * What an approval records (contract §4): that the person's session checked a passkey just now. The record keeps it
 * with the change it let through. Clerk signs no challenge of ours, so unlike a WebAuthn assertion this names the
 * session and the time, not the change; the record ties it to one change by the plan or challenge the request names.
 */
export const proofOf = (who: Who, now = Date.now()): Signature | undefined =>
  who.passkeyAt !== undefined && now - who.passkeyAt < APPROVE_MS
    ? {
        credentialId: who.sessionId,
        // No counter to replay: each approval, review and challenge is used once by its own row.
        counter: 0,
        assertion: JSON.stringify({ user: who.userId, session: who.sessionId, passkeyAt: who.passkeyAt }),
      }
    : undefined;

/** What a session's passkey check allows right now. */
export interface Checked {
  /** It checked a passkey in the last 10 minutes, which an unclassified or vault file's original needs (contract §5). */
  readonly passkey: boolean;
  /** It checked one just now, which an approval needs (contract §4): the proof the record keeps. */
  readonly proof?: Signature;
  /**
   * A passkey new to the account is still waiting (passkeys.ts), so nothing is allowed until then (ms since epoch;
   * `Infinity` while its notice couldn't be sent).
   */
  readonly waitsUntil?: number;
}

/**
 * What `who`'s passkey check allows. `approvesAt` says when the account's passkeys may approve (passkeys.ts): it is
 * asked only for a session that checked one lately, since it costs a call to Clerk, and a session that didn't is
 * allowed nothing whatever it would say.
 */
export async function checkedOf(
  who: Who,
  approvesAt: () => Promise<number | undefined>,
  now = Date.now(),
): Promise<Checked> {
  if (!vouched(who, now)) return { passkey: false };
  const at = await approvesAt();
  // The session checked a passkey the account no longer has.
  if (at === undefined) return { passkey: false };
  if (at > now) return { passkey: false, waitsUntil: at };
  const proof = proofOf(who, now);
  return { passkey: true, ...(proof && { proof }) };
}

export interface Identity {
  /**
   * The signed-in person, or `undefined`. A page whose one-minute token ran out reads as signed out here, though
   * the person may still be signed in with Clerk: the sign-in page finds that out and sends them straight back.
   */
  who(request: Request): Promise<Who | undefined>;
  /** The person's verified primary address, for the pages and emails that name it. */
  emailOf(userId: string): Promise<string | undefined>;
  /**
   * The person's account as Clerk has it now, for the wait on new passkeys (passkeys.ts). `undefined` for a dev
   * session's fixture account, which has no passkey and waits for nothing.
   */
  accountOf(userId: string): Promise<(Account & { readonly email: string | undefined }) | undefined>;
  /** The verified primary address of each of `userIds` that has one, for the weekly email and reminders. */
  emailsOf(userIds: readonly string[]): Promise<Map<string, string>>;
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

/** Clerk's `fva` claim: minutes since a first and a second factor were checked, -1 for never. */
const passkeyAtOf = (issuedAt: number, ages: readonly [number, number] | null): number | undefined => {
  const second = ages?.[1] ?? -1;
  // A passkey is the only second factor Brainiac's Clerk instance turns on, so a second factor is a passkey.
  return second < 0 ? undefined : issuedAt * 1000 - second * 60_000;
};

/**
 * The ids of a person's passkeys, from Clerk's own JSON for them (`passkeys: [{ id, ... }]` in its Backend API):
 * the SDK's `User` leaves them out. A passkey without an id can't be told from another, so it throws.
 */
export function passkeyIds(user: object | null): string[] {
  const passkeys: unknown = user && "passkeys" in user ? user.passkeys : [];
  if (!Array.isArray(passkeys)) throw new Error("Clerk's user has no list of passkeys");
  return passkeys.map((passkey: unknown) => {
    if (
      typeof passkey !== "object" ||
      passkey === null ||
      !("id" in passkey) ||
      typeof passkey.id !== "string"
    )
      throw new Error("Clerk listed a passkey without an id");
    return passkey.id;
  });
}

/** Clerk's Backend API allows 500 users a page. */
const PAGE = 500;

/** Identity from Clerk alone. `undefined` on a stage without Clerk's keys (`vp run dev:standalone`). */
async function clerkIdentity(env: Settings): Promise<Identity | undefined> {
  if (!env.CLERK_SECRET_KEY || !env.CLERK_PUBLISHABLE_KEY) return undefined;
  // Loaded on the first request that needs it, never at the Worker's startup, which has a CPU limit.
  const { createClerkClient } = await import("@clerk/backend");
  const clerk = createClerkClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey: env.CLERK_PUBLISHABLE_KEY,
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
      const passkeyAt = passkeyAtOf(auth.sessionClaims.iat, auth.factorVerificationAge);
      return {
        userId: auth.userId,
        sessionId: auth.sessionId,
        ...(passkeyAt !== undefined && { passkeyAt }),
      };
    },
    oauth: {
      issuer: frontendApi(env.CLERK_PUBLISHABLE_KEY),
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
    async accountOf(userId) {
      const user = await clerk.users.getUser(userId);
      return { createdAt: user.createdAt, passkeys: passkeyIds(user.raw), email: verified(user) };
    },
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
    emailOf: async (userId) => devEmail(userId) ?? clerk?.emailOf(userId),
    accountOf: async (userId) => (devEmail(userId) ? undefined : clerk?.accountOf(userId)),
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
