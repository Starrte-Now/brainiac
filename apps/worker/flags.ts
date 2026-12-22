/**
 * The Worker's compatibility flags, on every stage and in the local servers.
 *
 * - `global_fetch_strictly_public`: the Account Portal check (auth/identity.ts) fetches accounts.<domain>, a host in our
 *   own zone. Without the flag that fetch skips Cloudflare's front door, and the check has to see what a visitor sees,
 *   since a wrong answer there opens passkey sign-in.
 * - `disallow_eval_during_startup`: Cloudflare lets code be generated at startup, and ArkType then compiles every
 *   validator each time the Worker starts. That was about a quarter of a startup Cloudflare caps at 1 s of CPU
 *   (docs/internals/02_architecture.md). Refused, ArkType checks without compiling, for about a microsecond a request.
 */
export const WORKER_FLAGS = ["nodejs_compat", "global_fetch_strictly_public", "disallow_eval_during_startup"];
