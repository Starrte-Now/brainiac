// The real Base DO and jobs consumer, loaded into workerd by base.test.ts. TestBase adds what a test needs to
// see and steer: reads, a crash, and running the dispatcher when the test says rather than when it fires.
import {
  cancelExport,
  dataKey,
  getNote,
  mutate,
  oauthConnection,
  recordApproval,
  SCHEMA_VERSION,
  search,
  unseal,
} from "@kipi/base";
import type { ChunkInput, Connection, Job, NoteClass, Principal, Sample } from "@kipi/base";

import { ownershipCode } from "@kipi/core";
import type { PlanItem } from "@kipi/core";

import { Base } from "../src/base.ts";
import type { JobMessage } from "../src/base.ts";
import type { Samples } from "../src/samples.ts";
import { cliLogin, cliLogout, openSync } from "../src/devices.ts";
import type { SignedIn } from "../src/devices.ts";
import type { Env } from "../src/env.ts";
import { consume } from "../src/jobs.ts";
import type { Models } from "../src/jobs.ts";
import { routeSite } from "../src/site.ts";
import type { Session } from "../src/site.ts";
import { registries } from "./registries.ts";
import { linkedinOutput, treg } from "./treg.ts";

export class TestBase extends Base {
  readonly #waiting: Array<(result: "installed" | "dropped") => void> = [];
  readonly #files: Array<(result: "installed" | "dropped") => void> = [];
  readonly #lookups: Array<(result: "installed" | "dropped") => void> = [];
  readonly #profiles: Array<(result: "installed" | "dropped") => void> = [];
  readonly #links: Array<(result: "installed" | "dropped") => void> = [];
  readonly #alarms: Array<() => void> = [];
  /** Sync messages left before the one this instance dies handling; 0 is none. */
  #dieAt = 0;

  /** Whether the next alarm the runtime fires runs for real (`runNextAlarm`). */
  #realAlarm = false;

