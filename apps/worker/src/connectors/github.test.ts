import { type } from "arktype";
import { Buffer } from "../bytes.ts";
import { createHash, generateKeyPairSync } from "node:crypto";

import type { GithubAccount, Repo } from "@kipi/base";
import { importSPKI, jwtVerify } from "jose";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { installState, linked, setup, sweep, unlink, webhook } from "./github.ts";
import type { Deps, GithubApp, GithubRecord } from "./github.ts";
import { testPostgres } from "../../test/postgres.ts";

const T0 = Date.UTC(2026, 10, 15, 3);
const SECRET = "auth-secret-for-tests";
const NADIA = "user-nadia";
const BASE = "b".repeat(64);
const OTHER_BASE = "c".repeat(64);
const INSTALLATION = 4242;

const keys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const publicKey = keys.publicKey;
const app: GithubApp = {
  slug: "kipi-test",
  clientId: "Iv23liTestClient",
  clientSecret: "client-secret",
  privateKey: keys.privateKey,
  webhookSecret: "webhook-secret",
};

const apiRepo = (name: string, stars: number, extra: object = {}) => ({
  node_id: `R_kgDO${name}`,
  full_name: `nadia-karim/${name}`,
  html_url: `https://github.com/nadia-karim/${name}`,
  private: false,
  archived: false,
  stargazers_count: stars,
  language: "TypeScript",
  pushed_at: "2026-11-14T10:00:00Z",
  ...extra,
});

const merged = (repo: string, number: number, at: string) => ({
  title: `Change ${number}`,
  url: `https://github.com/${repo}/pull/${number}`,
  mergedAt: `${at}T09:00:00Z`,
  repository: { id: `R_${repo}`, nameWithOwner: repo, url: `https://github.com/${repo}` },
});

class FakeGithub {
  /** The account's name on GitHub now, which may not be the one it was connected with. */
  login = "nadia-karim";
  pulls = [merged("transit-tools/timetables", 31, "2026-10-04")];
  searches: Array<string> = [];
  repos = [apiRepo("library-seat-finder", 214)];
  reachable = [INSTALLATION];
  limited = new Set<number>();
  organizations = new Set<number>();
  hidden = new Set<string>();
  refresh = 0;
  refreshes: Array<string> = [];
  requests: Array<{ url: string; headers: Headers }> = [];
  jwts: Array<string> = [];

  etag = (page: number) =>
    `W/"${page}-${createHash("sha256").update(JSON.stringify(this.repos)).digest("hex").slice(0, 12)}"`;

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    this.requests.push({ url: url.toString(), headers });
    const auth = headers.get("authorization") ?? "";
    const tokenFor = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
    if (tokenFor) {
      this.jwts.push(auth.replace("Bearer ", ""));
      return Response.json({ token: `inst-${tokenFor[1]}` });
    }
    if (url.pathname === "/login/oauth/access_token") {
      const body = type({ "code?": "string", "refresh_token?": "string" }).assert(
        await new Request(input, init).json(),
      );
      if (body.refresh_token !== undefined) {
        this.refreshes.push(body.refresh_token);
        if (body.refresh_token !== `refresh-${this.refresh}`)
          return Response.json({ error: "bad_refresh_token" });
      } else if (body.code !== "good-code") return Response.json({ error: "bad_verification_code" });
      this.refresh++;
      return Response.json({ access_token: "user-token", refresh_token: `refresh-${this.refresh}` });
    }
    if (/^\/app\/installations\/\d+$/.test(url.pathname))
      return Response.json({ id: INSTALLATION, account: { login: this.login } });
    if (url.pathname === "/graphql") {
      const { variables } = type({
        variables: { login: "string", merged: "string", after: "string | null" },
      }).assert(await new Request(input, init).json());
      if (variables.login !== this.login) return Response.json({ data: { user: null }, errors: [{}] });
      this.searches.push(variables.merged);
      const start = Number(variables.after ?? 0);
      const next = start + 100;
      return Response.json({
        data: {
          user: {
            id: "U_nadia",
            url: `https://github.com/${this.login}`,
            name: "Nadia Karim",
            bio: "  Bus maps\n",
            location: null,
            followers: { totalCount: 39 },
          },
          search: {
            pageInfo: { hasNextPage: next < this.pulls.length, endCursor: String(next) },
            nodes: this.pulls.slice(start, next),
          },
        },
      });
    }
    if (url.pathname === "/user") return Response.json({ id: 1001, login: "nadia-karim" });
    if (url.pathname === "/user/installations")
      return Response.json({
        total_count: this.reachable.length,
        installations: this.reachable.map((id) => ({
          id,
          account: this.organizations.has(id)
            ? { id: 2002, login: "seat-lab" }
            : { id: 1001, login: "nadia-karim" },
        })),
      });
    if (url.pathname === `/user/installations/${INSTALLATION}/repositories`) {
      if (auth !== "Bearer user-token" || !this.reachable.includes(INSTALLATION))
        return new Response("not found", { status: 404 });
      const visible = this.repos.filter((repo) => !this.hidden.has(repo.node_id));
      return Response.json({ total_count: visible.length, repositories: visible });
    }
    if (url.pathname === "/installation/repositories") {
      const installation = Number(auth.replace("Bearer inst-", ""));
      if (this.limited.has(installation))
        return new Response("rate limited", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      const page = Number(url.searchParams.get("page"));
      const per = Number(url.searchParams.get("per_page"));
      const etag = this.etag(page);
      if (headers.get("if-none-match") === etag) return new Response(null, { status: 304 });
      return Response.json(
        { total_count: this.repos.length, repositories: this.repos.slice((page - 1) * per, page * per) },
        { headers: { etag } },
      );
    }
    return new Response("not found", { status: 404 });
  };

