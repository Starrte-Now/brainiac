#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";

import type { Seeded } from "../apps/worker/src/dev.ts";
import { stageOrigin, standalone } from "./doctor.ts";
import { secret } from "./logs.ts";

/** Whatever its case: a hostname has none, so PROD would reach the same Worker. */
export function refuseProd(stage: string): void {
  if (stage.toLowerCase() === "prod") throw new Error("Prod has no dev sign-in. Sign in the normal way.");
}

export async function signInLink(
  stage: string,
  opts: { as?: string | undefined; next?: string | undefined } = {},
) {
  refuseProd(stage);
  const token = stage === "standalone" ? standalone.token : secret("DEV_SIGN_IN_TOKEN", "dev");
  if (!token) throw new Error("DEV_SIGN_IN_TOKEN isn't in Doppler dev; see infra/README.md.");
  const origin = await stageOrigin(stage);
  const query = new URLSearchParams({
    ...(opts.as && { as: opts.as }),
    ...(opts.next && { next: opts.next }),
  });
  // The token goes in the fragment, which the browser never sends: the page posts it in a header (dev.ts).
  return {
    origin,
    token,
    url: `${origin}/dev/sign-in?${String(query)}#${String(new URLSearchParams({ token }))}`,
  };
}

/** `fetch`, or one that a caller limits or watches. */
export type Send = (url: string, init: RequestInit) => Promise<Response>;

const FIXTURES = join(import.meta.dirname, "../fixtures/nadia");

export function fixtureNotes() {
  return readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .map((path) => path.replaceAll(sep, "/"))
    .toSorted()
    .map((path) => ({
      path,
      // Git gives Windows its own line endings.
      raw: readFileSync(join(FIXTURES, path), "utf8")
        .replaceAll("\r\n", "\n")
        .replace(/^verified:.*\n/m, ""),
      class: path.startsWith("facts/tests/") ? ("sensitive" as const) : ("normal" as const),
    }));
}

export async function seed(
  origin: string,
  token: string,
  as: string | undefined,
  send: Send = fetch,
): Promise<Seeded> {
  const res = await send(`${origin}/dev/seed${as ? `?as=${encodeURIComponent(as)}` : ""}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ notes: fixtureNotes() }),
  });
  const body: unknown = await res.json().catch(() => undefined);
  if (res.status === 404)
    throw new Error("/dev/seed answered 404: this stage runs code from before seeding.");
  if (!res.ok) throw new Error(`/dev/seed answered ${res.status}: ${JSON.stringify(body)}`);
  if (
    !body ||
    typeof body !== "object" ||
    !("seeded" in body && "existing" in body) ||
    typeof body.seeded !== "number" ||
    typeof body.existing !== "number"
  )
    throw new Error(`/dev/seed answered ${JSON.stringify(body)}, not a seed result.`);
  return { seeded: body.seeded, existing: body.existing };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      stage: { type: "string" },
      as: { type: "string" },
      next: { type: "string" },
      empty: { type: "boolean" },
      level: { type: "string" },
      sensitive: { type: "boolean" },
      hold: { type: "string" },
      companies: { type: "boolean" },
      cli: { type: "boolean" },
    },
  });
  const [command] = positionals;
  if (!values.stage || (command !== "sign-in" && command !== "token")) {
    throw new Error(
      "Usage: vp run dev:sign-in --stage <stage|local|standalone> [--as tag] [--next /path] [--empty], or dev:token.",
    );
  }
  const { origin, token, url } = await signInLink(values.stage, values);
  if (!values.empty) {
    const seeded = await seed(origin, token, values.as);
    if (seeded.existing > 0)
      console.error(`The record already holds ${seeded.existing} notes; left as it is.`);
    else console.error(`Seeded ${seeded.seeded} fixture notes.`);
  }
  if (command === "sign-in") {
    console.log(url);
    return;
  }
  if (values.cli) {
    console.log(
      JSON.stringify({ access_token: await cliToken(origin, token, values.as), server: origin }, null, 2),
    );
    return;
  }
  console.log(JSON.stringify(await mcpToken(origin, token, values.as, values), null, 2));
}

export async function cliToken(origin: string, token: string, as: string | undefined, send: Send = fetch) {
  const signIn = await send(`${origin}/dev/sign-in${as ? `?as=${encodeURIComponent(as)}` : ""}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const cookie = signIn.headers.get("set-cookie")?.split(";")[0];
  if (!signIn.ok || !cookie) throw new Error(`/dev/sign-in answered ${signIn.status}.`);
  const res = await send(`${origin}/cli/login`, {
    method: "POST",
    headers: { cookie, origin },
    body: new URLSearchParams({
      port: "49152",
      state: randomBytes(24).toString("base64url"),
      device: "dev token",
      // The whole record: a laptop's first selection is chosen on this page, and null chooses all of it.
      selection: "null",
    }),
  });
  const found = /brn_[\w.-]+/.exec(await res.text())?.[0];
  if (!res.ok || !found) throw new Error(`/cli/login answered ${res.status} with no token.`);
  return found;
}

export async function mcpToken(
  origin: string,
  token: string,
  as: string | undefined,
  grants: {
    level?: string | undefined;
    sensitive?: boolean | undefined;
    hold?: string | undefined;
    companies?: boolean | undefined;
  } = {},
  send: Send = fetch,
) {
  const query = new URLSearchParams({
    ...(as && { as }),
    ...(grants.level && { level: grants.level }),
    ...(grants.sensitive && { sensitive: "1" }),
    ...(grants.hold && { hold: grants.hold }),
    ...(grants.companies && { companies: "1" }),
  });
  const res = await send(`${origin}/dev/token?${String(query)}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  if (res.status === 400 || res.status === 409)
    throw new Error(
      `/dev/token refused the grants: ${JSON.stringify(await res.json().catch(() => undefined))}`,
    );
  if (!res.ok)
    throw new Error(`/dev/token answered ${res.status}. Is the stage deployed with DEV_SIGN_IN_TOKEN?`);
  const body: unknown = await res.json();
  if (!body || typeof body !== "object" || !("access_token" in body) || typeof body.access_token !== "string")
    throw new Error("/dev/token answered no access token.");
  return { ...body, access_token: body.access_token };
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
