import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import fc from "fast-check";
import { describe, expect, it, vi } from "vite-plus/test";
import type { Env } from "./index.ts";

// `cloudflare:workers` only exists inside workerd; a plain stand-in is enough for routing tests.
vi.mock("cloudflare:workers", () => ({ DurableObject: Object }));

const pools: Array<FakePool> = [];
class FakePool {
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
class FakeClient {
  async connect(): Promise<never> {
    throw new Error("no database in tests");
  }
  async end() {}
}
vi.mock("pg", () => ({ Pool: FakePool, Client: FakeClient }));

const { default: worker } = await import("./index.ts");
const context = { waitUntil: () => {} };
const unexpected = (): never => {
  throw new Error("Unexpected binding access");
};

function testEnv(calls: Array<Array<unknown>> = [], options: Partial<Env> = {}): Env {
  const unused = (name: string): never => {
    calls.push([name]);
    throw new Error(`Unexpected access to ${name}`);
  };
  return {
    STAGE: "pr-1",
    SIGNING_SECRET: "a-test-secret-that-is-long-enough-to-pass",
    HYPERDRIVE: {
      connectionString: "postgres://test",
      connect: unexpected,
      host: "test",
      ip: "127.0.0.1",
      port: 5432,
      user: "test",
      password: "",
      database: "test",
    },
    get BASE(): never {
      return unused("BASE");
    },
    get BLOBS(): never {
      return unused("BLOBS");
    },
    get JOBS(): never {
      return unused("JOBS");
    },
    get OCR(): never {
      return unused("OCR");
    },
    get VAULT_KEY(): never {
      return unused("VAULT_KEY");
    },
    get ASSETS(): never {
      return unused("ASSETS");
    },
    ...options,
  };
}

const get = (path: string) => worker.fetch(new Request(`https://kipi.test${path}`), testEnv(), context);

describe("worker", () => {
  it("answers /health", async () => {
    const res = await get("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("serves the consent page unframeable, with the referrer policy Clerk's consent form needs", async () => {
    const res = await get("/oauth-consent");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await res.text()).toContain('<meta name="referrer" content="strict-origin-when-cross-origin">');
  });

  it("lands sign-in back on Clerk's authorize step for an MCP client, and on the site's own pages first", async () => {
    const clerk = "https://example-1.clerk.accounts.dev";
    const env = testEnv([], { CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("example-1.clerk.accounts.dev$")}` });
    const landsOn = async (query: string) => {
      const res = await worker.fetch(new Request(`https://kipi.test/sign-in?${query}`), env, context);
      return /const landsOn = ("[^"]*");/.exec(await res.text())?.[1];
    };
    const authorize = `${clerk}/oauth/authorize-with-immediate-redirect?client_id=c1`;
    expect(await landsOn(new URLSearchParams({ redirect_url: authorize }).toString())).toBe(
      JSON.stringify(authorize),
    );
    expect(
      await landsOn(new URLSearchParams({ redirect_url: `${clerk}/v1/tickets/accept?ticket=t1` }).toString()),
    ).toBe(JSON.stringify("https://kipi.test/"));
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
    const env = testEnv([], {
      ASSETS: {
        connect: unexpected,
        fetch: async (input) => (asked.push(new Request(input).url), new Response("shell")),
      },
    });
    const page = (path: string, accept: string) =>
      worker.fetch(new Request(`https://kipi.test${path}`, { headers: { accept } }), env, context);

    const res = await page("/notes/abc?x=1", "text/html,application/xhtml+xml");
    expect(await res.text()).toBe("shell");
    expect(asked).toEqual(["https://kipi.test/"]);
    expect((await page("/assets/gone.js", "*/*")).status).toBe(404);
  });

  it("sends plain HTTP to HTTPS before auth runs, keeping the method, path and query", async () => {
    const res = await worker.fetch(
      new Request("http://kipi.test/api/apps/disconnect?x=1", { method: "POST" }),
      testEnv(),
      context,
    );
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://kipi.test/api/apps/disconnect?x=1");
  });

  it("has no dev sign-in on prod, even with a token bound", async () => {
    const env = testEnv([], { STAGE: "prod", DEV_SIGN_IN_TOKEN: "t" });
    const res = await worker.fetch(
      new Request("https://kipi.test/dev/sign-in", {
        method: "POST",
        headers: { authorization: "Bearer t" },
      }),
      env,
      context,
    );
    expect(res.status).toBe(404);
  });

  it("leaves local dev on http://localhost alone", async () => {
    const res = await worker.fetch(new Request("http://localhost:1337/health"), testEnv(), context);
    expect(res.status).toBe(200);
  });
});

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
  const env = testEnv(calls);

