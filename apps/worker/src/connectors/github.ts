import { type } from "arktype";
import type { GithubAccount, MergedInto, Repo, Synced } from "@kipi/base";
import { importPKCS8, SignJWT } from "jose";

import type { Env } from "../env.ts";
import type { Db } from "../registry.ts";

export interface GithubApp {
  readonly slug: string;
  /** Also the JWT issuer: GitHub accepts the client id in place of the App id. */
  readonly clientId: string;
  readonly clientSecret: string;
  /** PKCS#8 PEM (`openssl pkcs8 -topk8 -nocrypt` turns GitHub's download into it). */
  readonly privateKey: string;
  readonly webhookSecret: string;
}

export function githubApp(env: Env): GithubApp | undefined {
  const {
    GITHUB_APP_SLUG: slug,
    GITHUB_APP_CLIENT_ID: clientId,
    GITHUB_APP_CLIENT_SECRET: clientSecret,
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_WEBHOOK_SECRET: webhookSecret,
  } = env;
  return slug && clientId && clientSecret && privateKey && webhookSecret
    ? { slug, clientId, clientSecret, privateKey, webhookSecret }
    : undefined;
}

export interface GithubRecord {
  githubRepos(repos: ReadonlyArray<Repo>): Promise<Synced | void>;
  githubRepoDeleted(repoId: string): Promise<void>;
  githubAccount(account: GithubAccount): Promise<Synced | void>;
}

export interface Deps {
  readonly app: GithubApp;
  readonly db: Db;
  readonly record: (baseId: string) => GithubRecord;
  readonly fetch: typeof fetch;
  readonly now: () => number;
  readonly secret: string;
}

const API = "https://api.github.com";
const PAGE = 100;

class RateLimited extends Error {
  override readonly name = "RateLimited";
}

