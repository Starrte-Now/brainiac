import { createHash, createHmac } from "node:crypto";

import { pageHost, placement, savedDomain, ulid } from "@kipi/core";
import type { Placement } from "@kipi/core";

import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import { recordAudit } from "./audit.ts";
import { getConnection } from "./connections.ts";
import type { Context, Forbidden } from "./mutate.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";
import { seal, unseal } from "./vault.ts";

export type Policy = "ask" | "allow" | "never";
const POLICIES: ReadonlySet<string> = new Set<Policy>(["ask", "allow", "never"]);
const isPolicy = (value: string): value is Policy => POLICIES.has(value);

const NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const MAX_VALUE = 4096;
export const FILL_MS = 15 * 60_000;
const MAX_FIELDS = 50;

interface SecretRow {
  readonly name: string;
  readonly ciphertext: string;
  readonly policy: Policy;
  readonly domain: string | null;
  /** The proposal whose note brought it in, until the person accepts it. */
  readonly proposalId: string | null;
}

export interface SecretView {
  readonly name: string;
  readonly domain: string | null;
  readonly policy: Policy;
}

const getSecret = (sql: Sql, name: string): SecretRow | undefined =>
  sql.all<SecretRow>(
    "SELECT name, ciphertext, policy, domain, proposalId FROM secrets WHERE name = ?",
    name,
  )[0];

const view = ({ name, domain, policy }: SecretRow): SecretView => ({ name, domain, policy });

const ONLY_YOU: Forbidden = { status: "forbidden", reason: "Only you can see or change your secrets." };

export function listSecrets(sql: Sql, ctx: Context): Array<SecretView> | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  return sql
    .all<SecretRow>("SELECT name, ciphertext, policy, domain, proposalId FROM secrets ORDER BY name")
    .map(view);
}

const hash = (plan: unknown) => createHash("sha256").update(canonical(plan)).digest("base64url");

const secretPlan = (name: string, domain: string | null, value: string, save: number) => ({
  secret: { name, domain, policy: "allow", value, save },
});

const valueOf = (key: Uint8Array, name: string, value: string | undefined, kept: SecretRow | undefined) =>
  value === undefined
    ? hash(kept?.ciphertext ?? null)
    : createHmac("sha256", key).update(`secret:${name}\n${value}`).digest("base64url");