  it("over plain HTTP from anywhere but this machine, answers only a redirect to the same place on HTTPS", async () => {
    await fc.assert(
      fc.asyncProperty(elsewhere, port, path, query, method, async (host, at, where, asked, how) => {
        calls.length = 0;
        const made = pools.length;
        const res = await worker.fetch(
          new Request(`http://${host}${at}${where}${asked}`, { method: how }),
          env,
          context,
        );
        expect(res.status).toBe(308);
        expect(res.headers.get("location")).toBe(new URL(`https://${host}${at}${where}${asked}`).toString());
        expect(calls).toEqual([]);
        expect(pools.length).toBe(made);
      }),
      { numRuns: 300 },
    );
  });

  it("on prod, answers nothing under /dev/ and takes no dev token or dev session, even with the token bound", async () => {
    const token = "a-dev-sign-in-token-bound-by-mistake";
    const prod = testEnv(calls, { STAGE: "prod", DEV_SIGN_IN_TOKEN: token });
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
              context,
            );
            expect(res.status).toBe(404);
            expect(res.headers.get("set-cookie")).toBeNull();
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
            fc.pre(secure || /(^|\.)localhost$|^127\.0\.0\.1$|^\[::1\]$/.test(host));
            const made = pools.length;
            const work: Array<Promise<unknown>> = [];
            const ctx = {
              waitUntil: (promise: Promise<unknown>) => void work.push(promise),
            };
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
            expect(!secure ? (res?.headers.get("location") ?? "") : "").not.toMatch(/^https:/);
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

describe("no route takes a base id from the request", () => {
  const VICTIM = "01M6V1CT1M00000000000000AB";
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
    "/cli/files",
    "/cli/health",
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
    "/api/diary",
    "/api/emails",
    "/api/apps/allow",
    "/api/profiles/check",
    "/api/proposals",
    "/api/proposals/accept",
    "/api/proposals/undo",
    "/api/review",
    "/api/review/open",
    "/api/approvals",
    "/api/approvals/decline",
    "/api/approve",
    "/api/backup",
    "/api/restore",
    "/api/restore/files",
    "/api/restore/finish",
    "/api/restore/cancel",
    "/api/search-sharing",
    "/api/usage",
    "/api/usage-sharing",
    "/api/feedback",
    "/api/onboarding",
    "/api/selection",
    "/api/unindexed",
    "/api/secrets",
    "/api/fills",
    "/api/files",
    "/api/files/find",
    `/api/files/${VICTIM}/token`,
    `/api/files/${VICTIM}/text`,
    `/api/drafts/${VICTIM}/pdf`,
    `/api/applications/${VICTIM}/packet`,
    "/api/notes",
    `/api/notes/${VICTIM}/move`,
    `/api/notes/${VICTIM}/handoff`,
    `/api/notes/${VICTIM}/privacy`,
    `/api/notes/${VICTIM}/reindex`,
    "/api/connections/claude/sensitive",
    "/api/connections/claude/opensFiles",
    "/api/companies",
    `/api/companies/${VICTIM}/record/notes`,
    `/api/companies/${VICTIM}/invites`,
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
    const ctx = { waitUntil: (promise: Promise<unknown>) => void work.push(promise) };
    const env = testEnv(calls, { DEV_SIGN_IN_TOKEN: "not-the-one-sent" });
    const headers = {
      upgrade: "websocket",
      authorization: `Bearer ${VICTIM}`,
      cookie: `base=${VICTIM}`,
      "x-kipi-base": VICTIM,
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
    expect(calls).toEqual([]);
  });
});
