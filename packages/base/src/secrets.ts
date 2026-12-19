// Secrets and the fill path (docs/internals/security.md, "Secrets"). A secret is sealed in the vault with the domain
// the person saved it for and a policy: `ask` (their passkey each time, over the page's host), `allow` (on the saved
// domain without asking) or `never`. An agent asks for a fill with `fill_form`, naming fields and secrets, and gets
// back only that the fill waits; the values leave the record only to the person, when they press Fill on a page whose
// host is on every named secret's saved domain, and a lookalike page is named as one. A connection with both
// grants reads secrets itself with `get` (`readSecrets`): identity numbers masked, `never` ones withheld.
import { createHash, createHmac } from "node:crypto";

import { pageHost, placement, savedDomain, ulid } from "@brainiac/core";
import type { Placement } from "@brainiac/core";

import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import { recordAudit } from "./audit.ts";
import { getConnection } from "./connections.ts";
import type { Context, Forbidden } from "./mutate.ts";
import type { Sql } from "./sql.ts";
import { seal, unseal } from "./vault.ts";

export type Policy = "ask" | "allow" | "never";
const POLICIES: ReadonlySet<string> = new Set<Policy>(["ask", "allow", "never"]);
const isPolicy = (value: string): value is Policy => POLICIES.has(value);

const NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/;
/** The longest value a secret holds: a passphrase or a recovery code, never a file. */
const MAX_VALUE = 4096;
/** How long a fill waits for the person to press Fill. */
export const FILL_MS = 15 * 60_000;
/** The most fields one fill names. */
const MAX_FIELDS = 50;

interface SecretRow {
  readonly name: string;
  readonly ciphertext: string;
  readonly policy: Policy;
  readonly domain: string | null;
}

/** A secret as the person sees it on the site: never its value. */
export interface SecretView {
  readonly name: string;
  readonly domain: string | null;
  readonly policy: Policy;
}

const getSecret = (sql: Sql, name: string): SecretRow | undefined =>
  sql.all<SecretRow>("SELECT name, ciphertext, policy, domain FROM secrets WHERE name = ?", name)[0];

const view = ({ name, domain, policy }: SecretRow): SecretView => ({ name, domain, policy });

const ONLY_YOU: Forbidden = { status: "forbidden", reason: "Only you can see or change your secrets." };

/** Every secret's name, domain and policy, for the person. */
export function listSecrets(sql: Sql, ctx: Context): Array<SecretView> | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  return sql.all<SecretRow>("SELECT name, ciphertext, policy, domain FROM secrets ORDER BY name").map(view);
}

const hash = (plan: unknown) => createHash("sha256").update(canonical(plan)).digest("base64url");

/**
 * The challenge for letting a secret fill on `domain` without asking: tagged so it can't equal another plan's hash,
 * over the value it will hold (`valueOf`), so a check made for one value saves no other, and over `save`, the record's
 * count of secret saves so far plus one, so a signature is good for one save only. The count lives in `meta` and never
 * goes back, even when a secret is forgotten and saved again: a passkey that keeps no counter would otherwise sign the
 * same challenge twice.
 */
const secretPlan = (name: string, domain: string | null, value: string, save: number) => ({
  secret: { name, domain, policy: "allow", value, save },
});

/**
 * The value a save leaves a secret holding, as its challenge names it: a new one as an HMAC under the record's data
 * key, never a plain digest, which the challenge's copies outside the record would let anyone guess against; a kept
 * one as a digest of its sealed bytes.
 */
const valueOf = (key: Uint8Array, name: string, value: string | undefined, kept: SecretRow | undefined) =>
  value === undefined
    ? hash(kept?.ciphertext ?? null)
    : createHmac("sha256", key).update(`secret:${name}\n${value}`).digest("base64url");