const saves = (sql: Sql): number =>
  Number(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'secretSaves'")[0]?.value ?? 0);

export interface SecretInput {
  readonly name: string;
  readonly value?: string;
  readonly domain?: string | null;
  readonly policy?: string;
}

export type SavedSecret =
  | { readonly secret: SecretView }
  | { readonly status: "needsApproval"; readonly challenge: string }
  | Forbidden
  | { readonly error: string };

export function saveSecret(
  sql: Sql,
  key: Uint8Array,
  input: SecretInput,
  ctx: Context,
  signed?: { readonly challenge: string; readonly signature: Signature },
): SavedSecret {
  if (ctx.connection !== undefined) return ONLY_YOU;
  if (!NAME.test(input.name))
    return { error: `A secret's name looks like portal.tum (was "${input.name}").` };
  if (input.policy !== undefined && !isPolicy(input.policy))
    return { error: "policy is ask, allow or never." };
  if (input.value !== undefined && (input.value === "" || input.value.length > MAX_VALUE))
    return { error: `A secret's value is 1 to ${MAX_VALUE} characters.` };
  let domain: string | null | undefined = input.domain;
  if (typeof input.domain === "string") {
    domain = savedDomain(input.domain);
    if (domain === undefined) return { error: "domain is a site's host name, like campus.tum.de." };
  }
  return sql.transaction((): SavedSecret => {
    const existing = getSecret(sql, input.name);
    const save = saves(sql) + 1;
    if (!existing && input.value === undefined) return { error: "A new secret needs its value." };
    const next = {
      domain: domain === undefined ? (existing?.domain ?? null) : domain,
      policy:
        input.policy !== undefined && isPolicy(input.policy) ? input.policy : (existing?.policy ?? "ask"),
    };
    if (next.policy === "allow" && next.domain === null)
      return { error: "A secret filled without asking needs the domain it's for." };
    if (next.policy === "allow" && (existing?.policy !== "allow" || existing.domain !== next.domain)) {
      const plan = secretPlan(input.name, next.domain, valueOf(key, input.name, input.value, existing), save);
      const challenge = hash(plan);
      if (!signed) return { status: "needsApproval", challenge };
      if (signed.challenge !== challenge)
        return { error: "This secret changed since you signed. Sign again." };
      if (!recordCheck(sql, challenge, plan, signed.signature, ctx.now))
        return { error: "This passkey signature was already used." };
    }
    const ciphertext =
      input.value === undefined
        ? existing?.ciphertext
        : Buffer.from(seal(key, Buffer.from(input.value), `secret:${input.name}`)).toString("base64");
    sql.all(
      `INSERT INTO secrets (name, ciphertext, policy, domain) VALUES (?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET
         ciphertext = excluded.ciphertext, policy = excluded.policy, domain = excluded.domain, proposalId = NULL`,
      input.name,
      ciphertext ?? null,
      next.policy,
      next.domain,
    );
    sql.all(
      "INSERT INTO meta (key, value) VALUES ('secretSaves', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      String(save),
    );
    return { secret: { name: input.name, ...next } };
  });
}

export type ReadSecret = SecretView &
  (
    | { readonly value: string }
    | { readonly masked: string; readonly why: string }
    | { readonly withheld: string }
  );

const idNumbers = (sql: Sql): ReadonlySet<string> =>
  new Set(
    sql
      .all<{ ref: string }>(
        `SELECT json_extract(fm, '$.number') AS ref FROM notes
         WHERE deletedAt IS NULL AND type = 'IdDocument' AND json_extract(fm, '$.number') LIKE 'secret:%'`,
      )
      .map(({ ref }) => ref.slice("secret:".length)),
  );

export const secretNames = (sql: Sql): Array<SecretView> =>
  sql
    .all<SecretRow>(
      "SELECT name, ciphertext, policy, domain, proposalId FROM secrets WHERE proposalId IS NULL ORDER BY name",
    )
    .map(view);

export function readSecrets(
  sql: Sql,
  key: Uint8Array,
  names: ReadonlyArray<string>,
  shown: Set<string>,
): { readonly secrets: Array<ReadSecret>; readonly missing: Array<string> } {
  const ids = idNumbers(sql);
  const secrets: Array<ReadSecret> = [];
  const missing: Array<string> = [];
  for (const name of new Set(names)) {
    const row = sql.all<SecretRow>(
      "SELECT name, ciphertext, policy, domain, proposalId FROM secrets WHERE name = ?",
      name,
    )[0];
    if (!row) {
      missing.push(name);
      continue;
    }
    if (row.proposalId !== null) {
      secrets.push({
        ...view(row),
        withheld: "It waits on the person accepting the note that brought it in.",
      });
      continue;
    }
    if (row.policy === "never") {
      secrets.push({ ...view(row), withheld: "The person set it never to leave the record." });
      continue;
    }
    shown.add(`secret:${name}`);
    const value = Buffer.from(
      unseal(key, Buffer.from(row.ciphertext, "base64"), `secret:${name}`),
    ).toString();
    secrets.push(
      ids.has(name) || ID_NAME.test(name)
        ? {
            ...view(row),
            masked: `${"*".repeat(Math.max(value.length - 3, 0))}${value.slice(-3)}`,
            why: "An identity number reads masked. fill_form enters the whole of it on a portal; the person sees it on the site.",
          }
        : { ...view(row), value },
    );
  }
  return { secrets, missing };
}

export function forgetSecret(sql: Sql, name: string, ctx: Context): { forgot: boolean } | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  return { forgot: sql.all("DELETE FROM secrets WHERE name = ? RETURNING name", name).length > 0 };
}

export type FillField =
  | { readonly field: string; readonly value: string }
  | { readonly field: string; readonly secret: string };

interface FillRow {
  readonly id: string;
  readonly connectionId: string | null;
  readonly url: string;
  readonly host: string;
  readonly fields: Json<ReadonlyArray<FillField>>;
  readonly expiresAt: number;
}

export interface FillView {
  readonly id: string;
  readonly url: string;
  readonly connectionId: string | null;
  readonly expiresAt: number;
  readonly fields: ReadonlyArray<FillField>;
  readonly challenge?: string;
}

export type Requested =
  | { readonly status: "waiting"; readonly fill: string; readonly url: string; readonly expiresAt: number }
  | { readonly status: "refused"; readonly message: string }
  | Forbidden
  | { readonly error: string };

/** Every site a saved secret belongs to: a page that imitates one of them is after what is saved there. */
const savedDomains = (sql: Sql): ReadonlyArray<string> =>
  sql
    .all<{ domain: string }>("SELECT DISTINCT domain FROM secrets WHERE domain IS NOT NULL")
    .map(({ domain }) => domain);

