import { grantHash, isLevel } from "@kipi/base";
import type { Answer, GrantPlan, NoteClass, Signature } from "@kipi/base";
import { jwtVerify, SignJWT } from "jose";

import { ACTION_LENGTH, devUserId } from "./auth/identity.ts";
import type { Who } from "./auth/identity.ts";
import { landing } from "./auth/pages.ts";
import { DEV_CLIENT } from "./mcp/resource.ts";

export const FIXTURE_STUDENT = { email: "nadia.karim@example.edu", name: "Nadia Karim" };

export interface SeedNote {
  readonly path: string;
  readonly raw: string;
  readonly class: NoteClass;
}

export interface DevRecord {
  waitForIndex(id: string, rev: number): Promise<"indexed" | "changed" | "failed" | "timeout">;
  indexState(id: string): Promise<object>;
  seedIfEmpty(
    mutations: ReadonlyArray<{ readonly op: "create" } & SeedNote>,
    caller: { readonly actor: string },
  ): Promise<{ readonly status: string; readonly notes?: unknown }>;
  tool(via: { readonly oauthClientId: string }, name: string, args: unknown): Promise<Answer | void>;
  activity(): Promise<
    ReadonlyArray<{
      readonly connection: Grants &
        Pick<GrantPlan, "rev" | "directReads"> & {
          readonly id: string;
          readonly oauthClientId: string | null;
        };
    }>
  >;
  grant(
    plan: GrantPlan,
    signed: { readonly challenge: string; readonly signature: Signature },
  ): Promise<{ readonly connection: Grants } | { readonly error: string }>;
}

type Grants = Pick<GrantPlan, "level" | "sensitive" | "holdDays" | "companies">;

async function grant(record: DevRecord, query: URLSearchParams): Promise<Grants | Response> {
  const level = query.get("level");
  const hold = query.get("hold");
  if (level !== null && !isLevel(level))
    return Response.json({ error: "level is read, propose or write" }, { status: 400 });
  if (hold !== null && !/^\d{1,2}$/.test(hold))
    return Response.json({ error: "hold is a whole number of days" }, { status: 400 });
  await record.tool({ oauthClientId: DEV_CLIENT }, "describe", {});
  const connection = (await record.activity()).find(
    (a) => a.connection.oauthClientId === DEV_CLIENT,
  )?.connection;
  if (!connection) throw new Error("The dev token's connection didn't connect.");
  const plan: GrantPlan = {
    connectionId: connection.id,
    rev: connection.rev,
    level: level ?? connection.level,
    directReads: connection.directReads ?? false,
    sensitive: query.get("sensitive") === "1" || connection.sensitive,
    holdDays: hold === null ? connection.holdDays : Number(hold),
    ...(query.get("companies") === "1" && { companies: true }),
  };
  const granted = await record.grant(plan, {
    challenge: grantHash(plan),
    signature: { credentialId: "dev", counter: 0, assertion: JSON.stringify({ dev: "grant" }) },
  });
  if ("error" in granted) return Response.json(granted, { status: 409 });
  const { level: has, sensitive, holdDays, companies = false } = granted.connection;
  return { level: has, sensitive, holdDays, ...(companies && { companies }) };
}

const PERSON = { actor: "human" } as const;

const MAX_SEED_NOTES = 200;

function seedNotes(body: unknown): Array<SeedNote> | undefined {
  if (!body || typeof body !== "object" || !("notes" in body) || !Array.isArray(body.notes)) return undefined;
  if (body.notes.length > MAX_SEED_NOTES) return undefined;
  const notes: Array<SeedNote> = [];
  const entries: ReadonlyArray<unknown> = body.notes;
  for (const note of entries) {
    if (!note || typeof note !== "object" || !("path" in note) || !("raw" in note) || !("class" in note))
      return undefined;
    const { path, raw, class: cls } = note;
    if (typeof path !== "string" || typeof raw !== "string") return undefined;
    if (cls !== "normal" && cls !== "sensitive") return undefined;
    notes.push({ path, raw, class: cls });
  }
  return notes;
}

export interface Seeded {
  readonly seeded: number;
  readonly existing: number;
}