async function github(
  deps: Deps,
  path: string,
  token: string,
  init: Omit<RequestInit, "headers"> & { readonly headers?: Record<string, string> } = {},
): Promise<Response> {
  const response = await deps.fetch(path.startsWith("https://") ? path : `${API}${path}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "kipi",
      "x-github-api-version": "2022-11-28",
      ...init.headers,
    },
  });
  const limited =
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
  if (limited) throw new RateLimited(`GitHub rate limit on ${path}`);
  if (!response.ok && response.status !== 304)
    throw new Error(`GitHub ${response.status} on ${path}: ${await response.text()}`);
  return response;
}

async function appJwt(app: GithubApp, now: number): Promise<string> {
  const key = await importPKCS8(app.privateKey, "RS256");
  const seconds = Math.floor(now / 1000);
  // Backdated a minute for clock drift; GitHub refuses one that lives more than ten.
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(app.clientId)
    .setIssuedAt(seconds - 60)
    .setExpirationTime(seconds + 540)
    .sign(key);
}

async function installationToken(deps: Deps, installationId: number): Promise<string> {
  const response = await github(
    deps,
    `/app/installations/${installationId}/access_tokens`,
    await appJwt(deps.app, deps.now()),
    { method: "POST" },
  );
  const { token } = await response.json<{ token: string }>();
  return token;
}

const GithubRepo = type({
  node_id: "string",
  full_name: "string",
  html_url: "string",
  "pushed_at?": "unknown",
  "private?": "unknown",
  "archived?": "unknown",
  "stargazers_count?": "unknown",
  "language?": "unknown",
  "created_at?": "unknown",
  "description?": "unknown",
  "homepage?": "unknown",
  "topics?": "unknown",
  "fork?": "unknown",
});
const Repos = type({
  id: "string",
  name: "string",
  url: "string",
  private: "boolean",
  archived: "boolean",
  stars: "number",
  language: "string | null",
  pushed: "string | null",
  "created?": "string",
  "description?": "string",
  "homepage?": "string",
  "topics?": "string[]",
  "fork?": "boolean",
}).array();
const Etags = type("string[]");
const Webhook = type({
  "action?": "unknown",
  "installation?": { "id?": "unknown" },
  "repository?": "unknown",
});

function repoOf(value: unknown): Repo | undefined {
  const r = GithubRepo(value);
  if (r instanceof type.errors) return undefined;
  const { pushed_at: pushed, created_at: created, description, homepage, topics } = r;
  return {
    id: r["node_id"],
    name: r["full_name"],
    url: r["html_url"],
    private: r["private"] === true,
    archived: r["archived"] === true,
    stars: typeof r["stargazers_count"] === "number" ? r["stargazers_count"] : 0,
    language: typeof r["language"] === "string" ? r["language"] : null,
    // REST and most webhooks send ISO text; a push event sends seconds.
    pushed:
      typeof pushed === "string"
        ? pushed.slice(0, 10)
        : typeof pushed === "number"
          ? new Date(pushed * 1000).toISOString().slice(0, 10)
          : null,
    ...(typeof created === "string" && { created: created.slice(0, 10) }),
    ...(typeof description === "string" && description !== "" && { description: description.slice(0, 350) }),
    ...(typeof homepage === "string" && homepage !== "" && { homepage: homepage.slice(0, 300) }),
    ...(Array.isArray(topics) && {
      topics: topics.filter((topic): topic is string => typeof topic === "string").slice(0, 20),
    }),
    ...(r["fork"] === true && { fork: true }),
  };
}

/**
 * The installation's repos, page by page. With the ETags of the last sweep, a page that hasn't changed answers
 * 304, which costs nothing against the rate limit, and brings no repos: only changed pages come back.
 */
async function listRepos(
  deps: Deps,
  path: string,
  token: string,
  etags: ReadonlyArray<string>,
): Promise<{ readonly repos: Array<Repo>; readonly etags: Array<string> }> {
  const repos: Array<Repo> = [];
  const next: Array<string> = [];
  for (let page = 1; ; page++) {
    const etag = etags[page - 1];
    const response = await github(deps, `${path}?per_page=${PAGE}&page=${page}`, token, {
      headers: etag ? { "if-none-match": etag } : {},
    });
    if (response.status === 304) {
      next.push(etag ?? "");
      if (page >= etags.length) break;
      continue;
    }
    const body = await response.json<{ total_count: number; repositories: Array<unknown> }>();
    for (const raw of body.repositories) {
      const repo = repoOf(raw);
      if (repo) repos.push(repo);
    }
    next.push(response.headers.get("etag") ?? "");
    if (page * PAGE >= body.total_count) break;
  }
  return { repos, etags: next };
}

interface Link {
  readonly installationId: number;
  readonly baseId: string;
  readonly repos: ReadonlyArray<Repo> | null;
  readonly grant: string | null;
}

async function linksOf(db: Db, installationId: number): Promise<Array<Link>> {
  const { rows } = await db.query<{ baseId: string; repos: string | null; grant: string | null }>(
    `select "baseId", "repos", "grant" from "github_links" where "installationId" = $1`,
    [installationId],
  );
  return rows.map((row) => linkOf({ ...row, installationId }));
}

const linkOf = (row: {
  installationId: number | string;
  baseId: string;
  repos: string | null;
  grant: string | null;
}): Link => ({
  installationId: Number(row.installationId),
  baseId: row.baseId,
  repos: row.repos === null ? null : row.grant === null ? [] : Repos.assert(JSON.parse(row.repos)),
  grant: row.grant,
});

const Grant = type({ refresh: "string" }).or({ access: "string" });
type Grant = typeof Grant.infer;

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function grantKey(secret: string): Promise<CryptoKey> {
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode("github-grant") },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const grantData = (installationId: number, baseId: string) =>
  new TextEncoder().encode(`github-grant:${installationId}:${baseId}`);

async function sealGrant(
  secret: string,
  installationId: number,
  baseId: string,
  grant: Grant,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: grantData(installationId, baseId) },
    await grantKey(secret),
    new TextEncoder().encode(JSON.stringify(grant)),
  );
  return `${b64(iv)}.${b64(new Uint8Array(sealed))}`;
}

async function openGrant(secret: string, link: Link): Promise<Grant | undefined> {
  const [iv, sealed] = (link.grant ?? "").split(".");
  if (!iv || !sealed) return undefined;
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(iv), additionalData: grantData(link.installationId, link.baseId) },
      await grantKey(secret),
      unb64(sealed),
    );
    return Grant.assert(JSON.parse(new TextDecoder().decode(opened)));
  } catch {
    return undefined;
  }
}

async function signIn(
  deps: Deps,
  params: Record<string, string>,
): Promise<{ readonly token: string; readonly grant: Grant } | undefined> {
  const response = await deps.fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "kipi" },
    body: JSON.stringify({ client_id: deps.app.clientId, client_secret: deps.app.clientSecret, ...params }),
  });
  if (!response.ok) throw new Error(`GitHub ${response.status} on its token endpoint`);
  const body = await response.json<{ access_token?: string; refresh_token?: string }>();
  if (!body.access_token) return undefined;
  return {
    token: body.access_token,
    grant: body.refresh_token ? { refresh: body.refresh_token } : { access: body.access_token },
  };
}

async function memberRepos(deps: Deps, installationId: number, token: string): Promise<Array<Repo>> {
  try {
    return (await listRepos(deps, `/user/installations/${installationId}/repositories`, token, [])).repos;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("GitHub 404 ")) return [];
    throw error;
  }
}

const same = (a: Repo, b: Repo) => JSON.stringify(a) === JSON.stringify(b);

async function sweepMember(deps: Deps, link: Link): Promise<number> {
  const grant = await openGrant(deps.secret, link);
  const renewed =
    grant &&
    ("refresh" in grant
      ? await signIn(deps, { grant_type: "refresh_token", refresh_token: grant.refresh })
      : { token: grant.access, grant });
  if (!renewed) {
    await deps.db.query(
      `update "github_links" set "grant" = null where "installationId" = $1 and "baseId" = $2`,
      [link.installationId, link.baseId],
    );
    return 0;
  }
  // The old refresh token is spent once GitHub answers: keep the new one before anything else can fail.
  if (renewed.grant !== grant)
    await deps.db.query(
      `update "github_links" set "grant" = $3 where "installationId" = $1 and "baseId" = $2`,
      [
        link.installationId,
        link.baseId,
        await sealGrant(deps.secret, link.installationId, link.baseId, renewed.grant),
      ],
    );
  const repos = await memberRepos(deps, link.installationId, renewed.token);
  const changed = repos.filter((repo) => !link.repos?.some((was) => same(was, repo)));
  if (changed.length > 0) await deps.record(link.baseId).githubRepos(changed);
  await deps.db.query(
    `update "github_links" set "repos" = $3, "checkedAt" = $4 where "installationId" = $1 and "baseId" = $2`,
    [link.installationId, link.baseId, JSON.stringify(repos), new Date(deps.now())],
  );
  return changed.length;
}

const Installation = type({ account: { login: "string" } });
const Line = type("string | null");
const PublicAccount = type({
  data: {
    user: {
      id: "string",
      url: "string",
      name: Line,
      bio: Line,
      location: Line,
      followers: { totalCount: "number" },
    },
    search: {
      pageInfo: { hasNextPage: "boolean", endCursor: Line },
      nodes: type({
        title: "string",
        url: "string",
        mergedAt: "string",
        repository: { id: "string", nameWithOwner: "string", url: "string" },
      }).array(),
    },
  },
});

const ACCOUNT = `query($login: String!, $merged: String!, $after: String) {
  user(login: $login) { id url name bio location followers { totalCount } }
  search(type: ISSUE, query: $merged, first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { title url mergedAt repository { id nameWithOwner url } } }
  }
}`;
/** GitHub's search gives no more than its first 1,000 results. */
const SEARCH_PAGES = 10;
/** Someone who fixes typos in a hundred repos gets the twenty they did most in, not a hundred proposals. */
const MERGED_REPOS = 20;
const NEWEST_PULLS = 30;

const line = (value: string | null, most: number) => value?.trim().slice(0, most) || undefined;

/** The person's public profile, and their pull requests merged in public repos that aren't their own. */
async function readAccount(deps: Deps, installationId: number, token: string): Promise<GithubAccount> {
  // GitHub names the account now: the login kept from when it was connected may have changed since.
  const installation = await github(
    deps,
    `/app/installations/${installationId}`,
    await appJwt(deps.app, deps.now()),
  );
  const { login } = Installation.assert(await installation.json()).account;
  const into = new Map<string, MergedInto>();
  let after: string | null = null;
  for (let page = 1; ; page++) {
    const response = await github(deps, "/graphql", token, {
      method: "POST",
      body: JSON.stringify({
        query: ACCOUNT,
        variables: {
          login,
          merged: `is:pr is:merged is:public author:${login} -user:${login} sort:created-desc`,
          after,
        },
      }),
    });
    const { user, search }: (typeof PublicAccount.infer)["data"] = PublicAccount.assert(
      await response.json(),
    ).data;
    for (const { title, url, mergedAt, repository } of search.nodes) {
      const { id, nameWithOwner: name, url: repo } = repository;
      const seen = into.get(id) ?? { id, name, url: repo, total: 0, pulls: [] };
      const pull = { title: title.slice(0, 200), url, merged: mergedAt.slice(0, 10) };
      into.set(id, {
        ...seen,
        total: seen.total + 1,
        pulls: seen.total < NEWEST_PULLS ? [...seen.pulls, pull] : seen.pulls,
      });
    }
    after = search.pageInfo.endCursor;
    if (search.pageInfo.hasNextPage && page < SEARCH_PAGES) continue;
    const name = line(user.name, 200);
    const about = line(user.bio, 500);
    const location = line(user.location, 200);
    return {
      id: user.id,
      url: user.url,
      followers: user.followers.totalCount,
      says: { ...(name && { name }), ...(about && { about }), ...(location && { location }) },
      merged: [...into.values()].toSorted((a, b) => b.total - a.total).slice(0, MERGED_REPOS),
    };
  }
}

async function sweepInstallation(deps: Deps, installationId: number, only?: string): Promise<number> {
  const bases =
    only === undefined
      ? (await linksOf(deps.db, installationId))
          .filter((link) => link.repos === null)
          .map((link) => link.baseId)
      : [only];
  if (bases.length === 0) return 0;
  const { rows } = await deps.db.query<{ etags: string }>(
    `select "etags" from "github_installations" where "id" = $1`,
    [installationId],
  );
  const stored: Array<string> = only === undefined ? Etags.assert(JSON.parse(rows[0]?.etags ?? "[]")) : [];
  const token = await installationToken(deps, installationId);
  const { repos, etags } = await listRepos(deps, "/installation/repositories", token, stored);
  if (repos.length > 0) await Promise.all(bases.map((base) => deps.record(base).githubRepos(repos)));
  try {
    const account = await readAccount(deps, installationId, token);
    await Promise.all(bases.map((base) => deps.record(base).githubAccount(account)));
  } catch (error) {
    // The repos are in. Tomorrow's sweep reads the account again.
    console.error("github account read failed", installationId, error);
  }
  if (only === undefined)
    await deps.db.query(`update "github_installations" set "etags" = $2, "checkedAt" = $3 where "id" = $1`, [
      installationId,
      JSON.stringify(etags),
      new Date(deps.now()),
    ]);
  return repos.length;
}

/** Sweeps every installation in one cron run. `requests` counts its calls to GitHub: when that nears the Worker's
 * subrequest limit, give each installation a message on the jobs queue instead. */
export async function sweep(
  given: Deps,
): Promise<{ readonly swept: number; readonly failed: number; readonly requests: number }> {
  let requests = 0;
  const deps: Deps = {
    ...given,
    fetch: (input, init) => {
      requests++;
      return given.fetch(input, init);
    },
  };
  const { rows: whole } = await deps.db.query<{ id: string }>(
    `select distinct i."id" from "github_installations" i join "github_links" l on l."installationId" = i."id"
     where not i."suspended" and l."repos" is null order by i."id"`,
    [],
  );
  const { rows: members } = await deps.db.query<{
    installationId: string;
    baseId: string;
    repos: string;
    grant: string;
  }>(
    `select l."installationId", l."baseId", l."repos", l."grant" from "github_links" l
     join "github_installations" i on i."id" = l."installationId"
     where not i."suspended" and l."repos" is not null and l."grant" is not null order by l."installationId", l."baseId"`,
    [],
  );
  const units = [
    ...whole.map(({ id }) => ({ id, run: () => sweepInstallation(deps, Number(id)) })),
    ...members.map((row) => ({ id: row.installationId, run: () => sweepMember(deps, linkOf(row)) })),
  ];
  let swept = 0;
  let failed = 0;
  for (const { id, run } of units) {
    try {
      await run();
      swept++;
    } catch (error) {
      failed++;
      console.error("github sweep failed", id, error);
    }
  }
  return { swept, failed, requests };
}

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

const hmacKey = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    usage,
  ]);

async function signedByGithub(secret: string, body: string, signature: string | null): Promise<boolean> {
  const match = /^sha256=([0-9a-f]{64})$/.exec(signature ?? "");
  if (!match?.[1]) return false;
  const bytes = new Uint8Array(match[1].match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? []);
  // `verify` compares in constant time.
  return crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), bytes, new TextEncoder().encode(body));
}

export async function webhook(request: Request, deps: Deps): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const body = await request.text();
  if (!(await signedByGithub(deps.app.webhookSecret, body, request.headers.get("x-hub-signature-256"))))
    return new Response("Bad signature", { status: 401 });
  const event = request.headers.get("x-github-event");
  const payload = Webhook(JSON.parse(body));
  if (payload instanceof type.errors) return new Response(null, { status: 204 });
  const installationId = payload.installation?.id;
  if (event === "ping" || typeof installationId !== "number") return new Response(null, { status: 204 });

  if (event === "installation") {
    if (payload.action === "deleted")
      await deps.db.query(`delete from "github_installations" where "id" = $1`, [installationId]);
    else if (payload.action === "suspend" || payload.action === "unsuspend")
      await deps.db.query(`update "github_installations" set "suspended" = $2 where "id" = $1`, [
        installationId,
        payload.action === "suspend",
      ]);
    return new Response(null, { status: 204 });
  }
  const links = await linksOf(deps.db, installationId);
  if (links.length === 0) return new Response(null, { status: 204 });
  // A repo added to the installation: the list brings it with its stars and language, which the event leaves out.
  // A member's link reads it at the next sweep, once their own sign-in shows they can see it. A removed one keeps
  // its project as it last was.
  if (event === "installation_repositories" && payload.action === "added") {
    for (const link of links)
      if (link.repos === null) await sweepInstallation(deps, installationId, link.baseId);
  } else if (event === "repository" || event === "star") {
    const repo = repoOf(payload.repository);
    const bases = links
      .filter((link) => link.repos === null || link.repos.some((seen) => seen.id === repo?.id))
      .map((link) => link.baseId);
    if (repo && event === "repository" && payload.action === "deleted")
      await Promise.all(bases.map((base) => deps.record(base).githubRepoDeleted(repo.id)));
    else if (repo) await Promise.all(bases.map((base) => deps.record(base).githubRepos([repo])));
  }
  return new Response(null, { status: 204 });
}

export async function installState(secret: string, userId: string): Promise<string> {
  const mac = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret, "sign"),
    new TextEncoder().encode(`github-install:${userId}`),
  );
  return hex(mac);
}

export const installUrl = async (app: GithubApp, secret: string, userId: string) =>
  `https://github.com/apps/${app.slug}/installations/new?state=${await installState(secret, userId)}`;

async function reach(
  deps: Deps,
  code: string,
  installationId: number,
): Promise<
  | {
      readonly account: string;
      readonly organization: boolean;
      readonly token: string;
      readonly grant: Grant;
    }
  | undefined
> {
  const signedIn = await signIn(deps, { code });
  if (!signedIn) return undefined;
  const { token } = signedIn;
  const user = await (await github(deps, "/user", token)).json<{ id: number; login: string }>();
  for (let page = 1; ; page++) {
    const response = await github(deps, `/user/installations?per_page=${PAGE}&page=${page}`, token);
    const body = await response.json<{
      total_count: number;
      installations: Array<{ id: number; account?: { id?: number; login?: string } }>;
    }>();
    const found = body.installations.find((installation) => installation.id === installationId);
    if (found) {
      const organization = found.account?.id !== user.id;
      return { ...signedIn, organization, account: (organization ? found.account?.login : user.login) ?? "" };
    }
    if (page * PAGE >= body.total_count) return undefined;
  }
}

export async function setup(
  url: URL,
  person: { readonly userId: string; readonly baseId: string },
  deps: Deps,
): Promise<Response> {
  const done = (outcome: string) =>
    Response.redirect(new URL(`/account?github=${outcome}`, url).toString(), 303);
  const installationId = Number(url.searchParams.get("installation_id"));
  const code = url.searchParams.get("code");
  // An organization owner still has to approve the install: GitHub sends no installation yet.
  if (url.searchParams.get("setup_action") === "request") return done("requested");
  if (!Number.isSafeInteger(installationId) || installationId <= 0 || !code) return done("failed");
  if (url.searchParams.get("state") !== (await installState(deps.secret, person.userId)))
    return done("failed");
  const reached = await reach(deps, code, installationId);
  if (!reached) return done("failed");
  await deps.db.query(
    `insert into "github_installations" ("id", "account") values ($1, $2)
     on conflict ("id") do update set "account" = excluded."account"`,
    [installationId, reached.account],
  );
  if (reached.organization) {
    let repos: Array<Repo> = [];
    try {
      const seen = await memberRepos(deps, installationId, reached.token);
      if (seen.length > 0) await deps.record(person.baseId).githubRepos(seen);
      repos = seen;
    } catch (error) {
      console.error("github first read failed", installationId, error);
    }
    await deps.db.query(
      `insert into "github_links" ("installationId", "baseId", "repos", "grant", "checkedAt") values ($1, $2, $3, $4, $5)
       on conflict ("installationId", "baseId") do update
       set "repos" = excluded."repos", "grant" = excluded."grant", "checkedAt" = excluded."checkedAt"`,
      [
        installationId,
        person.baseId,
        JSON.stringify(repos),
        await sealGrant(deps.secret, installationId, person.baseId, reached.grant),
        new Date(deps.now()),
      ],
    );
    return done("connected");
  }
  await deps.db.query(
    `insert into "github_links" ("installationId", "baseId") values ($1, $2) on conflict do nothing`,
    [installationId, person.baseId],
  );
  try {
    await sweepInstallation(deps, installationId, person.baseId);
  } catch (error) {
    console.error("github first read failed", installationId, error);
  }
  return done("connected");
}

export interface Linked {
  readonly id: number;
  readonly account: string;
  readonly checkedAt: Date | null;
  readonly suspended: boolean;
  readonly member?: { readonly repos: ReadonlyArray<string>; readonly lapsed: boolean };
}

export async function linked(db: Db, baseId: string): Promise<Array<Linked>> {
  const { rows } = await db.query<{
    id: string;
    account: string;
    checkedAt: Date | null;
    suspended: boolean;
    memberCheckedAt: Date | null;
    repos: string | null;
    grant: string | null;
  }>(
    `select i."id", i."account", i."checkedAt", i."suspended", l."checkedAt" as "memberCheckedAt", l."repos", l."grant"
     from "github_links" l join "github_installations" i on i."id" = l."installationId"
     where l."baseId" = $1 order by i."account"`,
    [baseId],
  );
  return rows.map(({ id, account, checkedAt, suspended, memberCheckedAt, repos, grant }) => {
    const link = linkOf({ installationId: id, baseId, repos, grant });
    return {
      id: link.installationId,
      account,
      suspended,
      checkedAt: link.repos === null ? checkedAt : memberCheckedAt,
      ...(link.repos && {
        member: { repos: link.repos.map((repo) => repo.name).toSorted(), lapsed: grant === null },
      }),
    };
  });
}

export async function unlink(db: Db, baseId: string, installationId: number): Promise<void> {
  await db.query(`delete from "github_links" where "installationId" = $1 and "baseId" = $2`, [
    installationId,
    baseId,
  ]);
}