/**
 * An ID number, by the secret's own name: the passport reader gives `passport.`, and the person gives the rest. A note's
 * `number` can't make one, since an agent writes notes and could point it at a password.
 */
const ID_NAME = /^(?:passport|national-id|nid|id|visa|license)\./;
const fillsAnywhere = ({ name, domain }: SecretRow) => domain === null && ID_NAME.test(name);

/**
 * Why a secret can't go to a page. An ID number with no saved site may go to any, since every portal asks for the same
 * one. It can't be set to fill without asking, so the person's passkey names the site each time.
 */
function refusal(sql: Sql, secret: SecretRow, host: string): string | undefined {
  if (secret.policy === "never") return `${secret.name} is set never to be filled.`;
  if (secret.proposalId !== null)
    return `${secret.name} waits on the person accepting the note that brought it in.`;
  if (fillsAnywhere(secret)) {
    const places = new Set(savedDomains(sql).map((domain) => placement(host, domain)));
    // Which site it imitates stays unsaid: the agent asked about this secret, not the person's others.
    return places.has("lookalike") && !places.has("on")
      ? `${host} imitates a site the person has secrets saved for: it may be a phishing page. Don't enter anything there, and tell the person.`
      : undefined;
  }
  if (secret.domain === null)
    return `${secret.name} has no saved domain, so it fills nowhere yet. Ask the person to save the portal's domain with it on the site.`;
  const where: Placement = placement(host, secret.domain);
  if (where === "lookalike")
    return `${host} imitates ${secret.domain}, where ${secret.name} is saved: it may be a phishing page. Don't enter anything there, and tell the person.`;
  if (where === "elsewhere")
    return `${secret.name} is saved for ${secret.domain}, and ${host} isn't on it.${ID_NAME.test(secret.name) ? " It is an ID number: with its site cleared under Passwords and IDs, it fills on any site the person approves." : ""}`;
  return undefined;
}

export function requestFill(
  sql: Sql,
  input: { readonly url: string; readonly fields: ReadonlyArray<FillField> },
  ctx: Context,
): Requested {
  if (ctx.connection?.selection)
    return { status: "forbidden", reason: "Selected connections cannot fill forms." };
  if (ctx.connection !== undefined && ctx.connection.level !== "write")
    return {
      status: "forbidden",
      reason: "Filling forms needs a write connection; the person can raise it.",
    };
  const host = pageHost(input.url);
  if (host === undefined) return { error: "url is the form's https page, like https://campus.tum.de/apply." };
  if (input.fields.length === 0 || input.fields.length > MAX_FIELDS)
    return { error: `Name 1 to ${MAX_FIELDS} fields.` };
  if (input.fields.some((f) => f.field.trim() === "" || f.field.length > 200))
    return { error: "Each field is the label, name or id the page shows, up to 200 characters." };
  for (const field of input.fields) {
    if (!("secret" in field)) continue;
    const secret = getSecret(sql, field.secret);
    if (!secret) {
      const here = savedFor(sql, host);
      return {
        error: `No secret named ${field.secret}.${here.length > 0 ? ` Secrets saved for ${host}: ${here.join(", ")}.` : ""}`,
      };
    }
    const refused = refusal(sql, secret, host);
    if (refused !== undefined) return { status: "refused", message: refused };
  }
  const id = ulid(ctx.now);
  const expiresAt = ctx.now + FILL_MS;
  sql.transaction(() => {
    sql.all("DELETE FROM fills WHERE expiresAt <= ?", ctx.now);
    sql.all(
      "INSERT INTO fills (id, connectionId, url, host, fields, expiresAt) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      ctx.connection?.id ?? null,
      input.url,
      host,
      toJson(input.fields),
      expiresAt,
    );
  });
  return { status: "waiting", fill: id, url: input.url, expiresAt };
}

const savedFor = (sql: Sql, host: string) =>
  sql
    .all<SecretRow>("SELECT name, ciphertext, policy, domain, proposalId FROM secrets ORDER BY name")
    .filter((secret) => secret.domain !== null && refusal(sql, secret, host) === undefined)
    .map((secret) => secret.name);

const fillView = (row: FillRow): FillView => ({
  id: row.id,
  url: row.url,
  connectionId: row.connectionId,
  expiresAt: row.expiresAt,
  fields: fromJson(row.fields),
});