  /** Alarms the runtime fires do nothing, as if the process died before dispatching. */
  override async alarm(): Promise<void> {
    if (this.#realAlarm) {
      this.#realAlarm = false;
      return super.alarm();
    }
    for (const resolve of this.#alarms.splice(0)) resolve();
  }

  /** The runtime fires the real alarm now, with no caller waiting on it, as in production. */
  async runNextAlarm(): Promise<void> {
    this.#realAlarm = true;
    await this.ctx.storage.setAlarm(Date.now());
  }

  /** Resolves when the runtime next fires this record's alarm. Call it before the write that should arm it. */
  nextAlarm(): Promise<void> {
    return new Promise((resolve) => void this.#alarms.push(resolve));
  }

  /** The real alarm: dispatch due jobs, purge, re-arm. */
  dispatch(): Promise<void> {
    return super.alarm();
  }

  /** "Help improve search" samples, kept as Neon keeps them (samples.ts): at the revision it holds, none once off. */
  readonly #shared: { rev: number | null; samples: Array<Sample> } = { rev: 0, samples: [] };

  protected override samples(): Samples {
    const shared = this.#shared;
    return {
      add: async (_, rev, samples) => {
        if (shared.rev === rev) shared.samples.push(...samples);
      },
      set: async (_, rev) => {
        shared.rev = rev;
        if (rev === null) shared.samples = [];
      },
      count: async () => shared.samples.length,
    };
  }

  /** The samples kept, as the team reads them. */
  sharedSamples(): Array<Sample> {
    return this.#shared.samples;
  }

  /** R2 deletes left to fail, as if R2 were down. */
  #blobDeletesFailing = 0;

  /** Set by `holdBlobDeletes`: R2 deletes say they started, then wait for `releaseBlobDelete`. */
  #hold: { started: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> } | undefined;

  protected override async deleteBlob(r2Key: string): Promise<void> {
    if (this.#hold) {
      this.#hold.started.resolve();
      await this.#hold.release.promise;
    }
    if (this.#blobDeletesFailing === 0) return super.deleteBlob(r2Key);
    this.#blobDeletesFailing--;
    throw new Error("R2 is down");
  }

  failBlobDeletes(n: number): void {
    this.#blobDeletesFailing = n;
  }

  /** R2 deletes wait for `releaseBlobDelete`, as a slow R2 would. */
  holdBlobDeletes(): void {
    this.#hold = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  }

  /** Resolves once a held delete has started, inside its blob's lock. */
  async blobDeleteHeld(): Promise<void> {
    await this.#hold?.started.promise;
  }

  releaseBlobDelete(): void {
    this.#hold?.release.resolve();
    this.#hold = undefined;
  }

  /** Moves every tombstone and pending blob delete back by `ms`, as if that much time had passed. */
  age(ms: number): void {
    this.sql.all("UPDATE notes SET deletedAt = deletedAt - ? WHERE deletedAt IS NOT NULL", ms);
    this.sql.all("UPDATE blobs_gone SET at = at - ?", ms);
  }

  /** Export file reads left before the one this instance dies on, or the person cancels during; 0 is none. */
  #dieOnExportRead = 0;
  #cancelOnExportRead = 0;

  protected override exportBlob(r2Key: string): Promise<R2ObjectBody | null> {
    if (this.#cancelOnExportRead > 0 && --this.#cancelOnExportRead === 0)
      cancelExport(this.sql, { actor: "human", now: Date.now() });
    if (this.#dieOnExportRead === 0 || --this.#dieOnExportRead > 0) return super.exportBlob(r2Key);
    this.crash();
    return new Promise(() => {});
  }

  /** The person cancels the export being built while its `n`th file is read. */
  cancelOnExportRead(n: number): void {
    this.#cancelOnExportRead = n;
  }

  /** The export being built dies reading its `n`th file, as if the runtime evicted the record. */
  dieOnExportRead(n: number): void {
    this.#dieOnExportRead = n;
  }

  /** Every export's row, oldest first. */
  exportRows(): Array<{ status: string; attempts: number; uploadId: string | null }> {
    return this.sql.all("SELECT status, attempts, uploadId FROM exports ORDER BY rowid");
  }

  /** Moves export leases and download windows back by `ms`, as if that much time had passed. */
  ageExports(ms: number): void {
    this.sql.all("UPDATE exports SET leaseUntil = leaseUntil - ?, expiresAt = expiresAt - ?", ms, ms);
  }

  /** Ends this instance mid-flight; the next call gets a fresh one over the same storage. */
  crash(): void {
    this.ctx.abort("test crash");
  }

  /** The process dies handling the `n`th sync message from now: after its transaction, before its reply. */
  dieHandling(n: number): void {
    this.#dieAt = n;
  }

  override webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (this.#dieAt === 0 || --this.#dieAt > 0) return super.webSocketMessage(ws, data);
    const dying = new Proxy(ws, {
      get: (target, key) => {
        if (key === "send") return () => this.crash();
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return super.webSocketMessage(dying, data);
  }

  /** Open proposals' ids, oldest first. */
  proposals(): Array<string> {
    return this.sql
      .all<{ id: string }>("SELECT id FROM proposals WHERE status = 'open' ORDER BY id")
      .map((row) => row.id);
  }

  /** How the next questions get embedded: as the stand-in does, held until `releaseEmbedding`, or failing. */
  #embedding: "ok" | "held" | "fails" = "ok";
  readonly #released: Array<() => void> = [];

  protected override models(): Pick<Models, "run"> {
    return {
      run: async (model, inputs) => {
        if (this.#embedding === "fails") throw new Error("Workers AI is down");
        if (this.#embedding === "held")
          await new Promise<void>((resolve) => void this.#released.push(resolve));
        return models.run(model, inputs);
      },
    };
  }

  holdEmbedding(): void {
    this.#embedding = "held";
  }

  releaseEmbedding(): void {
    this.#embedding = "ok";
    for (const release of this.#released.splice(0)) release();
  }

  failEmbedding(): void {
    this.#embedding = "fails";
  }

  jobs(): Array<Job> {
    return this.sql.all<Job>("SELECT * FROM jobs ORDER BY id");
  }

  /**
   * Back to how the deploy before expiry reminders left a record: no reminders table, no proposals counter,
   * manifest runs, approvals' askers, disconnected apps or files' `textRead` (which came after), no jobs, no alarm.
   * The stemming migration among those only makes the search tables again.
   */
  async beforeReminders(): Promise<void> {
    this.sql.all("DROP TABLE reminders");
    this.sql.all("DROP TRIGGER proposals_added");
    this.sql.all("DROP TRIGGER proposals_changed");
    this.sql.all("DROP INDEX schema_run");
    for (const column of ["runId", "actor", "at"]) this.sql.all(`ALTER TABLE schema DROP COLUMN ${column}`);
    this.sql.all("DROP INDEX approvals_plan");
    this.sql.all("ALTER TABLE approvals DROP COLUMN actor");
    this.sql.all("DROP TABLE blocked_apps");
    this.sql.all("ALTER TABLE files DROP COLUMN textRead");
    this.sql.all("ALTER TABLE files DROP COLUMN textConsent");
    for (const trigger of ["files_added", "files_changed", "files_removed"])
      this.sql.all(`DROP TRIGGER ${trigger}`);
    this.sql.all("ALTER TABLE notes DROP COLUMN deletedFile");
    this.sql.all("ALTER TABLE files DROP COLUMN deletedBy");
    this.sql.all("ALTER TABLE files DROP COLUMN pageImages");
    this.sql.all("DROP TABLE blobs_gone");
    this.sql.all("ALTER TABLE audit DROP COLUMN searched");
    this.sql.all("DROP TABLE last_searches");
    this.sql.all("ALTER TABLE approvals DROP COLUMN requesters");
    this.sql.all("ALTER TABLE connections DROP COLUMN directReads");
    this.sql.all("DROP INDEX audit_created");
    this.sql.all("ALTER TABLE audit DROP COLUMN createdNote");
    this.sql.all("ALTER TABLE audit DROP COLUMN successSeq");
    this.sql.all("DELETE FROM jobs");
    this.sql.all("DROP TABLE export_rows");
    this.sql.all("DROP TABLE exports");
    this.sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 18));
    await this.ctx.storage.deleteAlarm();
  }

  alarmAt(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }

  find(principal: Principal, text: string): Array<string> {
    return search(this.sql, principal, text).hits.map((hit) => ("noteId" in hit ? hit.noteId : hit.fileSha));
  }

  rev(noteId: string): number | null {
    return getNote(this.sql, noteId)?.rev ?? null;
  }

  /** A note's text, tombstones included. */
  noteRaw(noteId: string): string | null {
    return getNote(this.sql, noteId)?.raw ?? null;
  }

  /**
   * Loads notes as the person made them, ids in order. A verified one is approved as if the person signed: real
   * signatures are tested in approvals.test.ts.
   */
  seed(
    notes: ReadonlyArray<{ readonly path: string; readonly raw: string; readonly class: NoteClass }>,
  ): Array<string> {
    const ctx = { actor: "human", now: Date.now() };
    return notes.map((note) => {
      const mutation = { op: "create", ...note } as const;
      let result = mutate(this.sql, mutation, ctx);
      if (result.status === "needsApproval")
        result = mutate(this.sql, mutation, { ...ctx, approvalId: this.sign(result.items) });
      if (result.status !== "applied") throw new Error(JSON.stringify(result));
      return result.noteId;
    });
  }

  /** Records the person's signature over `items` as if their passkey checked out, and returns the approval's id. */
  sign(items: ReadonlyArray<PlanItem>): string {
    const signed = { credentialId: "test-passkey", counter: 0, assertion: "{}" };
    const approved = recordApproval(this.sql, items, signed, Date.now());
    if ("error" in approved) throw new Error(approved.error);
    return approved.approvalId;
  }

  /** An MCP client's connection, if it has one. */
  connectionFor(oauthClientId: string): Connection | null {
    return oauthConnection(this.sql, oauthClientId) ?? null;
  }

  /** Sets a connection's grants as if the person signed them (grants are tested in connections.test.ts). */
  setGrants(connectionId: string, grants: Pick<Connection, "level" | "sensitive" | "holdDays">): void {
    this.sql.all(
      "UPDATE connections SET level = ?, sensitive = ?, holdDays = ?, rev = rev + 1 WHERE id = ?",
      grants.level,
      grants.sensitive ? 1 : 0,
      grants.holdDays,
      connectionId,
    );
  }

  /** Gives the record a manifest, as onboarding does. */
  setManifest(yaml: string): void {
    this.sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", yaml);
  }

  /** Moves every file token past its expiry, as if a minute went by. */
  expireFileTokens(): void {
    this.sql.all("UPDATE file_tokens SET expiresAt = 0");
  }

  /** The record's data key, for a test to open what the vault sealed. */
  async key(): Promise<Uint8Array> {
    return dataKey(this.sql, await this.vaultKeys());
  }

  /** The wrapped data key and the id of the vault key that wraps it, as `meta` keeps them. */
  wrappedDataKey(): Record<string, string> {
    return Object.fromEntries(
      this.sql
        .all<{ key: string; value: string }>(
          "SELECT key, value FROM meta WHERE key IN ('dataKey', 'vaultKeyId')",
        )
        .map((row) => [row.key, row.value]),
    );
  }

  /** A secret's value. Outside tests only the fill path (secrets.ts) unseals one, for the person. */
  async secretValue(name: string): Promise<string | null> {
    const [row] = this.sql.all<{ ciphertext: string }>("SELECT ciphertext FROM secrets WHERE name = ?", name);
    return row
      ? Buffer.from(
          unseal(await this.key(), Buffer.from(row.ciphertext, "base64"), `secret:${name}`),
        ).toString()
      : null;
  }

  actorOf(noteId: string): string | null {
    const [row] = this.sql.all<{ actor: string }>(
      "SELECT actor FROM revisions WHERE noteId = ? ORDER BY rev DESC LIMIT 1",
      noteId,
    );
    return row?.actor ?? null;
  }

  override installIndex(jobId: string, chunks: ReadonlyArray<ChunkInput>): "installed" | "dropped" {
    const result = super.installIndex(jobId, chunks);
    for (const resolve of this.#waiting.splice(0)) resolve(result);
    return result;
  }

  override async installFile(...args: Parameters<Base["installFile"]>): Promise<"installed" | "dropped"> {
    const result = await super.installFile(...args);
    for (const resolve of [...this.#waiting.splice(0), ...this.#files.splice(0)]) resolve(result);
    return result;
  }

  override installLookup(...args: Parameters<Base["installLookup"]>): "installed" | "dropped" {
    const result = super.installLookup(...args);
    for (const resolve of this.#lookups.splice(0)) resolve(result);
    return result;
  }

  override installProfile(...args: Parameters<Base["installProfile"]>): "installed" | "dropped" {
    const result = super.installProfile(...args);
    for (const resolve of this.#profiles.splice(0)) resolve(result);
    return result;
  }

  override async installLink(...args: Parameters<Base["installLink"]>): Promise<"installed" | "dropped"> {
    const result = await super.installLink(...args);
    for (const resolve of this.#links.splice(0)) resolve(result);
    return result;
  }

  /** Resolves when the queue consumer next hands a link check back. Call it before dispatching. */
  nextLink(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#links.push(resolve));
  }

  /** Resolves when the queue consumer next hands a profile read back. Call it before dispatching. */
  nextProfile(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#profiles.push(resolve));
  }

  /** Resolves when the queue consumer next hands a DOI lookup back. Call it before dispatching. */
  nextLookup(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#lookups.push(resolve));
  }

  /** The model each stored vector was made with, one per chunk that has one. */
  vectorModels(): Array<string> {
    return this.sql
      .all<{ model: string }>("SELECT model FROM vectors ORDER BY chunkId")
      .map((row) => row.model);
  }

  /** Resolves when the queue consumer next hands a file job's result back, not a note's. Call it before dispatching. */
  nextFileInstall(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#files.push(resolve));
  }

  /** Resolves when the queue consumer next hands a job's result back. Call it before dispatching. */
  nextInstall(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#waiting.push(resolve));
  }
}

/**
 * Stands in for the identity layer (auth/identity.ts) and the registry, and only them: the cookie `user=<name>` is a session for the person
 * whose record is the one named `<name>`. The routes themselves are the real ones (devices.ts).
 */
const fakeSession =
  (request: Request, env: Env): SignedIn =>
  async () => {
    const user = /(?:^|; )user=([\w-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
    // The fixture student (fictional).
    if (user === undefined) return undefined;
    return { email: async () => "nadia.karim@example.edu", baseId: env.BASE.idFromName(user).toString() };
  };

/** The checks the fake site session has let through, as `<user> <change>`: each counts once. */
const taken = new Set<string>();

/**
 * The site routes' session, faked the same way: `user=<name>` names the record, `passkey=1` says the session checked
 * a passkey in the last 10 minutes, and `proof=<change>` says it checked one just now for that change (a plan hash,
 * challenge or nonce), which is what approving it needs; `proof=1` stands for a check of whatever change the request
 * names. Each check is taken once, as a real one is; `check=<n>` is her nth check for the same change. (index.ts decides these for a real session, from
 * auth/approval-passkeys.ts, which tests the real checks.)
 */
const fakeSiteSession =
  (request: Request, env: Env): Session =>
  async () => {
    const cookie = request.headers.get("cookie") ?? "";
    const user = /(?:^|; )user=([\w-]+)/.exec(cookie)?.[1];
    if (user === undefined) return undefined;
    const proof = /(?:^|; )proof=([\w-]+)/.exec(cookie)?.[1];
    return {
      userId: user,
      baseId: env.BASE.idFromName(user).toString(),
      checked: async () => ({ passkey: proof === "1" || /(?:^|; )passkey=1(?:;|$)/.test(cookie) }),
      approval: async (action) => {
        const taking = `${user} ${action} ${/(?:^|; )check=(\d+)/.exec(cookie)?.[1] ?? "1"}`;
        if ((proof !== "1" && proof !== action) || taken.has(taking)) return undefined;
        taken.add(taking);
        return { credentialId: `session-${user}`, counter: 0, assertion: JSON.stringify({ action }) };
      },
    };
  };

/**
 * Stands in for Workers AI. `toMarkdown` reads a test "PDF" (`%PDF-` then pages split by form feeds) as the real
 * one prints a text layer, and embeddings are a few numbers from the text, the same for the same text. A real PDF
 * (fixtures/scans) it reads one page per page object: one line standing for its text if it has fonts, blank if it
 * has none (a scan). The tests that upload one check what OCR made of its images, not its text layer.
 */
// Without the model's task prefix, so the same text makes the same numbers as a document and as a question.
const plain = (t: string) => t.replace(/^(?:task: search result \| query|title: none \| text): /, "");

const models = {
  async toMarkdown(file: MarkdownDocument): Promise<ConversionResponse> {
    const bytes = await file.blob.arrayBuffer();
    const text = new TextDecoder().decode(bytes);
    const syntax = new TextDecoder("latin1").decode(bytes);
    const real = syntax.match(/\/Type\s*\/Page(?![s\w])/g);
    const layer = /\/Font\b/.test(syntax) ? "Northvale University transcript" : "";
    const pages = real ? real.map(() => layer) : text.slice("%PDF-".length).split("\f");
    const data = `# ${file.name}\n## Contents\n${pages.map((p, i) => `### Page ${i + 1}\n${p}\n\n`).join("")}`;
    return { id: "1", name: file.name, mimeType: "application/pdf", format: "markdown", tokens: 1, data };
  },
  async run(_model: string, inputs: { input: Array<string> }) {
    return {
      data: inputs.input.map(plain).map((t) => ({
        embedding: [t.length, (t.codePointAt(0) ?? 0) - 100, -t.split(" ").length, 1],
      })),
    };
  },
} satisfies Models;

/** The fixture profile's id, whose ownership code its fictional LinkedIn shows. */
const FIXTURE_PROFILE = "01M7E81W00NTC6KVRWAZQ5KQMG";

/** The outside world: treg as it answers for the fixture student, and the paper registries. */
const outside = {
  treg: treg({
    "treg.linkedin.user.profile": {
      output: linkedinOutput(ownershipCode(FIXTURE_PROFILE)),
      raw: {},
      _treg: { served_by: "fixture" },
    },
  }).web,
  registries: registries().web,
};

export default {
  queue: (batch: MessageBatch<JobMessage>, env: Env) =>
    consume(batch, { ...env, AI: models, TREG_TOKEN: "treg-test-token" }, (url, init) =>
      url.startsWith("https://treg.to/") ? outside.treg(url, init) : outside.registries(url, init),
    ),
  fetch: (request: Request, env: Env) => {
    const site = routeSite(request, env, fakeSiteSession(request, env));
    if (site) return site;
    const { pathname } = new URL(request.url);
    if (pathname === "/sync") return openSync(request, env, fakeSession(request, env));
    if (pathname === "/cli/login") return cliLogin(request, env, fakeSession(request, env));
    if (pathname === "/cli/logout") return cliLogout(request, env);
    return new Response("Not found", { status: 404 });
  },
};
