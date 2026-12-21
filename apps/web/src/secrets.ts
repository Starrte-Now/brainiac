import { ask, errorOf, jsonPost } from "./ask.ts";
import { jsonObject } from "./decode.ts";

export type Policy = "ask" | "allow" | "never";

export interface Secret {
  readonly name: string;
  readonly domain: string | null;
  readonly policy: Policy;
}

export const POLICIES: ReadonlyArray<{ readonly policy: Policy; readonly label: string }> = [
  { policy: "ask", label: "Ask for my passkey each time" },
  { policy: "allow", label: "Fill on its domain without asking" },
  { policy: "never", label: "Never fill" },
];

const isPolicy = (value: unknown): value is Policy => POLICIES.some(({ policy }) => policy === value);

const secretOf = (value: unknown): Secret | undefined =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  "domain" in value &&
  (typeof value.domain === "string" || value.domain === null) &&
  "policy" in value &&
  isPolicy(value.policy)
    ? { name: value.name, domain: value.domain, policy: value.policy }
    : undefined;

export async function listSecrets(): Promise<ReadonlyArray<Secret> | undefined> {
  const answer = await ask("/api/secrets", undefined, (body) => {
    const secrets = jsonObject(body)?.["secrets"];
    return Array.isArray(secrets) ? secrets.flatMap((secret: unknown) => secretOf(secret) ?? []) : undefined;
  });
  return answer.kind === "ok" ? answer.value : undefined;
}

export interface SecretInput {
  readonly name: string;
  readonly value?: string;
  readonly domain?: string | null;
  readonly policy?: Policy;
  readonly challenge?: string;
}

export type Saved = { readonly secret: Secret } | { readonly challenge: string } | { readonly error: string };

export async function saveSecret(input: SecretInput): Promise<Saved> {
  const answer = await ask("/api/secrets", jsonPost(input), (body) => secretOf(jsonObject(body)?.["secret"]));
  if (answer.kind === "offline") return { error: "You're offline, so nothing was saved." };
  if (answer.kind === "ok") return { secret: answer.value };
  if (answer.status === 409 && "challenge" in answer) return { challenge: answer.challenge };
  return { error: errorOf(answer, "That didn't save.") };
}

export async function forgetSecret(name: string): Promise<{ readonly error: string } | undefined> {
  const answer = await ask("/api/secrets", jsonPost({ name, forget: true }));
  if (answer.kind === "offline") return { error: "You're offline, so nothing was removed." };
  return answer.kind === "ok" ? undefined : { error: "That didn't work." };
}
