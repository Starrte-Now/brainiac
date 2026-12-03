import { vaultKeyId } from "@brainiac/base";
import { Client, Pool } from "pg";

import type { Mailer } from "./auth/email.ts";
import { checkedOf, frontendApi, identityOf, type Identity, type Who } from "./auth/identity.ts";
import { accountPage, authScript, landing, signInPage, type Activity } from "./auth/pages.ts";
import { approvesAt, newPasskeyNotice } from "./auth/passkeys.ts";
import type { JobMessage } from "./base.ts";
import { checkoutUrl, polarApp, portalUrl, webhook as polarWebhook } from "./billing.ts";
import type { Env } from "./env.ts";
import { DIGEST_CRON, sendDigests } from "./digest.ts";
import { cliLogin, cliLogout, openSync, type SignedIn } from "./devices.ts";
import { remind } from "./reminders.ts";
import { consume } from "./jobs.ts";
import {
  githubApp,
  linked,
  setup,
  SWEEP_CRON,
  sweep,
  unlink,
  installUrl,
  webhook,
  type Deps,
} from "./connectors/github.ts";
import { callback as orcidCallback, linkUrl as orcidLinkUrl, orcidApp } from "./connectors/orcid.ts";
import type { Records } from "./mcp/handler.ts";
import { mcpResource, RESOURCE_METADATA } from "./mcp/resource.ts";
import { baseOf, findBase } from "./registry.ts";
import { routeSite, type Session } from "./site.ts";
import { rewrapRecords, VAULT_SWEEP_CRON, waitingToRewrap } from "./vault-rotation.ts";

export { Base } from "./base.ts";
export type { Env } from "./env.ts";

/** Runs one query against this stage's Neon branch through Hyperdrive; proves the whole path is wired. */
async function checkDb(env: Env, ctx: ExecutionContext): Promise<Response> {
  // Hyperdrive pools connections, so a client per request is the intended pattern.
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return Response.json({ ok: true });
  } catch (error) {
    console.error("db health check failed", error);
    return Response.json({ ok: false }, { status: 503 });
  } finally {
    ctx.waitUntil(client.end());
  }
}

/**
 * Whether a vault key rotation is running and how many records still wait to rewrap, for the doctor. Counts only,
 * and only during a rotation: one query against the registry, never a wake of any record.
 */
async function checkVault(env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.VAULT_KEY_PREVIOUS) return Response.json({ rotating: false });
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  try {
    await client.connect();
    const waiting = await waitingToRewrap(client, vaultKeyId(await env.VAULT_KEY.get()));
    return Response.json({ rotating: true, waiting });
  } finally {
    ctx.waitUntil(client.end());
  }
}

const mailer =
  (env: Env): Mailer =>
  async ({ to, subject, text }) => {
    if (!env.EMAIL || !env.EMAIL_FROM) throw new Error("Email isn't set up for this stage (EMAIL_FROM)");
    await env.EMAIL.send({ from: { name: "Brainiac", email: env.EMAIL_FROM }, to, subject, text });
  };

/** The record a CLI token names, if that is an id this namespace made at all. */
const recordById = (env: Env, baseId: string) => {
  try {
    return env.BASE.get(env.BASE.idFromString(baseId));
  } catch {
    return undefined;
  }
};

/**
 * A person's record by their user id, from the base registry; undefined once it was deleted. For the ways in that
 * have no session (an MCP client's token, a dev token): a person whose first request comes this way still gets the
 * record they had before sign-in moved to Clerk.
 */
const recordOf = async (env: Env, pool: Pool, userId: string) => {
  const baseId = await baseOf(
    pool,
    userId,
    () => env.BASE.newUniqueId().toString(),
    async () => (await identityOf(env)).emailOf(userId),
  );
  return baseId === undefined ? undefined : recordById(env, baseId);
};

/** The records /mcp reaches: a signed-in person's, or the one a CLI token names. */
const records = (env: Env, pool: Pool): Records => ({
  of: (userId) => recordOf(env, pool, userId),
  byId: (baseId) => recordById(env, baseId),
});

/**
 * Runs `use` with this request's connection to Neon, over a pool Hyperdrive backs (it keeps the real connections
 * warm), and ends the pool once the response is on its way.
 */