  listings = () => this.requests.filter((r) => r.url.includes("/installation/repositories"));
}

class FakeRecords {
  readonly told = new Map<string, Array<Repo | { deleted: string }>>();
  readonly accounts = new Map<string, GithubAccount>();
  record = (baseId: string): GithubRecord => {
    const log = this.told.get(baseId) ?? [];
    this.told.set(baseId, log);
    return {
      githubRepos: async (repos) => void log.push(...repos),
      githubRepoDeleted: async (repoId) => void log.push({ deleted: repoId }),
      githubAccount: async (account) => void this.accounts.set(baseId, account),
    };
  };
}

const db = testPostgres();
let gh: FakeGithub;
let records: FakeRecords;
let deps: Deps;

beforeEach(async () => {
  await db.query(`insert into "bases" ("id", "ownerId") values ($1, $2), ($3, 'user-other')`, [
    BASE,
    NADIA,
    OTHER_BASE,
  ]);
  gh = new FakeGithub();
  records = new FakeRecords();
  deps = { app, db, record: records.record, fetch: gh.fetch, now: () => T0, secret: SECRET };
});

async function link(installationId = INSTALLATION, baseId = BASE) {
  await db.query(
    `insert into "github_installations" ("id", "account") values ($1, 'nadia-karim') on conflict do nothing`,
    [installationId],
  );
  await db.query(`insert into "github_links" ("installationId", "baseId") values ($1, $2)`, [
    installationId,
    baseId,
  ]);
}

const setupUrl = async (params: Record<string, string>) => {
  const url = new URL("https://kipi.test/connectors/github/setup");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url;
};

describe("linking an installation", () => {
  it("links only with the person's own state and a GitHub account that can reach the installation", async () => {
    const state = await installState(SECRET, NADIA);
    const person = { userId: NADIA, baseId: BASE };
    const go = async (params: Record<string, string>) =>
      (await setup(await setupUrl(params), person, deps)).headers.get("location");

    const theirs = await installState(SECRET, "user-other");
    expect(await go({ installation_id: `${INSTALLATION}`, code: "good-code", state: theirs })).toContain(
      "github=failed",
    );
    gh.reachable = [9999];
    expect(await go({ installation_id: `${INSTALLATION}`, code: "good-code", state })).toContain(
      "github=failed",
    );
    expect(await linked(db, BASE)).toEqual([]);
    expect(records.told.size).toBe(0);

    gh.reachable = [INSTALLATION];
    expect(await go({ installation_id: `${INSTALLATION}`, code: "good-code", state })).toContain(
      "github=connected",
    );
    expect(await linked(db, BASE)).toEqual([
      { id: INSTALLATION, account: "nadia-karim", checkedAt: null, suspended: false },
    ]);
    expect(records.told.get(BASE)?.map((r) => ("name" in r ? r.name : r))).toEqual([
      "nadia-karim/library-seat-finder",
    ]);
    expect([...records.told.keys()]).toEqual([BASE]);
  });

  it("signs its App JWT with the App's key, as the App's client id, for under ten minutes", async () => {
    await link();
    await sweep(deps);
    const [jwt] = gh.jwts;
    if (!jwt) throw new Error("no JWT was sent");
    const { payload, protectedHeader } = await jwtVerify(jwt, await importSPKI(publicKey, "RS256"), {
      currentDate: new Date(T0),
    });
    expect(protectedHeader.alg).toBe("RS256");
    expect(payload.iss).toBe(app.clientId);
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBeLessThanOrEqual(600);
  });
});