export function pendingFills(sql: Sql, url: string, ctx: Context): Array<FillView> | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  const host = pageHost(url);
  if (host === undefined) return [];
  return sql
    .all<FillRow>("SELECT * FROM fills WHERE expiresAt > ? ORDER BY id", ctx.now)
    .filter((fill) => placement(host, fill.host) === "on")
    .map((row) => {
      const fill = fillView(row);
      if (row.connectionId !== null && !getConnection(sql, row.connectionId)) return fill;
      const secrets: Array<SecretRow> = [];
      for (const field of fill.fields) {
        if (!("secret" in field)) continue;
        const secret = getSecret(sql, field.secret);
        if (!secret || refusal(sql, secret, host) !== undefined) return fill;
        secrets.push(secret);
      }
      if (!secrets.some((secret) => secret.policy === "ask")) return fill;
      return { ...fill, challenge: fillHash(fill.id, host, secrets) };
    });
}

const fillPlan = (fillId: string, host: string, secrets: ReadonlyArray<SecretRow>) => ({
  fill: {
    id: fillId,
    host,
    secrets: secrets.map(({ name, domain, ciphertext }) => ({ name, domain, sealed: hash(ciphertext) })),
  },
});

const fillHash = (fillId: string, host: string, secrets: ReadonlyArray<SecretRow>): string =>
  hash(fillPlan(fillId, host, secrets));

export type Released =
  | { readonly fields: ReadonlyArray<{ readonly field: string; readonly value: string }> }
  | { readonly status: "needsApproval"; readonly challenge: string; readonly host: string }
  | Forbidden
  | { readonly error: string };

export function releaseFill(
  sql: Sql,
  key: Uint8Array,
  fillId: string,
  url: string,
  ctx: Context,
  signed?: { readonly challenge: string; readonly signature: Signature },
): Released {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you can fill a form." };
  return sql.transaction((): Released => {
    const [fill] = sql.all<FillRow>("SELECT * FROM fills WHERE id = ? AND expiresAt > ?", fillId, ctx.now);
    if (!fill) return { error: "This fill ran out or was used. Ask your agent to start it again." };
    if (fill.connectionId !== null) {
      const connection = getConnection(sql, fill.connectionId);
      if (!connection) return { error: "The agent that asked for this fill was disconnected." };
      if (connection.selection || connection.level !== "write")
        return { error: "This connection can no longer fill forms." };
    }
    const host = pageHost(url);
    const where = host === undefined ? "elsewhere" : placement(host, fill.host);
    if (where === "lookalike")
      return { error: `This page only imitates ${fill.host}. Don't enter anything here.` };
    if (host === undefined || where !== "on")
      return { error: `This fill is for ${fill.host}, not this page.` };
    const fields = fromJson(fill.fields);
    const secrets: Array<SecretRow> = [];
    for (const field of fields) {
      if (!("secret" in field)) continue;
      const secret = getSecret(sql, field.secret);
      if (!secret) return { error: `${field.secret} was removed from your vault.` };
      const refused = refusal(sql, secret, host);
      if (refused !== undefined) return { error: refused };
      secrets.push(secret);
    }
    if (secrets.some((secret) => secret.policy === "ask")) {
      const plan = fillPlan(fill.id, host, secrets);
      const challenge = hash(plan);
      if (!signed) return { status: "needsApproval", challenge, host };
      if (signed.challenge !== challenge) return { error: "This fill changed since you signed. Sign again." };
      if (!recordCheck(sql, challenge, plan, signed.signature, ctx.now))
        return { error: "This passkey signature was already used." };
    }
    sql.all("DELETE FROM fills WHERE id = ?", fill.id);
    if (secrets.length > 0)
      recordAudit(sql, {
        actor: fill.connectionId === null ? ctx.actor : `connection:${fill.connectionId}`,
        tool: "fill",
        noteIds: [],
        secretName: [...new Set(secrets.map((secret) => secret.name))].join(", "),
        at: ctx.now,
      });
    return {
      fields: fields.map((field) => {
        if (!("secret" in field)) return field;
        const secret = secrets.find((s) => s.name === field.secret);
        if (!secret) throw new Error(`Secret ${field.secret} wasn't loaded.`);
        const sealed = Buffer.from(secret.ciphertext, "base64");
        return {
          field: field.field,
          value: Buffer.from(unseal(key, sealed, `secret:${secret.name}`)).toString(),
        };
      }),
    };
  });
}

export function dismissFill(sql: Sql, fillId: string, ctx: Context): { dismissed: boolean } | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  return { dismissed: sql.all("DELETE FROM fills WHERE id = ? RETURNING id", fillId).length > 0 };
}