async function seed(record: DevRecord, notes: ReadonlyArray<SeedNote>): Promise<Response> {
  const result = await record.seedIfEmpty(
    notes.map((note) => ({ op: "create", ...note })),
    PERSON,
  );
  if (result.status === "applied")
    return Response.json({ seeded: notes.length, existing: 0 } satisfies Seeded);
  if (result.status === "notEmpty" && typeof result.notes === "number")
    return Response.json({ seeded: 0, existing: result.notes } satisfies Seeded);
  return Response.json({ error: "the record refused the seed", result }, { status: 422 });
}

const notFound = () => new Response("Not found", { status: 404 });

const digest = async (text: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

async function constantTimeMatches(given: string, expected: string) {
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  return a.reduce((diff, byte, i) => diff | (byte ^ (b[i] ?? 0)), 0) === 0;
}

export const TAG_MAX = 40;

export const fixtureEmail = (tag: string | null) => {
  if (!tag) return FIXTURE_STUDENT.email;
  if (tag.length > TAG_MAX || !/^[a-z0-9-]+$/i.test(tag)) return undefined;
  const [local, domain] = FIXTURE_STUDENT.email.split("@");
  return `${local}+${tag}@${domain}`;
};

const encoder = new TextEncoder();

async function mcpToken(devToken: string, tag: string | null, email: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(devToken),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`mcp:${email}`)));
  return `brd_${tag ? `${tag}_` : ""}${Array.from(mac, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export async function mcpTokenUser(given: string, devToken: string): Promise<string | undefined> {
  const found = /^brd_(?:(.+)_)?[0-9a-f]{64}$/.exec(given);
  if (!found) return undefined;
  const tag = found[1] ?? null;
  const email = fixtureEmail(tag);
  return email && (await constantTimeMatches(given, await mcpToken(devToken, tag, email)))
    ? devUserId(email)
    : undefined;
}

/** The dev session's cookie. Not Clerk's `__session`, which Clerk's script rewrites on every page it runs on. */
const COOKIE = "kipi_dev";
const SESSION_SECONDS = 7 * 24 * 60 * 60;

const cookieOf = (request: Request) =>
  new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(request.headers.get("cookie") ?? "")?.[1];

async function sessionCookie(devToken: string, request: Request, userId: string, passkeyAt?: number) {
  const session = await new SignJWT({ ...(passkeyAt !== undefined && { passkeyAt }) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime(`${SESSION_SECONDS}s`)
    .sign(encoder.encode(devToken));
  const secure = new URL(request.url).protocol === "https:" ? ["Secure"] : [];
  return [
    `${COOKIE}=${session}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...secure,
    `Max-Age=${SESSION_SECONDS}`,
  ].join("; ");
}

export async function devSession(request: Request, devToken: string): Promise<Who | undefined> {
  const session = cookieOf(request);
  if (!session) return undefined;
  try {
    const { payload } = await jwtVerify(session, encoder.encode(devToken), { algorithms: ["HS256"] });
    if (!payload.sub || !payload.jti) return undefined;
    const passkeyAt: unknown = payload["passkeyAt"];
    return {
      userId: payload.sub,
      sessionId: payload.jti,
      ...(typeof passkeyAt === "number" && { passkeyAt }),
    };
  } catch {
    return undefined;
  }
}

const SIGN_IN_PAGE = `<!doctype html><meta charset="utf-8"><title>Dev sign-in · Kipi</title><p id="status">Signing in…</p>
<script>
const token = new URLSearchParams(location.hash.slice(1)).get("token") ?? "";
history.replaceState(null, "", location.pathname + location.search);
fetch(location.href, { method: "POST", headers: { authorization: "Bearer " + token } })
  .then((res) => (res.ok ? res.json() : Promise.reject(new Error("dev sign-in answered " + res.status))))
  .then((body) => location.replace(body.location))
  .catch((error) => { document.getElementById("status").textContent = error.message; });
</script>`;

type DevRoute =
  | { method: "non-POST"; auth: "public"; handler: "page" }
  | { method: "POST"; auth: "session"; handler: "passkey" | "signOut" }
  | { method: "POST"; auth: "token"; handler: "signIn" | "mint" | "seed" | "index" };

