import { vaultKeyId } from "@kipi/base";
import { Client, Pool } from "pg";

import type { Mailer } from "./auth/email.ts";
import { ACTION_LENGTH, checkedOf, frontendApi, identityOf, isDevUser } from "./auth/identity.ts";
import type { Identity, Who } from "./auth/identity.ts";
import { accountPage } from "./auth/account.ts";
import { authScript, consentPage, landing, signInPage } from "./auth/pages.ts";
import type { JobMessage } from "./base.ts";
import { checkoutUrl, polarApp, portalUrl, webhook as polarWebhook } from "./billing.ts";
import { asksPassages } from "./env.ts";
import type { Env } from "./env.ts";
import { DIGEST_CRON, SWEEP_CRON, VAULT_SWEEP_CRON } from "./crons.ts";
import { sendDigests } from "./digest.ts";
import { cliFiles, cliHealth, cliLogin, cliLogout, openSync } from "./devices.ts";
import type { SignedIn } from "./devices.ts";
import { remind } from "./reminders.ts";
import { consume } from "./jobs.ts";
import { githubApp, linked, setup, sweep, unlink, installUrl, webhook } from "./connectors/github.ts";
import type { Deps } from "./connectors/github.ts";
import { callback as orcidCallback, linkUrl as orcidLinkUrl, orcidApp } from "./connectors/orcid.ts";
import type { Records } from "./mcp/handler.ts";
import { mcpResource, RESOURCE_METADATA } from "./mcp/resource.ts";
import { companiesOf, tell } from "./companies.ts";
import { isCompanyRoute, routeCompanies } from "./company-routes.ts";
import { baseOf, findBase, ownerOf } from "./registry.ts";
import { sweepSamples } from "./samples.ts";
import { routeSite } from "./site.ts";
import type { Session } from "./site.ts";
import { sweepUsage, usageIn } from "./usage.ts";
import { isUsercontent } from "./usercontent.ts";
import { rewrapRecords, waitingToRewrap } from "./vault-rotation.ts";

export { Base } from "./base.ts";
export type { Env } from "./env.ts";

type Background = Pick<ExecutionContext, "waitUntil">;

async function checkDb(env: Env, ctx: Background): Promise<Response> {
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

async function checkVault(env: Env, ctx: Background): Promise<Response> {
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
    await env.EMAIL.send({ from: { name: "Kipi", email: env.EMAIL_FROM }, to, subject, text });
  };

const recordById = (env: Env, baseId: string) => {
  try {
    return env.BASE.get(env.BASE.idFromString(baseId));
  } catch {
    return undefined;
  }
};

const recordOf = async (env: Env, pool: Pool, userId: string) => {
  const baseId = await baseOf(pool, userId, () => env.BASE.newUniqueId().toString());
  return baseId === undefined ? undefined : recordById(env, baseId);
};

async function withDb<T>(env: Env, ctx: Background, use: (pool: Pool) => Promise<T>): Promise<T> {
  const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
  try {
    return await use(pool);
  } finally {
    ctx.waitUntil(pool.end());
  }
}

/**
 * `pool` finds whose record a call is for, before it is answered. What a tool looks up takes a connection of its own:
 * an answer can stream on after the request's is closed.
 */
const records = (env: Env, ctx: Background, pool: Pool): Records => ({
  of: (userId) => recordOf(env, pool, userId),
  byId: (baseId) => recordById(env, baseId),
  ownerOf: (baseId) => withDb(env, ctx, (db) => ownerOf(db, baseId)),
  companiesOf: (userId) =>
    withDb(env, ctx, async (db) =>
      (await companiesOf(db, userId)).flatMap(({ id, name, role, rev, baseId }) => {
        const record = recordById(env, baseId);
        return record ? [{ id, name, role, rev, record }] : [];
      }),
    ),
});

interface Person {
  readonly who: Who;
  readonly baseId: string;
  readonly identity: Identity;
}

/**
 * Who a request speaks for (auth/identity.ts), and their record from the registry, made on first use; `undefined`
 * when nobody is signed in, or their record was deleted. Clerk and Neon load on the first request that needs them,
 * never at startup: Cloudflare refuses a deploy whose top-level code takes over a second of CPU.
 */
async function personOf(request: Request, env: Env, pool: Pool): Promise<Person | undefined> {
  const identity = await identityOf(env);
  const who = await identity.who(request);
  if (!who) return undefined;
  // A page still open for one account, after another tab switched, never acts for the one open now. The site's own
  // calls (/api/) say so in words of their own (site.ts `refuseSwitched`).
  const meant = request.headers.get("x-kipi-user");
  if (meant !== null && meant !== who.userId && !new URL(request.url).pathname.startsWith("/api/"))
    return undefined;
  const baseId = await baseOf(pool, who.userId, () => env.BASE.newUniqueId().toString());
  return baseId === undefined ? undefined : { who, baseId, identity };
}

const toSignIn = (url: URL) => {
  const signIn = new URL("/sign-in", url);
  signIn.searchParams.set("next", url.pathname + url.search);
  return Response.redirect(signIn.toString(), 303);
};

const signedIn =
  (request: Request, env: Env, ctx: Background): SignedIn =>
  () =>
    withDb(env, ctx, async (pool) => {
      const person = await personOf(request, env, pool);
      return (
        person && {
          userId: person.who.userId,
          baseId: person.baseId,
          email: () => person.identity.emailOf(person.who.userId),
        }
      );
    });

const answer = (value: object, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });

interface PasskeyBody {
  readonly purpose?: unknown;
  readonly action?: unknown;
  readonly response?: unknown;
  readonly credentialId?: unknown;
}

const isPasskeyBody = (input: unknown): input is PasskeyBody =>
  typeof input === "object" && input !== null && !Array.isArray(input);

async function servePasskeys(
  action: string,
  body: PasskeyBody,
  person: Person,
  env: Env,
  pool: Pool,
  origin: string,
): Promise<Response> {
  const passkeys = await import("./auth/approval-passkeys.ts");
  const { who } = person;
  const now = Date.now();
  if (action === "options") {
    const purpose = body.purpose;
    if (purpose === "add") {
      const email = await person.identity.emailOf(who.userId);
      return answer({ options: await passkeys.addOptions(pool, who, email, origin, now) });
    }
    if (purpose === "check") {
      const change = body.action;
      if (change !== undefined && (typeof change !== "string" || !change || change.length > ACTION_LENGTH))
        return answer({ error: "Say which change this check is for." }, 400);
      const bound = change === undefined ? undefined : { baseId: person.baseId, action: change };
      const options = await passkeys.checkOptions(pool, who, origin, now, bound);
      if (options) return answer({ options });
      const email = await person.identity.emailOf(who.userId);
      return answer({
        options: null,
        registration: await passkeys.addOptions(pool, who, email, origin, now, bound),
      });
    }
    return answer({ error: "Say whether to add a passkey or check one." }, 400);
  }
  if (action === "add") {
    const response = passkeys.registrationOf(body.response);
    if (!response) return answer({ error: "Send the passkey your device made." }, 400);
    const added = await passkeys.addPasskey(pool, who, response, origin, now);
    if ("error" in added) return answer(added, 403);
    if (!isDevUser(who.userId))
      try {
        const email = await person.identity.emailOf(who.userId);
        if (!email) throw new Error("The account has no verified address to tell.");
        await mailer(env)(passkeys.newPasskeyNotice(email, `${origin}/account`));
      } catch (error) {
        console.error("new passkey notice failed", { user: who.userId, error: String(error) });
      }
    return answer(added);
  }
  if (action === "check") {
    const response = passkeys.assertionOf(body.response);
    if (!response) return answer({ error: "Send your passkey's answer." }, 400);
    const checked = await passkeys.checkPasskey(pool, who, response, origin, now);
    return "error" in checked ? answer(checked, 403) : answer(checked);
  }
  const credentialId = body.credentialId;
  if (typeof credentialId !== "string" || credentialId.length > passkeys.ID_LENGTH)
    return answer({ error: "Say which passkey to remove." }, 400);
  const removed = await passkeys.removePasskey(pool, who, credentialId, now);
  if (removed === "needsPasskey")
    return answer({ needsPasskey: true, error: "Confirm with your passkey to remove this one." }, 403);
  return answer({ removed: removed === "removed" });
}

