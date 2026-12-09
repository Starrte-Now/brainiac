#!/usr/bin/env node
// Signs people and agents in to a dev stage as the fictional fixture student, like T3 Code's `t3 auth pairing
// create` and `t3 auth session issue` (apps/worker/src/dev.ts serves the other end):
//   vp run dev:sign-in --stage pr-12 [--as <tag>] [--next /path]   a link that signs a browser in; open it once
//   vp run dev:token --stage pr-12 [--as <tag>]                     that account's static token for /mcp
//     [--level read|propose|write] [--sensitive] [--hold <days>]    and what its connection may do, which for a
//                                                                   real person takes a passkey
//   vp run dev:token --stage pr-12 [--as <tag>] --cli               a laptop token for that account, as `brainiac
//                                                                   login` gets one: BRAINIAC_TOKEN for the CLI
// Both first fill a new account's empty record with the fixture student's notes (fixtures/nadia), so whoever
// signs in tests against a real record, not an empty one; `--empty` skips that. `--stage local` is `vp run dev`,
// `--stage standalone` is `vp run dev:standalone` (no Doppler: its token is fixed).
// `--as` picks a separate fixture account (nadia.karim+<tag>@example.edu). Prod has no dev sign-in, so this
// refuses it.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { Seeded } from "../apps/worker/src/dev.ts";
import { stageOrigin, standalone } from "./doctor.ts";
import { secret } from "./logs.ts";

/** The dev sign-in link for a stage, token included. Treat it like a password. */
export async function signInLink(
  stage: string,
  opts: { as?: string | undefined; next?: string | undefined } = {},
) {
  if (stage === "prod") throw new Error("Prod has no dev sign-in. Sign in the normal way.");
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

const FIXTURES = join(import.meta.dirname, "../fixtures/nadia");

/**
 * The fixture student's notes as /dev/seed takes them: test scores sensitive, as in the evals' world
 * (evals/shared/world.ts). A `verified:` mark is left out, since verifying takes the person's own passkey; the note
 * arrives unverified, and whoever tests can verify it on the site.
 */
export function fixtureNotes() {
  return readdirSync(FIXTURES, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".md"))
    .toSorted()
    .map((path) => ({
      path,
      raw: readFileSync(join(FIXTURES, path), "utf8").replace(/^verified:.*\n/m, ""),
      class: path.startsWith("facts/tests/") ? ("sensitive" as const) : ("normal" as const),
    }));
}

/**
 * Fills the fixture account's record on `origin` (the `as` one, if given) with fixtureNotes(), all or none, if it
 * is empty. Throws with the record's reason when it refuses the seed.
 */
export async function seed(origin: string, token: string, as: string | undefined): Promise<Seeded> {
  const res = await fetch(`${origin}/dev/seed${as ? `?as=${encodeURIComponent(as)}` : ""}`, {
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

/**
 * A laptop token (`brn_`) for the fixture account, for what takes no dev token: the sync socket behind `brainiac
 * daemon run`, and `brainiac mcp serve`. It is what `brainiac login` gets, with the dev session confirming in the
 * page's place, so each call makes a new CLI connection, at the floor like any other.
 */
export async function cliToken(origin: string, token: string, as: string | undefined) {
  const signIn = await fetch(`${origin}/dev/sign-in${as ? `?as=${encodeURIComponent(as)}` : ""}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  const cookie = signIn.headers.get("set-cookie")?.split(";")[0];
  if (!signIn.ok || !cookie) throw new Error(`/dev/sign-in answered ${signIn.status}.`);
  // The answer is the page that hands the token to the terminal's loopback port; nothing opens it, so no port is used.
  const res = await fetch(`${origin}/cli/login`, {
    method: "POST",
    headers: { cookie, origin },
    body: new URLSearchParams({
      port: "49152",
      state: randomBytes(24).toString("base64url"),
      device: "dev token",
    }),
  });
  const found = /brn_[\w.-]+/.exec(await res.text())?.[0];
  if (!res.ok || !found) throw new Error(`/cli/login answered ${res.status} with no token.`);
  return found;
}

/**
 * The static `/mcp` token of the fixture account (the `as` one, if given), from /dev/token (dev.ts), which makes the
 * account on that stage if it is new there.
 */
export async function mcpToken(
  origin: string,
  token: string,
  as: string | undefined,
  grants: { level?: string | undefined; sensitive?: boolean | undefined; hold?: string | undefined } = {},
) {
  const query = new URLSearchParams({
    ...(as && { as }),
    ...(grants.level && { level: grants.level }),
    ...(grants.sensitive && { sensitive: "1" }),
    ...(grants.hold && { hold: grants.hold }),
  });
  const res = await fetch(`${origin}/dev/token?${String(query)}`, {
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