describe("the daily sweep", () => {
  it("reads only pages that changed since the last sweep, by ETag", async () => {
    await link();
    expect(await sweep(deps)).toEqual({ swept: 1, failed: 0, requests: 4 });
    expect(records.told.get(BASE)).toHaveLength(1);

    await sweep(deps);
    expect(gh.listings().at(-1)?.headers.get("if-none-match")).toBe(gh.etag(1));
    expect(records.told.get(BASE)).toHaveLength(1);

    gh.repos = [apiRepo("library-seat-finder", 215)];
    await sweep(deps);
    expect(records.told.get(BASE)?.at(-1)).toMatchObject({ stars: 215 });
    const { rows } = await db.query<{ checkedAt: Date }>(`select "checkedAt" from "github_installations"`);
    expect(rows[0]?.checkedAt?.getTime()).toBe(T0);
  });

  it("walks every page of a big installation, and asks again only for the ones it had", async () => {
    gh.repos = Array.from({ length: 150 }, (_, i) => apiRepo(`repo-${i}`, i));
    await link();
    await sweep(deps);
    expect(records.told.get(BASE)).toHaveLength(150);
    expect(gh.listings()).toHaveLength(2);
    await sweep(deps);
    expect(gh.listings()).toHaveLength(4);
    expect(records.told.get(BASE)).toHaveLength(150);
  });

  it("reads the account's public profile, and what it got merged in repos that aren't its own", async () => {
    const [kept, other] = ["transit-tools/timetables", "seat-lab/maps"];
    gh.pulls = [
      ...Array.from({ length: 104 }, (_, n) => merged(kept ?? "", 200 - n, "2026-10-04")),
      merged(other ?? "", 7, "2026-01-02"),
    ];
    gh.login = "nadia-k";
    await link();
    await sweep(deps);
    const account = records.accounts.get(BASE);
    expect(account).toMatchObject({
      id: "U_nadia",
      url: "https://github.com/nadia-k",
      followers: 39,
      says: { name: "Nadia Karim", about: "Bus maps" },
    });
    expect(account?.says).not.toHaveProperty("location");
    expect(account?.merged.map(({ name, total, pulls }) => [name, total, pulls.length])).toEqual([
      [kept, 104, 30],
      [other, 1, 1],
    ]);
    expect(account?.merged[0]?.pulls[0]).toEqual({
      title: "Change 200",
      url: `https://github.com/${kept}/pull/200`,
      merged: "2026-10-04",
    });
    expect(gh.searches).toHaveLength(2);
    expect(gh.searches[0]).toBe("is:pr is:merged is:public author:nadia-k -user:nadia-k sort:created-desc");
  });

  it("still brings the repos when the account can't be read", async () => {
    await link();
    const { fetch } = gh;
    const failing: typeof fetch = async (input, init) =>
      new Request(input, init).url.endsWith("/graphql")
        ? new Response("down", { status: 502 })
        : fetch(input, init);
    expect(await sweep({ ...deps, fetch: failing })).toMatchObject({ swept: 1, failed: 0 });
    expect(records.told.get(BASE)).toHaveLength(1);
    expect(records.accounts.size).toBe(0);
  });

  it("logs a rate-limited installation and carries on with the rest", async () => {
    await link(INSTALLATION);
    await link(7777, OTHER_BASE);
    gh.limited.add(INSTALLATION);
    expect(await sweep(deps)).toEqual({ swept: 1, failed: 1, requests: 6 });
    expect(records.told.get(OTHER_BASE)).toHaveLength(1);
    expect(records.told.get(BASE)).toBeUndefined();
  });

  it("skips suspended installations and ones no record links", async () => {
    await link();
    await db.query(`insert into "github_installations" ("id", "account") values (8888, 'nobody')`);
    await db.query(`update "github_installations" set "suspended" = true where "id" = $1`, [INSTALLATION]);
    expect(await sweep(deps)).toEqual({ swept: 0, failed: 0, requests: 0 });
    expect(gh.requests).toEqual([]);
  });
});

