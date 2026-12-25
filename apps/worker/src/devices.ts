import { refuseUpload, tokenBase, validSelection } from "@kipi/base";
import { type } from "arktype";

import { cliLoginDone, cliLoginInvalid, cliLoginPage } from "./auth/pages.ts";
import { ACTOR_HEADER } from "./base.ts";
import type { Env } from "./env.ts";
import { readUpload, refusal } from "./site.ts";
import { LaptopHealth } from "./usage.ts";

export type SignedIn = () => Promise<
  | {
      readonly userId: string;
      readonly baseId: string;
      readonly email: () => Promise<string | undefined>;
    }
  | undefined
>;

const PERSON_ACTOR = "human";

const refused = (status: number, text: string) => new Response(text, { status });

function recordOf(env: Pick<Env, "BASE">, baseId: string | undefined) {
  if (baseId === undefined) return undefined;
  try {
    return env.BASE.get(env.BASE.idFromString(baseId));
  } catch {
    return undefined;
  }
}

const bearer = (request: Request) => /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];

/**
 * A browser sends the session cookie with any request to this site, including one a page on another origin of
 * the same site makes (`usercontent.`): only this origin's own pages may act as the person.
 */
const sameOrigin = (request: Request) => request.headers.get("origin") === new URL(request.url).origin;

export async function openSync(
  request: Request,
  env: Pick<Env, "BASE">,
  signedIn: SignedIn,
): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
    return refused(426, "Expected a WebSocket");
  const token = bearer(request);
  let record;
  let actor;
  if (token !== undefined) {
    record = recordOf(env, tokenBase(token));
    const connection = await record?.authenticate(token);
    if (!connection) return refused(401, "Unauthorized");
    actor = `connection:${connection.id}`;
  } else {
    const person = await signedIn();
    if (person && !sameOrigin(request)) return refused(403, "Forbidden");
    // A tab opened by one person must not go on syncing into the record of another who signed in since.
    const meant = new URL(request.url).searchParams.get("user");
    if (person && meant !== null && meant !== person.userId) return refused(403, "Someone else is signed in");
    record = recordOf(env, person?.baseId);
    actor = PERSON_ACTOR;
  }
  if (!record) return refused(401, "Unauthorized");
  const headers = new Headers(request.headers);
  for (const name of [ACTOR_HEADER, "authorization", "cookie"]) headers.delete(name);
  headers.set(ACTOR_HEADER, actor);
  return record.fetch(request.url, { headers });
}

const portOf = (text: string | null) => {
  const port = Number(text);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : undefined;
};