const saves = (sql: Sql): number =>
  Number(sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'secretSaves'")[0]?.value ?? 0);

export interface SecretInput {
  readonly name: string;
  /** Required for a new secret; left out, an existing secret keeps its value. */
  readonly value?: string;
  /** A host name or the page it's used on; null fills nowhere. Left out, an existing secret keeps its domain. */
  readonly domain?: string | null;
  /** Left out, an existing secret keeps its policy and a new one asks. */
  readonly policy?: string;
}

export type SavedSecret =
  | { readonly secret: SecretView }
  /** `allow` on a domain the secret wasn't already allowed on needs the person's passkey over `challenge`. */
  | { readonly status: "needsApproval"; readonly challenge: string }
  | Forbidden
  | { readonly error: string };

/** The person saves a secret, or changes its value, domain or policy. */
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
    // Filling without asking where it didn't before is the one change that hands the secret out more freely.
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
    // A secret the person saves is theirs: turning down the proposal that brought it in no longer takes it.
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

/**
 * A secret as a connection with both grants reads it. `value` is the secret itself; an identity number (one
 * an IdDocument's `number` names, like a passport's) comes `masked` to its last three characters, since a model
 * never needs the whole of one and the forms that do get it by `fill_form`. A secret the person set `never`, or one
 * waiting on the proposal of the note that brought it in, is `withheld`, with why.
 */
export type ReadSecret = SecretView &
  (
    | { readonly value: string }
    | { readonly masked: string; readonly why: string }
    | { readonly withheld: string }
  );

/** The secrets an IdDocument's `number` names: identity numbers, which a connection reads masked. */
const idNumbers = (sql: Sql): ReadonlySet<string> =>
  new Set(
    sql
      .all<{ ref: string }>(
        `SELECT json_extract(fm, '$.number') AS ref FROM notes
         WHERE deletedAt IS NULL AND type = 'IdDocument' AND json_extract(fm, '$.number') LIKE 'secret:%'`,
      )
      .map(({ ref }) => ref.slice("secret:".length)),
  );

/** Every secret's name, domain and policy, for sensitive connections, even without direct reads. */
export const secretNames = (sql: Sql): Array<SecretView> =>
  sql
    .all<SecretRow>(
      "SELECT name, ciphertext, policy, domain FROM secrets WHERE proposalId IS NULL ORDER BY name",
    )
    .map(view);

/**
 * The secrets named, as a connection with both grants reads them, and the names the record has no secret
 * by. The caller checks both grants; each one read goes in the person's log as `secret:<name>`.
 */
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
    const row = sql.all<SecretRow & { proposalId: string | null }>(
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
      ids.has(name)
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

/** The person removes a secret; notes that name it keep the reference, which then fills nothing. */
export function forgetSecret(sql: Sql, name: string, ctx: Context): { forgot: boolean } | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  return { forgot: sql.all("DELETE FROM secrets WHERE name = ? RETURNING name", name).length > 0 };
}

/** One field of a form, found on the page by its label, name or id: a value the agent knows, or a secret's name. */
export type FillField =
  | { readonly field: string; readonly value: string }
  | { readonly field: string; readonly secret: string };

interface FillRow {
  readonly id: string;
  readonly connectionId: string | null;
  readonly url: string;
  readonly host: string;
  /** JSON: `FillField[]`. */
  readonly fields: string;
  readonly expiresAt: number;
}

/** A fill as the person sees it before pressing Fill: the values the agent gave, and secrets by name only. */
export interface FillView {
  readonly id: string;
  readonly url: string;
  readonly connectionId: string | null;
  readonly expiresAt: number;
  readonly fields: ReadonlyArray<FillField>;
  /**
   * What the person's passkey signs to release it on the listed page's host, when a secret in it asks for that
   * (`fillHash`): the record's own, so the site's passkey page signs the fill it shows and no other.
   */
  readonly challenge?: string;
}

export type Requested =
  | { readonly status: "waiting"; readonly fill: string; readonly url: string; readonly expiresAt: number }
  /** A secret can't go to that page; `message` says why, and whether the page imitates its domain. */
  | { readonly status: "refused"; readonly message: string }
  | Forbidden
  | { readonly error: string };

/** Why a secret can't be filled on `host`, or `undefined` when it can. */
function refusal(secret: SecretRow, host: string): string | undefined {
  if (secret.policy === "never") return `${secret.name} is set never to be filled.`;
  if (secret.domain === null)
    return `${secret.name} has no saved domain, so it fills nowhere yet. Ask the person to save the portal's domain with it on the site.`;
  const where: Placement = placement(host, secret.domain);
  if (where === "lookalike")
    return `${host} imitates ${secret.domain}, where ${secret.name} is saved: it may be a phishing page. Don't enter anything there, and tell the person.`;
  if (where === "elsewhere") return `${secret.name} is saved for ${secret.domain}, and ${host} isn't on it.`;
  return undefined;
}

/**
 * An agent asks for a form to be filled: the request waits, holding no values of secrets, until the person presses
 * Fill on the page (`releaseFill`). Refused up front when a secret couldn't be filled on that page anyway.
 */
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
    const refused = refusal(secret, host);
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
      JSON.stringify(input.fields),
      expiresAt,
    );
  });
  return { status: "waiting", fill: id, url: input.url, expiresAt };
}

