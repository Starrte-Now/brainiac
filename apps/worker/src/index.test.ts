import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Env } from "./index.ts";

// `cloudflare:workers` only exists inside workerd; a plain stand-in is enough for routing tests.
// Durable Object behaviour is tested in workerd (base.test.ts).
vi.mock("cloudflare:workers", () => ({ DurableObject: Object }));

// A stand-in for pg's pool. Connects wait until the test opens it, then fail (no database here); it remembers any
// connect made after the pool ended, which the real one refuses ("Cannot use a pool after calling end on the pool").
const pools: Array<FakePool> = [];
class FakePool {
  /** Opens every new pool at once, for tests that don't steer the timing. */
  static openAtOnce = false;
  ended = false;
  connects = 0;
  connectsAfterEnd = 0;
  private gate = Promise.withResolvers<void>();
  constructor() {
    pools.push(this);
    if (FakePool.openAtOnce) this.open();
  }
  async connect(): Promise<never> {
    this.connects++;
    if (this.ended) this.connectsAfterEnd++;
    await this.gate.promise;
    throw new Error("no database in tests");
  }
  open() {
    this.gate.resolve();
  }
  async end() {
    this.ended = true;
  }
}
// /health/db's client, which finds no database either.
class FakeClient {
  async connect(): Promise<never> {
    throw new Error("no database in tests");
  }
  async end() {}
}
vi.mock("pg", () => ({ Pool: FakePool, Client: FakeClient }));

const { default: worker } = await import("./index.ts");
// Routing never touches bindings; /health/db is proved against a real stage instead.
const get = (path: string) =>
  worker.fetch(new Request(`https://kipi.test${path}`), {} as Env, {} as ExecutionContext);