async function withDb<T>(env: Env, ctx: ExecutionContext, use: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
  try {
    return await use(pool);
  } finally {
    ctx.waitUntil(pool.end());
  }
}

/** The signed-in person of a request and their record's id, from the session and the registry. */
interface Person {
  readonly who: Who;
  readonly baseId: string;
  readonly identity: Identity;
}

/**
 * Who a request speaks for (auth/identity.ts), and their record from the registry, made on first use; `undefined`
 * when nobody is signed in, or their record was deleted. Clerk and Neon load on the first request that needs them,
 * never at startup: Cloudflare refuses a deploy whose top-level code takes over a second of CPU
 * (docs/internals/architecture.md).
 */
async function personOf(request: Request, env: Env, pool: Pool): Promise<Person | undefined> {
  const identity = await identityOf(env);
  const who = await identity.who(request);
  if (!who) return undefined;
  const baseId = await baseOf(
    pool,
    who.userId,
    () => env.BASE.newUniqueId().toString(),
    () => identity.emailOf(who.userId),
  );
  return baseId === undefined ? undefined : { who, baseId, identity };
}

/** Where a page that needs the person sends a visitor who isn't signed in, to come back once they are. */
const toSignIn = (url: URL) => {
  const signIn = new URL("/sign-in", url);
  signIn.searchParams.set("next", url.pathname + url.search);
  return Response.redirect(signIn.toString(), 303);
};

/** The signed-in person and their record, for `/sync` and `brainiac login` (devices.ts). */
const signedIn =
  (request: Request, env: Env, ctx: ExecutionContext): SignedIn =>
  () =>
    withDb(env, ctx, async (pool) => {
      const person = await personOf(request, env, pool);
      return person && { baseId: person.baseId, email: () => person.identity.emailOf(person.who.userId) };
    });

/**
 * When the person's passkeys may approve (auth/passkeys.ts): `undefined` with none, a time still ahead while a new
 * one waits. It reads their account from Clerk, gives passkeys seen for the first time their dates, and emails the
 * person about one that waits. A dev session's fixture account has no passkeys to wait for.
 */
async function passkeysApproveAt(person: Person, env: Env, pool: Pool, origin: string) {
  const { userId } = person.who;
  const account = await person.identity.accountOf(userId);
  if (!account) return 0;
  return approvesAt(pool, userId, account, Date.now(), async (at) => {
    if (!account.email) throw new Error("The account has no verified address to tell.");
    await mailer(env)(newPasskeyNotice(account.email, at, `${origin}/account`));
  });
}

/** The signed-in person for the site's routes (site.ts), and what their session's passkey check allows. */
const siteSession =
  (request: Request, env: Env, ctx: ExecutionContext): Session =>
  () =>
    withDb(env, ctx, async (pool) => {
      const person = await personOf(request, env, pool);
      if (!person) return undefined;
      return {
        userId: person.who.userId,
        baseId: person.baseId,
        // Its own connection: the one above ends with this answer, and only some routes ask.
        checked: () =>
          withDb(env, ctx, (db) =>
            checkedOf(person.who, () => passkeysApproveAt(person, env, db, new URL(request.url).origin)),
          ),
      };
    });

/** The connector's reach: GitHub, Neon and the records an installation is linked to. */
const githubDeps = (env: Env, pool: Pool): Deps | undefined => {
  const app = githubApp(env);
  return (
    app && {
      app,
      db: pool,
      record: (baseId) => env.BASE.get(env.BASE.idFromString(baseId)),
      fetch: (input, init) => fetch(input, init),
      now: Date.now,
      secret: env.SIGNING_SECRET,
    }
  );
};

/**
 * The GitHub connector's routes (connectors/github.ts): GitHub's webhooks, and for the signed-in person the
 * install link, the page GitHub returns them to, and disconnecting. Not found on a stage without the App.
 */