const sign = async (body: string, secret: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return `sha256=${Buffer.from(mac).toString("hex")}`;
};

const deliver = async (event: string, payload: object, secret = app.webhookSecret) => {
  const body = JSON.stringify(payload);
  return webhook(
    new Request("https://kipi.test/connectors/github/webhook", {
      method: "POST",
      headers: { "x-github-event": event, "x-hub-signature-256": await sign(body, secret) },
      body,
    }),
    deps,
  );
};

describe("webhooks", () => {
  const installation = { id: INSTALLATION };

  it("refuses a delivery GitHub didn't sign", async () => {
    await link();
    const forged = await deliver(
      "star",
      { action: "created", installation, repository: apiRepo("x", 1) },
      "guess",
    );
    expect(forged.status).toBe(401);
    expect(records.told.size).toBe(0);
  });

  it("carries a star and a rename to every record linked to the installation, and no other", async () => {
    await link(INSTALLATION, BASE);
    await link(INSTALLATION, OTHER_BASE);
    await link(7777, "d".repeat(64)).catch(() => undefined);
    await deliver("star", {
      action: "created",
      installation,
      repository: apiRepo("library-seat-finder", 215),
    });
    await deliver("repository", {
      action: "renamed",
      installation,
      repository: apiRepo("seat-finder", 215, { node_id: "R_kgDOlibrary-seat-finder" }),
    });
    for (const base of [BASE, OTHER_BASE])
      expect(records.told.get(base)?.map((r) => ("id" in r ? [r.id, r.name, r.stars] : r))).toEqual([
        ["R_kgDOlibrary-seat-finder", "nadia-karim/library-seat-finder", 215],
        ["R_kgDOlibrary-seat-finder", "nadia-karim/seat-finder", 215],
      ]);
    await deliver("star", { action: "created", installation: { id: 5555 }, repository: apiRepo("x", 1) });
    expect([...records.told.keys()].toSorted()).toEqual([BASE, OTHER_BASE]);
  });

  it("marks a deleted repo, reads in added ones, and forgets an uninstalled installation", async () => {
    await link();
    await deliver("repository", {
      action: "deleted",
      installation,
      repository: apiRepo("library-seat-finder", 214),
    });
    expect(records.told.get(BASE)).toEqual([{ deleted: "R_kgDOlibrary-seat-finder" }]);

    gh.repos = [apiRepo("library-seat-finder", 214), apiRepo("thesis-notes", 0, { private: true })];
    await deliver("installation_repositories", {
      action: "added",
      installation,
      repositories_added: [{ node_id: "R_kgDOthesis-notes" }],
    });
    expect(
      records.told
        .get(BASE)
        ?.slice(1)
        .map((r) => ("private" in r ? r.private : r)),
    ).toEqual([false, true]);

    await deliver("installation", { action: "deleted", installation });
    expect(await linked(db, BASE)).toEqual([]);
  });

  it("stops and resumes with suspension", async () => {
    await link();
    await deliver("installation", { action: "suspend", installation });
    expect((await linked(db, BASE))[0]?.suspended).toBe(true);
    await deliver("installation", { action: "unsuspend", installation });
    expect((await linked(db, BASE))[0]?.suspended).toBe(false);
  });
});

const names = (base = BASE) => records.told.get(base)?.map((r) => ("name" in r ? r.name : r)) ?? [];