describe("worker", () => {
  it("answers /health", async () => {
    const res = await get("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  // Clerk's consent card posts to its Frontend API, which refuses `Origin: null`; and a page that lets an agent into the
  // record must never sit in another site's frame, where a click could be borrowed.
  it("serves the consent page unframeable, with the referrer policy Clerk's consent form needs", async () => {
    const res = await get("/oauth-consent");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await res.text()).toContain('<meta name="referrer" content="strict-origin-when-cross-origin">');
  });

  // Clerk's authorize step sends an MCP client's signed-out browser to /sign-in with `redirect_url`; the page must go
  // back there, on the Frontend API the stage's publishable key names, and nowhere else on it.
  it("lands sign-in back on Clerk's authorize step for an MCP client, and on the site's own pages first", async () => {
    const clerk = "https://example-1.clerk.accounts.dev";
    const env = { CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("example-1.clerk.accounts.dev$")}` } as Env;
    const landsOn = async (query: string) => {
      const res = await worker.fetch(
        new Request(`https://kipi.test/sign-in?${query}`),
        env,
        {} as ExecutionContext,
      );
      return /const landsOn = ("[^"]*");/.exec(await res.text())?.[1];
    };
    const authorize = `${clerk}/oauth/authorize-with-immediate-redirect?client_id=c1`;
    expect(await landsOn(new URLSearchParams({ redirect_url: authorize }).toString())).toBe(
      JSON.stringify(authorize),
    );
    expect(
      await landsOn(new URLSearchParams({ redirect_url: `${clerk}/v1/tickets/accept?ticket=t1` }).toString()),
    ).toBe(JSON.stringify("https://kipi.test/account"));
    expect(
      await landsOn(new URLSearchParams({ next: "/approvals", redirect_url: authorize }).toString()),
    ).toBe(JSON.stringify("https://kipi.test/approvals"));
  });

  it("404s unknown paths", async () => {
    const res = await get("/nope");
    expect(res.status).toBe(404);
  });

  it("serves the web app's shell for any other page, but not for a missing file", async () => {
    const asked: Array<string> = [];
    const env = {
      ASSETS: { fetch: async (req: Request) => (asked.push(req.url), new Response("shell")) },
    } as Env;
    const page = (path: string, accept: string) =>
      worker.fetch(
        new Request(`https://kipi.test${path}`, { headers: { accept } }),
        env,
        {} as ExecutionContext,
      );

    const res = await page("/notes/abc?x=1", "text/html,application/xhtml+xml");
    expect(await res.text()).toBe("shell");
    expect(asked).toEqual(["https://kipi.test/"]);
    expect((await page("/assets/gone.js", "*/*")).status).toBe(404);
  });

  it("sends plain HTTP to HTTPS before auth runs, keeping the method, path and query", async () => {
    // Passkeys and Secure cookies need HTTPS, so nothing is answered over http.
    const res = await worker.fetch(
      new Request("http://kipi.test/api/apps/disconnect?x=1", { method: "POST" }),
      {} as Env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://kipi.test/api/apps/disconnect?x=1");
  });

  it("has no dev sign-in on prod, even with a token bound", async () => {
    const env = { STAGE: "prod", DEV_SIGN_IN_TOKEN: "t" } as Env;
    const res = await worker.fetch(
      new Request("https://kipi.test/dev/sign-in", {
        method: "POST",
        headers: { authorization: "Bearer t" },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(404);
  });

  it("leaves local dev on http://localhost alone", async () => {
    const res = await worker.fetch(
      new Request("http://localhost:1337/health"),
      {} as Env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(200);
  });
});

// Two fixed bugs as rules over every request, not the one each was found with. Sign-in over plain HTTP answered
// 500 on every request (#75); and a quick answer once ended the database pool while work that needed it was still
// to come (#84).
describe("for any request", () => {
  const segment = fc.stringMatching(/^[a-zA-Z0-9._~-]{1,12}$/);
  const path = fc.oneof(
    fc.constantFrom(
      "/",
      "/health",
      "/health/db",
      "/dev/sign-in",
      "/dev/token",
      "/dev/passkey",
      "/sign-in/passkey/options",
      "/sign-in/passkey/check",
      "/.well-known/oauth-protected-resource/mcp",
      "/auth.js",
      "/api/session",
      "/api/approve",
      "/api/apps/disconnect",
      "/mcp",
      "/account",
      "/account/passkeys/options",
      "/account/passkeys/check",
      "/sign-in",
      "/oauth-consent",
      "/sync",
      "/cli/login",
      "/billing/checkout",
      "/connectors/github/callback",
    ),
    fc.array(segment, { minLength: 1, maxLength: 4 }).map((parts) => `/${parts.join("/")}`),
  );
  const query = fc.oneof(
    fc.constant(""),
    fc
      .array(fc.tuple(segment, segment), { minLength: 1, maxLength: 3 })
      .map((pairs) => `?${pairs.map(([key, value]) => `${key}=${value}`).join("&")}`),
  );
  const method = fc.constantFrom("GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD");
  /** Names that are not this machine, some made to look like it. */
  const elsewhere = fc.oneof(
    fc.constantFrom(
      "kipi.test",
      "kipi-pr-12.example.workers.dev",
      "usercontent.kipi.test",
      "localhost.evil.example",
      "notlocalhost",
      "127.0.0.1.evil.example",
      "10.0.0.7",
      "[2001:db8::1]",
    ),
    fc
      .tuple(segment, fc.constantFrom("test", "example", "dev"))
      .map(([name, tld]) => `${name}.${tld}`.toLowerCase()),
  );
  const here = fc.constantFrom("localhost", "127.0.0.1", "[::1]", "usercontent.localhost", "a.b.localhost");
  const port = fc.constantFrom("", ":1337", ":8787");
  const calls: Array<Array<unknown>> = [];
  const env = {
    STAGE: "pr-1",
    HYPERDRIVE: { connectionString: "postgres://test" },
    SIGNING_SECRET: "a-test-secret-that-is-long-enough-to-pass",
    BASE: recorder(calls),
    BLOBS: recorder(calls),
    JOBS: recorder(calls),
  } as Env;

  it("over plain HTTP from anywhere but this machine, answers only a redirect to the same place on HTTPS", async () => {
    await fc.assert(
      fc.asyncProperty(elsewhere, port, path, query, method, async (host, at, where, asked, how) => {
        calls.length = 0;
        const made = pools.length;
        const res = await worker.fetch(
          new Request(`http://${host}${at}${where}${asked}`, { method: how }),
          env,
          {} as ExecutionContext,
        );
        expect(res.status).toBe(308);
        expect(res.headers.get("location")).toBe(new URL(`https://${host}${at}${where}${asked}`).toString());
        // Nothing ran first: no record, file store or queue was reached, and no database pool was made.
        expect(calls).toEqual([]);
        expect(pools.length).toBe(made);
      }),
      { numRuns: 300 },
    );
  });

  it("on prod, answers nothing under /dev/ and takes no dev token or dev session, even with the token bound", async () => {
    const token = "a-dev-sign-in-token-bound-by-mistake";
    const prod = { ...env, STAGE: "prod", DEV_SIGN_IN_TOKEN: token } as Env;
    FakePool.openAtOnce = true;
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(
            fc.constantFrom("sign-in", "token", "seed", "passkey", "sign-out", ""),
            segment,
            fc.array(segment, { minLength: 2, maxLength: 3 }).map((parts) => parts.join("/")),
          ),
          query,
          method,
          fc.constantFrom(`Bearer ${token}`, "Bearer wrong", undefined),
          async (under, asked, how, authorization) => {
            calls.length = 0;
            const res = await worker.fetch(
              new Request(`https://kipi.test/dev/${under}${asked}`, {
                method: how,
                headers: { ...(authorization && { authorization }), origin: "https://kipi.test" },
              }),
              prod,
              {} as ExecutionContext,
            );
            expect(res.status).toBe(404);
            expect(res.headers.get("set-cookie")).toBeNull();
            // No record was reached for it.
            expect(calls).toEqual([]);
          },
        ),
        { numRuns: 200 },
      );
    } finally {
      FakePool.openAtOnce = false;
    }
  });

  it("never sends this machine's own plain HTTP to HTTPS, and never uses a database pool after ending it", async () => {
    FakePool.openAtOnce = true;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.oneof(here, elsewhere),
          fc.boolean(),
          port,
          path,
          query,
          method,
          async (host, secure, at, where, asked, how) => {
            // Over HTTPS anywhere, or plain HTTP here: the request is served, whatever comes of it.
            fc.pre(secure || /(^|\.)localhost$|^127\.0\.0\.1$|^\[::1\]$/.test(host));
            const made = pools.length;
            const work: Array<Promise<unknown>> = [];
            const ctx = {
              waitUntil: (promise: Promise<unknown>) => void work.push(promise),
            } as ExecutionContext;
            const res = await worker
              .fetch(
                new Request(`${secure ? "https" : "http"}://${host}${at}${where}${asked}`, { method: how }),
                env,
                ctx,
              )
              .catch((error: unknown) => {
                if (error instanceof Error && error.message === "no database in tests") return undefined;
                throw error;
              });
            if (res && !secure) expect(res.headers.get("location") ?? "").not.toMatch(/^https:/);
            await Promise.allSettled(work);
            for (const pool of pools.slice(made)) {
              expect(pool.connectsAfterEnd).toBe(0);
              expect(pool.ended).toBe(true);
            }
          },
        ),
        { numRuns: 300 },
      );
    } finally {
      FakePool.openAtOnce = false;
      logged.mockRestore();
    }
  });
});