async function routeGithub(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (!githubApp(env)) return new Response("Not found", { status: 404 });
  if (url.pathname === "/connectors/github/webhook") {
    // No session and no auth setup: GitHub's signature is the only way in.
    const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
    try {
      const deps = githubDeps(env, pool);
      return deps ? await webhook(request, deps) : new Response("Not found", { status: 404 });
    } finally {
      ctx.waitUntil(pool.end());
    }
  }
  return withDb(env, ctx, async (pool) => {
    const deps = githubDeps(env, pool);
    if (!deps) return new Response("Not found", { status: 404 });
    const person = await personOf(request, env, pool);
    if (!person) return toSignIn(url);
    const { baseId } = person;
    const { userId } = person.who;
    switch (url.pathname) {
      case "/connectors/github/install":
        return Response.redirect(await installUrl(deps.app, deps.secret, userId), 302);
      case "/connectors/github/setup":
        return setup(url, { userId, baseId }, deps);
      case "/connectors/github/disconnect": {
        // JSON only, so another site's form can't post here with the person's cookie.
        if (request.method !== "POST" || request.headers.get("content-type") !== "application/json")
          return new Response("Expected JSON", { status: 415 });
        const { installationId } = (await request.json()) as { installationId?: unknown };
        if (typeof installationId !== "number") return new Response("installationId", { status: 400 });
        await unlink(pool, baseId, installationId);
        return new Response(null, { status: 204 });
      }
    }
    return new Response("Not found", { status: 404 });
  });
}

/**
 * The ORCID connector's routes (connectors/orcid.ts), for the signed-in person: the link to ORCID's sign-in, the
 * page ORCID returns them to, and unlinking. Not found on a stage without an ORCID client.
 */
async function routeOrcid(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const app = orcidApp(env);
  if (!app) return new Response("Not found", { status: 404 });
  return withDb(env, ctx, async (pool) => {
    const person = await personOf(request, env, pool);
    if (!person) return toSignIn(url);
    const { userId } = person.who;
    const record = recordById(env, person.baseId);
    if (!record) return new Response("Not found", { status: 404 });
    const secret = env.SIGNING_SECRET;
    switch (url.pathname) {
      case "/connectors/orcid/link":
        return Response.redirect(await orcidLinkUrl(app, url, secret, userId, Date.now()), 302);
      case "/connectors/orcid/callback":
        return orcidCallback(url, { userId, record }, secret, {
          app,
          fetch: (input, init) => fetch(input, init),
          now: Date.now,
        });
      case "/connectors/orcid/unlink":
        // JSON only, so another site's form can't post here with the person's cookie.
        if (request.method !== "POST" || request.headers.get("content-type") !== "application/json")
          return new Response("Expected JSON", { status: 415 });
        await record.unlinkOrcid();
        return new Response(null, { status: 204 });
    }
    return new Response("Not found", { status: 404 });
  });
}

/**
 * Billing's routes (billing.ts): Polar's webhook, and for the signed-in person the way to Polar's checkout and to
 * its customer portal. Not found on a stage without Polar.
 */
async function routeBilling(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  const app = polarApp(env);
  if (!app) return new Response("Not found", { status: 404 });
  if (url.pathname === "/billing/webhook") {
    // No session and no auth setup: Polar's signature is the only way in.
    const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
    try {
      return await polarWebhook(request, app, {
        // Found, never made: a customer this stage has no record for (the sandbox is shared by every non-prod
        // stage, or one made by hand in Polar) is acknowledged and dropped.
        record: async (userId) => {
          const row = await findBase(pool, userId);
          return row && row.deletedAt === null ? recordById(env, row.id) : undefined;
        },
        now: Date.now(),
      });
    } finally {
      ctx.waitUntil(pool.end());
    }
  }
  return withDb(env, ctx, async (pool) => {
    // JSON only, so another site's form can't post here with the person's cookie.
    if (request.method !== "POST" || request.headers.get("content-type") !== "application/json")
      return new Response("Expected JSON", { status: 415 });
    const person = await personOf(request, env, pool);
    if (!person) return new Response("Sign in first", { status: 401 });
    const { userId } = person.who;
    switch (url.pathname) {
      case "/billing/checkout": {
        const email = await person.identity.emailOf(userId);
        if (!email) return new Response("Confirm your email address first", { status: 409 });
        return Response.json({ url: await checkoutUrl(app, fetch, { id: userId, email }, url.origin) });
      }
      case "/billing/portal":
        return Response.json({ url: await portalUrl(app, fetch, userId, url.origin) });
    }
    return new Response("Not found", { status: 404 });
  });
}