describe("an organization's installation", () => {
  const team = apiRepo("seat-sensor-firmware", 12, {
    private: true,
    full_name: "seat-lab/seat-sensor-firmware",
  });
  const secret = apiRepo("grant-budget", 0, { private: true, full_name: "seat-lab/grant-budget" });
  const installation = { id: INSTALLATION };

  async function connect() {
    const url = await setupUrl({
      installation_id: `${INSTALLATION}`,
      code: "good-code",
      state: await installState(SECRET, NADIA),
    });
    return (await setup(url, { userId: NADIA, baseId: BASE }, deps)).headers.get("location");
  }

  beforeEach(() => {
    gh.organizations.add(INSTALLATION);
    gh.repos = [team, secret];
    gh.hidden.add(secret.node_id);
  });

  it("links, and reads in only the repos the person can see there, by sweep or webhook", async () => {
    expect(await connect()).toContain("github=connected");
    expect(names()).toEqual(["seat-lab/seat-sensor-firmware"]);
    expect(await linked(db, BASE)).toEqual([
      {
        id: INSTALLATION,
        account: "seat-lab",
        checkedAt: new Date(T0),
        suspended: false,
        member: { repos: ["seat-lab/seat-sensor-firmware"], lapsed: false },
      },
    ]);
    const { rows } = await db.query<{ grant: string }>(`select "grant" from "github_links"`);
    expect(rows[0]?.grant).not.toContain("refresh-");

    await deliver("star", {
      action: "created",
      installation,
      repository: { ...secret, stargazers_count: 3 },
    });
    await deliver("repository", { action: "deleted", installation, repository: secret });
    await deliver("installation_repositories", { action: "added", installation, repositories_added: [] });
    expect(await sweep(deps)).toEqual({ swept: 1, failed: 0, requests: 2 });
    expect(names()).toEqual(["seat-lab/seat-sensor-firmware"]);
    expect(gh.listings()).toEqual([]);

    await deliver("star", { action: "created", installation, repository: { ...team, stargazers_count: 13 } });
    expect(records.told.get(BASE)?.at(-1)).toMatchObject({ stars: 13 });

    gh.hidden.clear();
    await sweep(deps);
    expect(names().at(-1)).toBe("seat-lab/grant-budget");
    expect((await linked(db, BASE))[0]?.member?.repos).toEqual([
      "seat-lab/grant-budget",
      "seat-lab/seat-sensor-firmware",
    ]);
  });

  it("stops reading a repo she lost access to", async () => {
    gh.hidden.clear();
    await connect();
    expect(names()).toHaveLength(2);
    gh.hidden.add(secret.node_id);
    await sweep(deps);
    await deliver("star", {
      action: "created",
      installation,
      repository: { ...secret, stargazers_count: 9 },
    });
    gh.repos = [team, { ...secret, stargazers_count: 10 }];
    await sweep(deps);
    expect(names()).toHaveLength(2);
    expect((await linked(db, BASE))[0]?.member?.repos).toEqual(["seat-lab/seat-sensor-firmware"]);
  });

  it("renews her sign-in each sweep, and reads nothing once GitHub refuses it, until she connects again", async () => {
    await connect();
    await sweep(deps);
    await sweep(deps);
    expect(gh.refreshes).toEqual(["refresh-1", "refresh-2"]);

    gh.refresh = 99;
    expect(await sweep(deps)).toEqual({ swept: 1, failed: 0, requests: 1 });
    expect((await linked(db, BASE))[0]?.member).toEqual({ repos: [], lapsed: true });
    await deliver("star", { action: "created", installation, repository: { ...team, stargazers_count: 50 } });
    const before = gh.requests.length;
    expect(await sweep(deps)).toEqual({ swept: 0, failed: 0, requests: 0 });
    expect(gh.requests).toHaveLength(before);
    expect(records.told.get(BASE)?.some((r) => "stars" in r && r.stars === 50)).toBe(false);

    expect(await connect()).toContain("github=connected");
    expect((await linked(db, BASE))[0]?.member?.lapsed).toBe(false);
  });

  it("reads nothing once she can't reach the installation at all", async () => {
    await connect();
    gh.reachable = [];
    await sweep(deps);
    expect((await linked(db, BASE))[0]?.member?.repos).toEqual([]);
    await deliver("star", { action: "created", installation, repository: { ...team, stargazers_count: 40 } });
    expect(names()).toEqual(["seat-lab/seat-sensor-firmware"]);
  });

  it("keeps a member's link and the owner's whole link apart on one installation", async () => {
    await connect();
    await link(INSTALLATION, OTHER_BASE);
    await deliver("star", {
      action: "created",
      installation,
      repository: { ...secret, stargazers_count: 4 },
    });
    expect(names(OTHER_BASE)).toEqual(["seat-lab/grant-budget"]);
    expect(names()).toEqual(["seat-lab/seat-sensor-firmware"]);
  });
});

describe("disconnecting", () => {
  it("unlinks only this record; the installation keeps feeding the others", async () => {
    await link(INSTALLATION, BASE);
    await link(INSTALLATION, OTHER_BASE);
    await unlink(db, BASE, INSTALLATION);
    expect(await linked(db, BASE)).toEqual([]);
    expect(await linked(db, OTHER_BASE)).toHaveLength(1);
    await sweep(deps);
    expect(records.told.get(BASE)).toBeUndefined();
    expect(records.told.get(OTHER_BASE)).toHaveLength(1);
  });
});
