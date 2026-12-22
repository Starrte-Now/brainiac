#!/usr/bin/env node
import * as S from "effect/Schema";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { request } from "node:https";
import { join } from "node:path";
import { parseArgs } from "node:util";

import pkg from "../package.json" with { type: "json" };
import { accountPortal, frontendApi, lookAtPortal } from "../apps/worker/src/auth/identity.ts";
import type { PortalState } from "../apps/worker/src/auth/identity.ts";
import { cloudflare, dopplerConfig, secret, workerName } from "./logs.ts";

const ROOT = join(import.meta.dirname, "..");

type CheckResult = true | { fix: string };

interface Check {
  name: string;
  run: () => CheckResult | Promise<CheckResult>;
  optional?: boolean;
}

const sh = (cmd: string, args: Array<string>) => spawnSync(cmd, args, { cwd: ROOT, encoding: "utf8" });
const major = (v: string) => Number(v.replace(/^v/, "").split(".")[0]);

export const checks: Array<Check> = [
  {
    name: "Node 26 or newer",
    run: () =>
      major(process.version) >= 26 || { fix: `Node ${process.version}; install Node 26 (mise use node@26).` },
  },
  {
    name: "Vite+ (vp)",
    run: () =>
      sh("vp", ["--version"]).status === 0 || { fix: "Install Vite+: curl -fsSL https://vite.plus | bash" },
  },
  {
    name: "Dependencies installed",
    run: () => existsSync(join(ROOT, "node_modules/.bin/vp")) || { fix: "Run `vp i` in the repo root." },
  },
  {
    name: "Git hooks installed",
    run: () => {
      const hooks = sh("git", ["config", "core.hooksPath"]).stdout.trim();
      return (
        hooks.includes(".vite-hooks") || { fix: "Run `vp config --no-agent` (or `vp i`, which runs it)." }
      );
    },
  },
  {
    name: "GitHub CLI signed in",
    optional: true,
    run: () =>
      sh("gh", ["auth", "token"]).status === 0 || { fix: "Run `gh auth login` to work with issues and PRs." },
  },
  {
    name: "Doppler set up for this folder",
    optional: true,
    run: () =>
      sh("doppler", ["configure", "get", "project", "--plain"]).stdout.trim() === "keepkipi" || {
        fix: "Run `doppler login --scope <this folder>` with the LaunchPad account, then `doppler setup --no-interactive`.",
      },
  },
  {
    name: "Reference repos synced",
    optional: true,
    run: () =>
      existsSync(join(ROOT, ".repos/effect")) || {
        fix: "Run `vp run repos:sync` so agents can read library source.",
      },
  },
  {
    name: "Pinned Alchemy version",
    run: () => {
      const version = pkg.devDependencies.alchemy;
      return (
        /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version) || {
          fix: `alchemy must be pinned to an exact version, not "${version}".`,
        }
      );
    },
  },
];

/** What keeps passkey sign-in shut, from what the portal answers and whether the stage has `CLERK_PORTAL_OFF`. It never
 * calls the sign-in route: a refusal there is a 503 the prod watch would file. */
export function portalResult(host: string, seen: PortalState, stated: boolean | undefined): CheckResult {
  if (seen === "off") return true;
  if (seen === "on")
    return {
      fix: `Clerk's Account Portal is on at ${host}, so passkey sign-in stays shut: disable it in Clerk's dashboard (infra/README.md).`,
    };
  if (seen === "unreachable") return { fix: `${host} didn't answer, so passkey sign-in is shut for now.` };
  if (stated) return true;
  return {
    fix:
      `Can't tell: a bot challenge hides ${host}, so passkey sign-in stays shut. Open https://${host}/sign-in in a browser. ` +
      `If it shows a sign-in form, disable the Account Portal in Clerk's dashboard. Once it answers 404, set CLERK_PORTAL_OFF=${host} in Doppler${stated === undefined ? ", unless it is set already" : ""}.`,
  };
}

const get = (url: string, init?: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });

export const stageChecks = (
  origin: string,
  prod: boolean,
  readLogs: () => Promise<void>,
  bindingNames: () => Promise<Array<string>>,
): Array<Check> => {
  const authScript = get(`${origin}/auth.js`).then(async (res) => ({
    status: res.status,
    js: await res.text(),
  }));
  return [
    {
      name: `Worker answers (${origin})`,
      run: async () =>
        (await get(`${origin}/health`)).ok || { fix: "The Worker isn't serving; check the deploy job." },
    },
    {
      name: "Web app served on a deep link",
      run: async () => {
        const res = await get(`${origin}/doctor/deep-link`, { headers: { accept: "text/html" } });
        return (
          (res.ok && (await res.text()).includes("<title>Kipi</title>")) || {
            fix: `A page answered ${res.status} without the web app's shell; check the web build in the deploy job.`,
          }
        );
      },
    },
    {
      name: "Plain HTTP redirects to HTTPS",
      run: async () => {
        const res = await get(`${origin.replace("https:", "http:")}/sign-in`, { redirect: "manual" });
        const to = res.headers.get("location") ?? "";
        return (
          (res.status >= 300 && res.status < 400 && to.startsWith("https:")) || {
            fix: `http:// answered ${res.status}${to ? ` to ${to}` : ""}; it must redirect to https.`,
          }
        );
      },
    },
    {
      name: "Database reachable through Hyperdrive",
      run: async () =>
        (await get(`${origin}/health/db`)).ok || {
          fix: "/health/db failed: check the Neon branch and Hyperdrive (`vp run logs --stage <stage>`).",
        },
    },
    {
      name: "No record waiting on the previous vault key",
      optional: true,
      run: async () => {
        const res = await get(`${origin}/health/vault`);
        if (!res.ok) return { fix: `/health/vault answered ${res.status}.` };
        const vault = S.decodeUnknownSync(
          S.Struct({ rotating: S.Boolean, waiting: S.optionalKey(S.Finite) }),
        )(await res.json());
        return (
          !vault.rotating ||
          vault.waiting === 0 || {
            fix:
              `A vault key rotation is running and ${vault.waiting} records haven't rewrapped yet; keep ` +
              "VAULT_KEY_PREVIOUS set until this passes (infra/README.md#rotating-the-vault-key).",
          }
        );
      },
    },
    {
      name: prod ? "Sign-in runs on a production Clerk instance" : "Sign-in runs on Clerk",
      optional: !prod,
      run: async () => {
        const { status, js } = await authScript;
        if (status !== 200) return { fix: `/auth.js answered ${status}.` };
        const key = /"(pk_(?:live|test)_[^"]+)"/.exec(js)?.[1];
        if (!key)
          return {
            fix: "CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY aren't set for this stage (infra/README.md).",
          };
        return (
          key.startsWith("pk_live_") === prod || {
            fix: `This stage has a ${prod ? "development" : "production"} Clerk key; ${prod ? "prod needs prd's" : "only prod may use prd's"} (infra/README.md).`,
          }
        );
      },
    },
    {
      name: "Passkey sign-in is open",
      optional: true,
      run: async () => {
        const key = /"(pk_(?:live|test)_[^"]+)"/.exec((await authScript).js)?.[1];
        const portal = key && accountPortal(frontendApi(key));
        if (!portal) return { fix: "No Account Portal is known for this stage's Clerk key." };
        const seen = await lookAtPortal(portal);
        const stated =
          seen === "challenged"
            ? await bindingNames().then(
                (names) => names.includes("CLERK_PORTAL_OFF"),
                () => undefined,
              )
            : undefined;
        return portalResult(new URL(portal).host, seen, stated);
      },
    },
    {
      name: "/mcp sends a client without a token to sign in",
      run: async () => {
        const res = await get(`${origin}/mcp`, { method: "POST" });
        const challenge = res.headers.get("www-authenticate") ?? "";
        return (
          (res.status === 401 &&
            challenge.includes(`${origin}/.well-known/oauth-protected-resource/mcp`)) || {
            fix: `Expected 401 naming the resource metadata, got ${res.status} "${challenge}".`,
          }
        );
      },
    },
    {
      name: "OAuth metadata for MCP clients",
      optional: !prod,
      run: async () => {
        const res = await get(`${origin}/.well-known/oauth-protected-resource/mcp`);
        if (!res.ok)
          return { fix: `No protected-resource metadata (${res.status}): is Clerk set up for this stage?` };
        const [issuer] =
          S.decodeUnknownSync(S.Struct({ authorization_servers: S.optionalKey(S.Array(S.String)) }))(
            await res.json(),
          ).authorization_servers ?? [];
        if (!issuer) return { fix: "The metadata names no authorization server." };
        const server = await get(`${issuer}/.well-known/oauth-authorization-server`);
        const metadata = server.ok
          ? S.decodeUnknownSync(
              S.Struct({ client_id_metadata_document_supported: S.optionalKey(S.Boolean) }),
            )(await server.json())
          : undefined;
        return (
          metadata?.client_id_metadata_document_supported === true || {
            fix:
              "Clerk doesn't publish support for client ID metadata documents, so MCP clients can't connect: turn on " +
              "OAuth applications, Settings, Publish CIMD support in the Clerk dashboard (infra/README.md).",
          }
        );
      },
    },
    ...(prod
      ? [
          {
            name: "No dev sign-in on prod",
            run: async () =>
              !(await bindingNames()).includes("DEV_SIGN_IN_TOKEN") || {
                fix: "The prod Worker has DEV_SIGN_IN_TOKEN bound; remove it from Doppler prd and redeploy.",
              },
          },
        ]
      : []),
    {
      name: "Stored logs readable (vp run logs)",
      optional: true,
      run: () => readLogs().then(() => true as const),
    },
  ];
};

export const standalone = {
  port: Number(process.env.KIPI_PORT ?? 1341),
  token: "standalone-dev-sign-in",
};