// Where an MCP client reads which OAuth server guards `/mcp` (RFC 9728), with and without the resource's path.
const PROTECTED_RESOURCE = new Set(["/.well-known/oauth-protected-resource", RESOURCE_METADATA]);

// Local dev (`vp run dev`) is the only place Brainiac is served over plain HTTP. Browsers resolve every
// `*.localhost` name to loopback, which is how dev gets its own usercontent origin.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const isLoopback = (hostname: string) => LOOPBACK.has(hostname) || hostname.endsWith(".localhost");

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    // Passkeys and Secure cookies need HTTPS.
    if (url.protocol === "http:" && !isLoopback(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    // First, so the usercontent origin answers nothing but its files.
    const site = routeSite(request, env, siteSession(request, env, ctx));
    if (site) return site;
    const { pathname } = url;
    if (pathname === "/health") return Response.json({ ok: true });
    if (pathname === "/health/db") return checkDb(env, ctx);
    if (pathname === "/health/vault") return checkVault(env, ctx);
    if (pathname.startsWith("/dev/")) {
      // Dev sign-in (dev.ts) exists only where the token is bound, and never on prod even if it were.
      const token = env.DEV_SIGN_IN_TOKEN;
      if (!token || env.STAGE === "prod") return new Response("Not found", { status: 404 });
      const { serveDev } = await import("./dev.ts");
      return withDb(env, ctx, (pool) => serveDev(request, token, (userId) => recordOf(env, pool, userId)));
    }
    if (pathname === "/auth.js") {
      // A dev session's pages ask the stage, everyone else's ask Clerk (auth/pages.ts `authScript`).
      const devToken = env.STAGE === "prod" ? undefined : env.DEV_SIGN_IN_TOKEN;
      const dev = devToken ? await (await import("./dev.ts")).devSession(request, devToken) : undefined;
      const key = env.CLERK_PUBLISHABLE_KEY;
      return authScript({
        dev: dev !== undefined,
        ...(key && { clerk: { key, frontendApi: frontendApi(key) } }),
      });
    }
    if (PROTECTED_RESOURCE.has(pathname)) {
      const issuer = (await identityOf(env)).oauth?.issuer;
      if (!issuer) return new Response("Not found", { status: 404 });
      return Response.json(
        {
          resource: mcpResource(url.origin),
          authorization_servers: [issuer],
          bearer_methods_supported: ["header"],
        },
        { headers: { "access-control-allow-origin": "*", "cache-control": "max-age=300" } },
      );
    }
    if (pathname === "/mcp") {
      const { serveMcp } = await import("./mcp/handler.ts");
      // Static dev tokens (dev.ts) exist only where dev sign-in does, and never on prod even if the token were bound.
      const devToken = env.STAGE === "prod" ? undefined : env.DEV_SIGN_IN_TOKEN;
      const oauth = (await identityOf(env)).oauth;
      return withDb(env, ctx, (pool) =>
        serveMcp(request, records(env, pool), {
          ...(oauth && { oauth: (asking) => oauth.client(asking) }),
          ...(devToken && {
            devUser: async (token) => (await import("./dev.ts")).mcpTokenUser(token, devToken),
          }),
        }),
      );
    }
    if (pathname.startsWith("/connectors/github/")) return routeGithub(request, env, ctx, url);
    if (pathname.startsWith("/connectors/orcid/")) return routeOrcid(request, env, ctx, url);
    if (pathname.startsWith("/billing/")) return routeBilling(request, env, ctx, url);
    if (pathname === "/account") {
      const app = githubApp(env);
      const orcid = orcidApp(env);
      return withDb(env, ctx, async (pool) => {
        const person = await personOf(request, env, pool);
        if (!person) return toSignIn(url);
        const record = recordById(env, person.baseId);
        const [email, passkeysAt, connections, blocked, installations, iD, view] = await Promise.all([
          person.identity.emailOf(person.who.userId),
          // Also where a passkey added since the last visit is first seen, and its wait starts.
          passkeysApproveAt(person, env, pool, url.origin),
          record ? record.activity() : [],
          record ? record.blockedApps() : [],
          app ? linked(pool, person.baseId) : undefined,
          orcid && record ? record.orcid() : undefined,
          record?.plan(),
        ]);
        // The RPC stub's mapped type widens the activity's rows, so they pass through as the page's own shape.
        const activity: Activity[] = connections;
        return accountPage(
          email,
          passkeysAt,
          activity,
          blocked.map((kept) => kept.oauthClientId),
          app && installations && { slug: app.slug, installations, outcome: url.searchParams.get("github") },
          orcid && {
            linked: iD ?? null,
            profile: `${orcid.issuer}/${iD ?? ""}`,
            outcome: url.searchParams.get("orcid"),
          },
          view && { view, paid: url.searchParams.get("billing") === "paid" },
        );
      });
    }
    // The account page says a passkey was just added there (auth/pages.ts `authScript`), so its date starts now
    // and not whenever the person next approves something.
    if (pathname === "/account/passkeys" && request.method === "POST") {
      if (request.headers.get("origin") !== url.origin) return new Response("Forbidden", { status: 403 });
      return withDb(env, ctx, async (pool) => {
        const person = await personOf(request, env, pool);
        if (!person) return new Response("Sign in first", { status: 401 });
        await passkeysApproveAt(person, env, pool, url.origin);
        return new Response(null, { status: 204 });
      });
    }
    if (pathname === "/sync") return openSync(request, env, signedIn(request, env, ctx));
    if (pathname === "/cli/login") return cliLogin(request, env, signedIn(request, env, ctx));
    if (pathname === "/cli/logout") return cliLogout(request, env);
    if (pathname === "/sign-in") return signInPage(landing(url.searchParams.get("next"), url.origin));
    // Every other page belongs to the web app: its shell, whose router reads the path. Only pages, so a missing
    // script or image is a 404 and not HTML.
    if (request.method === "GET" && request.headers.get("accept")?.includes("text/html"))
      return env.ASSETS.fetch(new Request(new URL("/", url), request));
    return new Response("Not found", { status: 404 });
  },
  async queue(batch, env, ctx) {
    // A stage without a sending address or a public origin sends no reminder email: there is nowhere to link to.
    if (!env.EMAIL || !env.EMAIL_FROM || !env.SITE_ORIGIN) return consume(batch, env);
    // pg connects on the first query, so a batch with no reminder in it never opens a connection.
    const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
    try {
      const identity = await identityOf(env);
      await consume(
        batch,
        env,
        fetch,
        remind(pool, (id) => identity.emailOf(id), mailer(env), env.SITE_ORIGIN),
      );
    } finally {
      ctx.waitUntil(pool.end());
    }
  },
  async scheduled(controller, env, ctx) {
    if (controller.cron === VAULT_SWEEP_CRON) {
      if (!env.VAULT_KEY_PREVIOUS) return;
      const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
      try {
        const current = vaultKeyId(await env.VAULT_KEY.get());
        const swept = await rewrapRecords(pool, current, (baseId) =>
          env.BASE.get(env.BASE.idFromString(baseId)),
        );
        console.log("vault key rewrap sweep", { ...swept, waiting: await waitingToRewrap(pool, current) });
      } finally {
        ctx.waitUntil(pool.end());
      }
      return;
    }
    if (controller.cron === SWEEP_CRON) {
      const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
      try {
        const deps = githubDeps(env, pool);
        if (deps) console.log("github sweep", await sweep(deps));
      } finally {
        ctx.waitUntil(pool.end());
      }
      return;
    }
    if (controller.cron !== DIGEST_CRON) return;
    // A stage without a sending address or a public origin sends no email: there is nowhere to link to.
    if (!env.EMAIL || !env.EMAIL_FROM || !env.SITE_ORIGIN) return;
    const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
    try {
      const identity = await identityOf(env);
      const { sent, failed } = await sendDigests(
        pool,
        (ids) => identity.emailsOf(ids),
        (baseId) => env.BASE.get(env.BASE.idFromString(baseId)),
        mailer(env),
        env.SITE_ORIGIN,
      );
      console.log("weekly questions email", { sent, failed });
    } finally {
      ctx.waitUntil(pool.end());
    }
  },
} satisfies ExportedHandler<Env, JobMessage>;