const ROUTES = [
  { path: "/dev/sign-in", method: "non-POST", auth: "public", handler: "page" },
  { path: "/dev/sign-in", method: "POST", auth: "token", handler: "signIn" },
  { path: "/dev/passkey", method: "POST", auth: "session", handler: "passkey" },
  { path: "/dev/sign-out", method: "POST", auth: "session", handler: "signOut" },
  { path: "/dev/token", method: "POST", auth: "token", handler: "mint" },
  { path: "/dev/seed", method: "POST", auth: "token", handler: "seed" },
  { path: "/dev/wait-for-index", method: "POST", auth: "token", handler: "index" },
] satisfies Array<DevRoute & { path: string }>;

export async function serveDev(
  request: Request,
  token: string,
  recordOf: (userId: string) => Promise<DevRecord | undefined>,
  standIn: (action: string) => Promise<boolean>,
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method === "POST" ? "POST" : "non-POST";
  const route = ROUTES.find((r) => r.path === url.pathname && r.method === method);
  if (!route) return notFound();
  if (route.auth === "public") {
    return new Response(SIGN_IN_PAGE, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "frame-ancestors 'none'",
      },
    });
  }
  if (route.auth === "session") {
    const who = await devSession(request, token);
    if (!who || request.headers.get("origin") !== url.origin) return notFound();
    const body: unknown = await request.json().catch(() => null);
    const action = body && typeof body === "object" && "action" in body ? body.action : undefined;
    if (route.handler === "passkey" && action !== undefined) {
      if (typeof action !== "string" || !action || action.length > ACTION_LENGTH)
        return Response.json({ error: "action names one change" }, { status: 400 });
      return (await standIn(action)) ? new Response(null, { status: 204 }) : notFound();
    }
    const cookie =
      route.handler === "passkey"
        ? await sessionCookie(token, request, who.userId, Date.now())
        : `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
    return new Response(null, { status: 204, headers: { "set-cookie": cookie } });
  }
  const given = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  const tag = url.searchParams.get("as");
  const email = fixtureEmail(tag);
  if (!given || !email || !(await constantTimeMatches(given, token))) return notFound();
  const userId = devUserId(email);

  if (route.handler === "index") {
    const body: unknown = await request.json().catch(() => null);
    if (
      !body ||
      typeof body !== "object" ||
      !("id" in body) ||
      typeof body.id !== "string" ||
      !body.id ||
      !("rev" in body) ||
      typeof body.rev !== "number" ||
      !Number.isSafeInteger(body.rev) ||
      body.rev < 1
    )
      return Response.json({ error: "expected { id, rev }" }, { status: 400 });
    const record = await recordOf(userId);
    if (!record) return Response.json({ error: "this account's record was deleted" }, { status: 410 });
    const status = await record.waitForIndex(body.id, body.rev);
    return Response.json(
      { status, ...(status === "timeout" && (await record.indexState(body.id))) },
      { status: status === "indexed" ? 200 : status === "timeout" ? 504 : 409 },
    );
  }

  if (route.handler === "seed") {
    const notes = seedNotes(await request.json().catch(() => undefined));
    if (!notes)
      return Response.json({ error: "expected { notes: [{ path, raw, class }] }" }, { status: 400 });
    const record = await recordOf(userId);
    if (!record) return Response.json({ error: "this account's record was deleted" }, { status: 410 });
    return seed(record, notes);
  }

  if (route.handler === "mint") {
    let connection: Grants | undefined;
    if (["level", "sensitive", "hold", "companies"].some((name) => url.searchParams.has(name))) {
      const record = await recordOf(userId);
      if (!record) return Response.json({ error: "this account's record was deleted" }, { status: 410 });
      const granted = await grant(record, url.searchParams);
      if (granted instanceof Response) return granted;
      connection = granted;
    }
    return Response.json({
      access_token: await mcpToken(token, tag, email),
      token_type: "Bearer",
      resource: `${url.origin}/mcp`,
      ...(connection && { connection }),
    });
  }

  return Response.json(
    { location: landing(url.searchParams.get("next"), url.origin) },
    { headers: { "set-cookie": await sessionCookie(token, request, userId) } },
  );
}