export async function cliLogin(
  request: Request,
  env: Pick<Env, "BASE">,
  signedIn: SignedIn,
): Promise<Response> {
  const url = new URL(request.url);
  const post = request.method === "POST";
  if (!post && request.method !== "GET") return refused(405, "Method not allowed");
  if (post && !sameOrigin(request)) return refused(403, "Forbidden");
  const params = post ? new URLSearchParams(await request.text()) : url.searchParams;
  const port = portOf(params.get("port"));
  const state = params.get("state");
  const device =
    (params.get("device") ?? "").replaceAll(/[^\p{L}\p{N} ._'-]/gu, "").slice(0, 64) || "this computer";
  if (port === undefined || !state || !/^[\w-]{16,128}$/.test(state)) return cliLoginInvalid();
  const person = await signedIn();
  if (!person) {
    if (post) return refused(401, "Sign in first.");
    const signIn = new URL("/sign-in", url);
    signIn.searchParams.set("next", url.pathname + url.search);
    return Response.redirect(signIn.toString(), 303);
  }
  if (!post) return cliLoginPage({ user: person.userId, email: await person.email(), device, port, state });
  // The page named whose record the laptop gets. Another tab may have switched to someone else's since.
  const meant = params.get("user");
  if (meant !== null && meant !== person.userId)
    return refused(403, "Another account is open in this browser now. Run kipi login again.");
  const record = recordOf(env, person.baseId);
  if (!record) throw new Error(`The registry names a record that isn't one: ${person.baseId}`);
  let selection: unknown;
  try {
    selection = JSON.parse(params.get("selection") ?? "");
  } catch {
    return cliLoginInvalid();
  }
  if (!validSelection(selection)) return cliLoginInvalid();
  return cliLoginDone({ port, state, token: await record.login(selection ?? undefined) });
}

export async function cliLogout(request: Request, env: Pick<Env, "BASE">): Promise<Response> {
  if (request.method !== "POST") return refused(405, "Method not allowed");
  const token = bearer(request);
  const record = token === undefined ? undefined : recordOf(env, tokenBase(token));
  if (!token || !(await record?.logout(token))) return refused(401, "Unauthorized");
  return new Response(null, { status: 204 });
}

const FILE = /^\/cli\/files\/([0-9a-f]{64})(\/text)?$/;

/**
 * The files of a laptop's copy, for its CLI token alone: what it may keep, one file's bytes or text, and a file saved
 * in its folder. `?sensitive=1` says the device keeps sensitive notes, which only ever narrows what the record decides.
 */
export async function cliFiles(request: Request, env: Pick<Env, "BASE">): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const token = bearer(request);
  const record = token === undefined ? undefined : recordOf(env, tokenBase(token));
  const connection = token === undefined ? undefined : await record?.authenticate(token);
  if (!record || !connection) return refused(401, "Unauthorized");
  const keepsSensitive = searchParams.get("sensitive") === "1";
  const noUploads = refuseUpload({ actor: `connection:${connection.id}`, now: 0, connection }, undefined);
  if (request.method === "POST" && pathname === "/cli/files") {
    if (noUploads) return refusal(noUploads);
    const sent = await readUpload(request);
    if (sent instanceof Response) return sent;
    const saved = await record.saveLaptopFile(connection.id, sent.bytes, sent.input);
    return "id" in saved ? listing(saved) : refusal(saved);
  }
  if (request.method !== "GET") return refused(405, "Method not allowed");
  if (pathname === "/cli/files") {
    const files = await record.laptopFiles(connection.id, keepsSensitive);
    if ("status" in files) return refusal(files);
    return listing({ files, ...(noUploads && "reason" in noUploads && { refused: noUploads.reason }) });
  }
  const [, id, asText] = FILE.exec(pathname) ?? [];
  if (id !== undefined && asText !== undefined) {
    const text = await record.laptopFileText(connection.id, keepsSensitive, id);
    return text ? listing(text) : refused(404, "Not found");
  }
  const file = id === undefined ? null : await record.openLaptopFile(connection.id, keepsSensitive, id);
  if (!file) return refused(404, "Not found");
  return new Response(file.bytes, {
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": "attachment",
      "content-security-policy": "sandbox; default-src 'none'",
      "content-type": "application/octet-stream",
      "x-content-type-options": "nosniff",
      "x-file-sha256": file.sha256,
    },
  });
}

/** How sync is going on a laptop, from its daemon (usage.ts `LaptopHealth`). */
export async function cliHealth(request: Request, env: Pick<Env, "BASE">): Promise<Response> {
  if (request.method !== "POST") return refused(405, "Method not allowed");
  const token = bearer(request);
  const record = token === undefined ? undefined : recordOf(env, tokenBase(token));
  const connection = token === undefined ? undefined : await record?.authenticate(token);
  if (!record || !connection) return refused(401, "Unauthorized");
  const health = LaptopHealth(await request.json().catch(() => undefined));
  if (health instanceof type.errors) return refused(400, "Not a laptop's health");
  await record.laptopHealth(connection.id, health);
  return new Response(null, { status: 204 });
}

const listing = (body: object) => Response.json(body, { headers: { "cache-control": "no-store" } });
