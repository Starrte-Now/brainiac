import { fileTokenBase } from "@kipi/base";

import type { Env } from "./env.ts";

const USERCONTENT_HEADERS = {
  "cache-control": "private, no-store",
  // `sandbox` gives the document an opaque origin and no scripts, even when opened as its own tab.
  "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

const MIME = /^[a-z0-9][\w.+-]*\/[\w.+-]+$/;

const notFound = () => new Response("Not found", { status: 404, headers: USERCONTENT_HEADERS });

export const isUsercontent = (request: Request, env: Pick<Env, "USERCONTENT_ORIGIN">): boolean =>
  env.USERCONTENT_ORIGIN !== undefined && new URL(request.url).host === new URL(env.USERCONTENT_ORIGIN).host;

export async function serveUsercontent(request: Request, env: Pick<Env, "BASE">): Promise<Response> {
  const token = /^\/f\/([\w-]+)$/.exec(new URL(request.url).pathname)?.[1];
  if (request.method !== "GET" || token === undefined) return notFound();
  const baseId = fileTokenBase(token);
  let record;
  try {
    record = baseId === undefined ? undefined : env.BASE.get(env.BASE.idFromString(baseId));
  } catch {
    return notFound();
  }
  const opened = await record?.openFile(token);
  if (!opened) return notFound();
  const mime = opened.mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return new Response(opened.bytes, {
    headers: {
      ...USERCONTENT_HEADERS,
      "content-type": MIME.test(mime) ? mime : "application/octet-stream",
      "access-control-allow-origin": opened.origin,
      vary: "origin",
    },
  });
}