export async function stageOrigin(stage: string) {
  if (stage === "local") return `http://localhost:${process.env.KIPI_PORT ?? 1337}`;
  if (stage === "standalone") return `http://localhost:${standalone.port}`;
  const config = dopplerConfig(stage);
  const accountId = secret("CLOUDFLARE_ACCOUNT_ID", config);
  if (!accountId) throw new Error(`Couldn't read Doppler config ${config}; run \`vp run doctor\` first.`);
  const domain = stage === "prod" ? secret("DOMAIN", config) : undefined;
  if (domain) return `https://${domain}`;
  const token = secret("CLOUDFLARE_API_TOKEN", config) ?? "";
  const { subdomain } = S.decodeUnknownSync(S.Struct({ subdomain: S.String }))(
    await cloudflare(`/accounts/${accountId}/workers/subdomain`, token),
  );
  return `https://${workerName(stage)}.${subdomain}.workers.dev`;
}

/** One answer over a connection of its own: a kept-alive one stays on the same Cloudflare server. */
const healthy = (origin: string) =>
  new Promise<boolean>((resolve) => {
    const asked = request(`${origin}/health`, { agent: false, timeout: 5_000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    asked.on("timeout", () => asked.destroy());
    asked.on("error", () => resolve(false));
    asked.end();
  });

const sleep = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms));

/** Waits until a stage answers every time, not just once. For about 15 seconds after a Worker's first deploy, some of
 * Cloudflare's servers don't know it yet and answer a 404 of their own, one request in twenty. A page that loads then
 * can lose a script or its session and come up blank (#335). */
export async function waitForWorker(
  origin: string,
  { ask = healthy, burst = 16, clean = 20, tries = 240, everyMs = 250 } = {},
): Promise<boolean> {
  let streak = 0;
  for (let attempt = 0; attempt < tries; attempt++) {
    const answers = await Promise.all(Array.from({ length: burst }, () => ask(origin)));
    streak = answers.every(Boolean) ? streak + 1 : 0;
    if (streak === clean) return true;
    await sleep(everyMs);
  }
  return false;
}

const NOT_STANDALONE = new Set(["Plain HTTP redirects to HTTPS", "Stored logs readable (vp run logs)"]);
const noCloudflare = () => Promise.reject(new Error("a standalone server has no Cloudflare account"));

export async function stageCheckList(stage: string): Promise<Array<Check>> {
  if (stage === "standalone") {
    return stageChecks(await stageOrigin(stage), false, noCloudflare, noCloudflare).filter(
      (check) => !NOT_STANDALONE.has(check.name),
    );
  }
  const config = dopplerConfig(stage);
  const accountId = secret("CLOUDFLARE_ACCOUNT_ID", config);
  if (!accountId) throw new Error(`Couldn't read Doppler config ${config}; run \`vp run doctor\` first.`);
  const logsToken = secret("CLOUDFLARE_LOGS_TOKEN", config) ?? secret("CLOUDFLARE_API_TOKEN", config) ?? "";
  const readLogs = async () => {
    await cloudflare(`/accounts/${accountId}/workers/observability/telemetry/query`, logsToken, {
      method: "POST",
      body: JSON.stringify({
        queryId: "kipi-doctor",
        view: "events",
        timeframe: { from: Date.now() - 60_000, to: Date.now() },
        limit: 1,
        parameters: {
          filters: [
            { key: "$workers.scriptName", operation: "eq", type: "string", value: workerName(stage) },
          ],
        },
      }),
    });
  };
  const origin = await stageOrigin(stage);
  await waitForWorker(origin);
  const bindingNames = async () => {
    const token = secret("CLOUDFLARE_API_TOKEN", config) ?? "";
    const settings = S.decodeUnknownSync(S.Struct({ bindings: S.Array(S.Struct({ name: S.String })) }))(
      await cloudflare(`/accounts/${accountId}/workers/scripts/${workerName(stage)}/settings`, token),
    );
    return settings.bindings.map((b) => b.name);
  };
  return stageChecks(origin, stage === "prod", readLogs, bindingNames);
}

export async function runChecks(list: Array<Check>) {
  const results: Array<{ check: Check; result: CheckResult }> = [];
  for (const check of list) {
    const result = await Promise.resolve()
      .then(check.run)
      .catch((error: unknown) => ({ fix: error instanceof Error ? error.message : String(error) }));
    results.push({ check, result });
  }
  return results;
}

async function main() {
  const { values } = parseArgs({ options: { stage: { type: "string" } } });
  let failed = 0;
  for (const { check, result } of await runChecks(
    values.stage ? await stageCheckList(values.stage) : checks,
  )) {
    const ok = result === true;
    if (!ok && !check.optional) failed++;
    console.log(
      `${ok ? "ok  " : check.optional ? "warn" : "FAIL"}  ${check.name}${ok ? "" : `\n      ${result.fix}`}`,
    );
  }
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