/** The names of secrets that could fill on `host`: told to an agent that named one the record doesn't have. */
const savedFor = (sql: Sql, host: string) =>
  sql
    .all<SecretRow>("SELECT name, ciphertext, policy, domain FROM secrets ORDER BY name")
    .filter((secret) => refusal(secret, host) === undefined)
    .map((secret) => secret.name);

const fillView = (row: FillRow): FillView => ({
  id: row.id,
  url: row.url,
  connectionId: row.connectionId,
  expiresAt: row.expiresAt,
  fields: JSON.parse(row.fields),
});

/** The fills waiting for the page at `url`, for the person's extension to offer. */
export function pendingFills(sql: Sql, url: string, ctx: Context): Array<FillView> | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  const host = pageHost(url);
  if (host === undefined) return [];
  return sql
    .all<FillRow>("SELECT * FROM fills WHERE expiresAt > ? ORDER BY id", ctx.now)
    .filter((fill) => placement(host, fill.host) === "on")
    .map((row) => {
      const fill = fillView(row);
      // One whose agent was disconnected is refused on release, so there's nothing to sign.
      if (row.connectionId !== null && !getConnection(sql, row.connectionId)) return fill;
      // As releaseFill hashes them: each field's secret in order, and only when all of them are still there.
      const secrets: Array<SecretRow> = [];
      for (const field of fill.fields) {
        if (!("secret" in field)) continue;
        const secret = getSecret(sql, field.secret);
        // One that can't go to this page: releasing it would be refused, so there's nothing to sign.
        if (!secret || refusal(secret, host) !== undefined) return fill;
        secrets.push(secret);
      }
      if (!secrets.some((secret) => secret.policy === "ask")) return fill;
      return { ...fill, challenge: fillHash(fill.id, host, secrets) };
    });
}

/**
 * The challenge for a fill that uses an `ask` secret: over the fill, the page's host, and each secret's domain and
 * stored value (a digest of its sealed bytes, which says nothing about the value but changes with every save), so the
 * passkey signs exactly what goes where: a secret replaced while the prompt is open isn't released on it. A fill is
 * used once, so its signature can't be used again.
 */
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
  /** A secret's policy is `ask`: the person's passkey over `challenge` releases the fill. */
  | { readonly status: "needsApproval"; readonly challenge: string; readonly host: string }
  | Forbidden
  | { readonly error: string };

/**
 * The person presses Fill on the page at `url`: every field's value, secrets unsealed, once. Only when the page's
 * host is on the fill's and on each secret's saved domain as they are now, and with their passkey for an `ask`
 * secret. Every release is in the audit log under the connection that asked.
 */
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
    const fields: Array<FillField> = JSON.parse(fill.fields);
    const secrets: Array<SecretRow> = [];
    for (const field of fields) {
      if (!("secret" in field)) continue;
      const secret = getSecret(sql, field.secret);
      if (!secret) return { error: `${field.secret} was removed from your vault.` };
      const refused = refusal(secret, host);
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

/** The person turns a fill down; it would run out on its own after `FILL_MS`. */
export function dismissFill(sql: Sql, fillId: string, ctx: Context): { dismissed: boolean } | Forbidden {
  if (ctx.connection !== undefined) return ONLY_YOU;
  return { dismissed: sql.all("DELETE FROM fills WHERE id = ? RETURNING id", fillId).length > 0 };
}