async function servePasskeySignIn(request: Request, env: Env, ctx: Background, url: URL): Promise<Response> {
  if (!env.CLERK_PUBLISHABLE_KEY || !env.CLERK_SECRET_KEY) return new Response(null, { status: 404 });
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });

  const tickets = (await identityOf(env)).passkeyTickets;
  const closed = () =>
    answer({ error: "Signing in with a passkey isn't open here yet. Sign in with email instead." }, 503);
  if (!(await tickets?.open())) return closed();

  const passkeys = await import("./auth/approval-passkeys.ts");
  const secret = env.SIGNING_SECRET;
  const origin = url.origin;
  const now = Date.now();
  if (url.pathname === "/sign-in/passkey/options") {
    const { options, cookie } = await passkeys.signInOptions(origin, secret, now);
    const result = answer({ options });
    result.headers.set(
      "set-cookie",
      `${passkeys.SIGN_IN_COOKIE}=${cookie}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${passkeys.SIGN_IN_COOKIE_AGE}`,
    );
    return result;
  }

  const input: unknown = await request.json().catch(() => null);
  const body = isPasskeyBody(input) ? input : {};
  const response = passkeys.assertionOf(body.response);
  if (!response) return answer({ error: "Send your passkey's answer." }, 400);
  const cookie = request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((entry) => entry.startsWith(`${passkeys.SIGN_IN_COOKIE}=`))
    ?.slice(passkeys.SIGN_IN_COOKIE.length + 1);
  const signed = await withDb(env, ctx, (pool) =>
    passkeys.signInPasskey(pool, { cookie, response, origin, secret, now }),
  );
  if ("error" in signed) return answer(signed, 403);
  if (isDevUser(signed.userId)) return answer({ error: "A dev account signs in by its link." }, 403);

  try {
    const ticket = await tickets?.mint(signed.userId);
    return ticket ? answer({ ticket }) : closed();
  } catch (error) {
    console.error("Clerk passkey sign-in ticket failed", { user: signed.userId, error: String(error) });
  }
  return answer({ error: "Sign-in couldn't start. Try again or sign in another way." }, 503);
}

const siteSession =
  (request: Request, env: Env, ctx: Background): Session =>
  () =>
    withDb(env, ctx, async (pool) => {
      const person = await personOf(request, env, pool);
      if (!person) return undefined;
      return {
        userId: person.who.userId,
        baseId: person.baseId,
        checked: async () => {
          if (person.who.passkeyAt !== undefined) return checkedOf(person.who);
          const { sessionChecked } = await import("./auth/approval-passkeys.ts");
          return withDb(env, ctx, (db) => sessionChecked(db, person.who, Date.now()));
        },
        approval: async (action) => {
          const { approvalOf } = await import("./auth/approval-passkeys.ts");
          const bound = { baseId: person.baseId, action };
          return withDb(env, ctx, (db) => approvalOf(db, person.who, bound, Date.now()));
        },
        // Its own connection too, and only for the routes that ask.
        usage: usageIn({
          query: <Row>(text: string, values: Array<unknown>) =>
            withDb(env, ctx, (db) => db.query<Row & object>(text, values)),
        }),
      };
    });