/** A stand-in for any binding that remembers every call made through it, however deep. */
function recorder(calls: Array<Array<unknown>>): unknown {
  const fn = (...args: Array<unknown>) => {
    calls.push(args);
    return proxy;
  };
  const proxy: unknown = new Proxy(fn, {
    get: (_target, key) => (key === "then" ? undefined : (calls.push([key]), proxy)),
  });
  return proxy;
}

// The cross-tenant suite: a record is reached only through a base id from the session or token. Every route
// gets another person's base id every way a request can carry one, and must never pass it to a record.
describe("no route takes a base id from the request", () => {
  const VICTIM = "01M6V1CT1M00000000000000AB";
  // Every route index.ts serves, plus the ones a record would be reached through. A new route goes here.
  const ROUTES = [
    "/health",
    "/health/db",
    "/dev/sign-in",
    "/dev/token",
    "/.well-known/oauth-protected-resource/mcp",
    "/auth.js",
    "/api/session",
    "/api/apps/disconnect",
    "/mcp",
    "/account",
    "/sign-in",
    "/sync",
    "/base",
    "/health/vault",
    "/oauth-consent",
    "/sign-in/passkey/options",
    "/sign-in/passkey/check",
    "/account/passkeys/options",
    "/account/passkeys/add",
    "/account/passkeys/check",
    "/account/passkeys/remove",
    "/cli/login",
    "/cli/logout",
    "/connectors/github/webhook",
    "/connectors/github/install",
    "/connectors/github/setup",
    "/connectors/github/disconnect",
    "/connectors/orcid/link",
    "/connectors/orcid/callback",
    "/connectors/orcid/unlink",
    "/billing/webhook",
    "/billing/checkout",
    "/billing/portal",
    "/f",
    "/api/schema",
    "/api/deleted",
    "/api/emails",
    "/api/apps/allow",
    "/api/profiles/check",
    "/api/proposals",
    "/api/review",
    "/api/review/open",
    "/api/approvals",
    "/api/approvals/decline",
    "/api/approve",
    "/api/search-sharing",
    "/api/onboarding",
    "/api/selection",
    "/api/secrets",
    "/api/fills",
    "/api/files",
    `/api/files/${VICTIM}/token`,
    `/api/drafts/${VICTIM}/pdf`,
    `/api/applications/${VICTIM}/packet`,
    "/api/notes",
    `/api/notes/${VICTIM}/move`,
    `/api/notes/${VICTIM}/handoff`,
    `/api/notes/${VICTIM}/privacy`,
    "/api/connections/claude/sensitive",
    "/api/export",
    "/api/export/cancel",
    "/api/export/download",
  ];

  // The list is kept by hand, so this holds it to the routes the code serves: every path index.ts and site.ts
  // compare against, and every prefix they match with startsWith or a regex, needs a route here.
  it("lists every route index.ts and site.ts serve", () => {
    const served = ["index.ts", "site.ts"].flatMap((name) => {
      const source = readFileSync(fileURLToPath(new URL(name, import.meta.url).href), "utf8");
      const exact = [...source.matchAll(/(?:pathname === |case )"(\/[^"]*)"/g)].map((match) => match[1]);
      const prefixes = [
        ...[...source.matchAll(/startsWith\("(\/[^"]*\/)"\)/g)].map((match) => match[1]),
        ...[...source.matchAll(/\/\^((?:\\\/[\w.-]+)+\\\/)/g)].map((match) =>
          match[1]?.replaceAll(String.raw`\/`, "/"),
        ),
      ];
      return [
        ...exact.filter((path) => !ROUTES.includes(path ?? "")),
        // Each route is also sent as `<route>/<id>`, so "/api/notes" covers the prefix "/api/notes/".
        ...prefixes.filter((prefix) => !ROUTES.some((route) => `${route}/`.startsWith(prefix ?? ""))),
      ];
    });
    expect(served).toEqual([]);
  });

  it.each(ROUTES)("%s", async (route) => {
    const calls: Array<Array<unknown>> = [];
    const work: Array<Promise<unknown>> = [];
    const ctx = { waitUntil: (promise: Promise<unknown>) => void work.push(promise) } as ExecutionContext;
    const env = {
      STAGE: "pr-1",
      HYPERDRIVE: { connectionString: "postgres://test" },
      SIGNING_SECRET: "a-test-secret-that-is-long-enough-to-pass",
      DEV_SIGN_IN_TOKEN: "not-the-one-sent",
      BASE: recorder(calls),
      BLOBS: recorder(calls),
      JOBS: recorder(calls),
    } as Env;
    const headers = {
      upgrade: "websocket",
      authorization: `Bearer ${VICTIM}`,
      cookie: `base=${VICTIM}`,
      "x-kipi-base": VICTIM,
      // The DO's own header: a client sending it must not be believed either.
      "x-kipi-actor": `connection:${VICTIM}`,
    };
    const urls = [
      `https://kipi.test${route}?base=${VICTIM}&baseId=${VICTIM}&record=${VICTIM}`,
      `https://kipi.test${route}/${VICTIM}`,
    ];
    FakePool.openAtOnce = true;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const url of urls) {
        for (const method of ["GET", "POST"]) {
          const body = method === "POST" ? JSON.stringify({ base: VICTIM, baseId: VICTIM }) : null;
          // Only a route that got as far as the database (there is none here) may throw; any other error fails,
          // rather than counting as a route that kept the id out.
          const res = await worker
            .fetch(new Request(url, { method, headers, body }), env, ctx)
            .catch((error: unknown) => {
              if (error instanceof Error && error.message === "no database in tests") return undefined;
              throw error;
            });
          expect(res?.status, `${method} ${url}`).not.toBe(101);
        }
      }
      await Promise.allSettled(work);
    } finally {
      FakePool.openAtOnce = false;
      logged.mockRestore();
    }
    // A forwarded Request or Headers serializes as `{}`, so they are written out: a route that passes the client's
    // own headers along to a record is caught too.
    const seen = JSON.stringify(calls, (_key, value: unknown) =>
      value instanceof Request
        ? { url: value.url, headers: [...value.headers] }
        : value instanceof Headers
          ? [...value]
          : value,
    );
    expect(seen).not.toContain(VICTIM);
  });
});