const serveCompanies = (request: Request, env: Env, ctx: Background): Promise<Response> =>
  withDb(env, ctx, async (pool) => {
    const person = await siteSession(request, env, ctx)();
    if (!person) return Response.json({ error: "Sign in first." }, { status: 401 });
    const identity = await identityOf(env);
    return routeCompanies(request, env, {
      db: pool,
      person,
      emailsOf: (ids) => identity.emailsOf(ids),
      mail: env.EMAIL && env.EMAIL_FROM ? mailer(env) : undefined,
      now: Date.now(),
    });
  });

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

async function routeGithub(request: Request, env: Env, ctx: Background, url: URL): Promise<Response> {
  if (!githubApp(env)) return new Response("Not found", { status: 404 });
  if (url.pathname === "/connectors/github/webhook") {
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
        const { installationId } = await request.json<{ installationId?: unknown }>();
        if (typeof installationId !== "number") return new Response("installationId", { status: 400 });
        await unlink(pool, baseId, installationId);
        return new Response(null, { status: 204 });
      }
    }
    return new Response("Not found", { status: 404 });
  });
}

async function routeOrcid(request: Request, env: Env, ctx: Background, url: URL): Promise<Response> {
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

async function routeBilling(request: Request, env: Env, ctx: Background, url: URL): Promise<Response> {
  const app = polarApp(env);
  if (!app) return new Response("Not found", { status: 404 });
  if (url.pathname === "/billing/webhook") {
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

// Local dev (`vp run dev`) is the only place Kipi is served over plain HTTP. Browsers resolve every
// `*.localhost` name to loopback, which is how dev gets its own usercontent origin.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const isLoopback = (hostname: string) => LOOPBACK.has(hostname) || hostname.endsWith(".localhost");

export default {
  async fetch(request, env, ctx: Background): Promise<Response> {
    const url = new URL(request.url);
    // Passkeys and Secure cookies need HTTPS.
    if (url.protocol === "http:" && !isLoopback(url.hostname)) {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    if (isCompanyRoute(url.pathname) && !isUsercontent(request, env))
      return serveCompanies(request, env, ctx);
    const site = routeSite(request, env, siteSession(request, env, ctx));
    if (site) return site;
    const { pathname } = url;
    if (pathname === "/health") return Response.json({ ok: true });
    if (pathname === "/health/db") return checkDb(env, ctx);
    if (pathname === "/health/vault") return checkVault(env, ctx);
    if (pathname.startsWith("/dev/")) {
      const token = env.DEV_SIGN_IN_TOKEN;
      if (!token || env.STAGE === "prod") return new Response("Not found", { status: 404 });
      const { serveDev } = await import("./dev.ts");
      return withDb(env, ctx, (pool) =>
        serveDev(
          request,
          token,
          (userId) => recordOf(env, pool, userId),
          async (action) => {
            const person = await personOf(request, env, pool);
            if (!person) return false;
            const { standInApproval } = await import("./auth/approval-passkeys.ts");
            await standInApproval(pool, person.who, { baseId: person.baseId, action }, Date.now());
            return true;
          },
        ),
      );
    }
    if (pathname === "/auth.js") {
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
      const devToken = env.STAGE === "prod" ? undefined : env.DEV_SIGN_IN_TOKEN;
      const oauth = (await identityOf(env)).oauth;
      return withDb(env, ctx, (pool) =>
        serveMcp(request, records(env, ctx, pool), {
          passages: asksPassages(env),
          skill: async () => {
            const file = await env.ASSETS.fetch(new URL("/skill.md", url));
            if (!file.ok) throw new Error(`The site has no skill.md: ${file.status}`);
            return file.text();
          },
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
        const { approvalPasskeys } = await import("./auth/approval-passkeys.ts");
        const [email, passkeys, connections, blocked, installations, iD, view, sharing, usage, companies] =
          await Promise.all([
            person.identity.emailOf(person.who.userId),
            approvalPasskeys(pool, person.who.userId),
            record ? record.activity() : [],
            record ? record.blockedApps() : [],
            app ? linked(pool, person.baseId) : undefined,
            orcid && record ? record.orcid() : undefined,
            record?.plan(),
            record?.searchSharing({ actor: "human" }),
            usageIn(pool).state(person.baseId),
            companiesOf(pool, person.who.userId),
          ]);
        return accountPage({
          user: person.who.userId,
          email,
          passkeys,
          connections,
          blocked: blocked.map((kept) => kept.oauthClientId),
          github: app &&
            installations && { slug: app.slug, installations, outcome: url.searchParams.get("github") },
          orcid: orcid && {
            linked: iD ?? null,
            profile: `${orcid.issuer}/${iD ?? ""}`,
            outcome: url.searchParams.get("orcid"),
          },
          plan: view && { view, paid: url.searchParams.get("billing") === "paid" },
          sharing: sharing && "on" in sharing ? sharing : undefined,
          usage,
          inCompany: companies.length > 0,
        });
      });
    }
    const passkeyAction = /^\/account\/passkeys\/(options|add|check|remove)$/.exec(pathname)?.[1];
    if (passkeyAction !== undefined && request.method === "POST") {
      if (request.headers.get("origin") !== url.origin) return new Response("Forbidden", { status: 403 });
      return withDb(env, ctx, async (pool) => {
        const person = await personOf(request, env, pool);
        if (!person) return Response.json({ error: "Sign in first." }, { status: 401 });
        const input: unknown = await request.json().catch(() => null);
        const body = isPasskeyBody(input) ? input : {};
        return servePasskeys(passkeyAction, body, person, env, pool, url.origin);
      });
    }
    if (pathname === "/sync") return openSync(request, env, signedIn(request, env, ctx));
    if (pathname === "/cli/login") return cliLogin(request, env, signedIn(request, env, ctx));
    if (pathname === "/cli/logout") return cliLogout(request, env);
    if (pathname === "/cli/health") return cliHealth(request, env);
    if (pathname === "/cli/files" || pathname.startsWith("/cli/files/")) return cliFiles(request, env);
    if (pathname === "/sign-in/passkey/options" || pathname === "/sign-in/passkey/check")
      return servePasskeySignIn(request, env, ctx, url);
    if (pathname === "/sign-in") {
      // `next` is ours; `redirect_url` is Clerk's, when its authorize step sends an MCP client's sign-in here.
      const next = url.searchParams.get("next") ?? url.searchParams.get("redirect_url");
      const clerk = env.CLERK_PUBLISHABLE_KEY ? frontendApi(env.CLERK_PUBLISHABLE_KEY) : undefined;
      return signInPage(landing(next, url.origin, clerk));
    }
    if (pathname === "/oauth-consent" && request.method === "GET") return consentPage();
    if (request.method === "GET" && request.headers.get("accept")?.includes("text/html"))
      return env.ASSETS.fetch(new Request(new URL("/", url), request));
    return new Response("Not found", { status: 404 });
  },
  async queue(batch, env, ctx) {
    // pg connects on the first query, so a batch with no reminder or project in it never opens a connection.
    const pool = new Pool({ connectionString: env.HYPERDRIVE.connectionString, max: 1 });
    try {
      const identity = env.EMAIL && env.EMAIL_FROM && env.SITE_ORIGIN ? await identityOf(env) : undefined;
      await consume(
        batch,
        env,
        fetch,
        identity && remind(pool, (id) => identity.emailOf(id), mailer(env), env.SITE_ORIGIN ?? ""),
        tell(pool, (baseId, told) => env.BASE.get(env.BASE.idFromString(baseId)).hearProject(told)),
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
        console.log("search samples swept", await sweepSamples(pool));
        console.log("usage events swept", await sweepUsage(pool));
        const deps = githubDeps(env, pool);
        if (deps) console.log("github sweep", await sweep(deps));
      } finally {
        ctx.waitUntil(pool.end());
      }
      return;
    }
    if (controller.cron !== DIGEST_CRON) return;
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
