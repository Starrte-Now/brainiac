import { Buffer } from "../src/bytes.ts";
import {
  dataKey,
  getNote,
  grantHash,
  mutate,
  oauthConnection,
  recordApproval,
  INDEX_VERSION,
  migrate,
  search,
  unseal,
} from "@kipi/base";
import type { ChunkInput, Connection, Job, NoteClass, Principal, Sample, UsageEvent } from "@kipi/base";

import { ownershipCode } from "@kipi/core";
import type { PlanItem } from "@kipi/core";

import { Base } from "../src/base.ts";
import type { JobMessage } from "../src/base.ts";
import type { Samples } from "../src/samples.ts";
import { cliFiles, cliHealth, cliLogin, cliLogout, openSync } from "../src/devices.ts";
import type { SignedIn } from "../src/devices.ts";
import type { Env } from "../src/env.ts";
import { consume } from "../src/jobs.ts";
import type { Models } from "../src/jobs.ts";
import { routeSite } from "../src/site.ts";
import type { Session } from "../src/site.ts";
import type { Usage } from "../src/usage.ts";
import { registries } from "./registries.ts";
import { linkedinOutput, treg } from "./treg.ts";

export interface AppStep {
  readonly app: string;
  readonly does: "calls" | "is disconnected" | "is let back" | "is raised";
}

export class TestBase extends Base {
  readonly #waiting: Array<(result: "installed" | "dropped") => void> = [];
  readonly #files: Array<(result: "installed" | "dropped") => void> = [];
  readonly #lookups: Array<(result: "installed" | "dropped") => void> = [];
  readonly #profiles: Array<(result: "installed" | "dropped") => void> = [];
  readonly #links: Array<(result: "installed" | "dropped") => void> = [];
  readonly #alarms: Array<() => void> = [];
  #dieAt = 0;

  override async alarm(): Promise<void> {
    for (const resolve of this.#alarms.splice(0)) resolve();
  }

  nextAlarm(): Promise<void> {
    return new Promise((resolve) => void this.#alarms.push(resolve));
  }

  dispatch(): Promise<void> {
    return super.alarm();
  }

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

  sharedSamples(): Array<Sample> {
    return this.#shared.samples;
  }

  /** "Help improve Kipi" events this record's agents made, in place of Neon (usage.ts, whose own test has the SQL). */
  readonly #usage: Array<UsageEvent> = [];

  protected override usage(): Usage {
    return {
      add: async (_, events) => void this.#usage.push(...events),
      set: async () => {},
      state: async () => ({ on: true, events: this.#usage.length }),
    };
  }

  /** The events sent, as JSON: RPC's types drop an object holding `unknown`. */
  usageEvents(): string {
    return JSON.stringify(this.#usage);
  }

  /** R2 deletes left to fail, as if R2 were down. */
  #blobDeletesFailing = 0;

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

  holdBlobDeletes(): void {
    this.#hold = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  }

  async blobDeleteHeld(): Promise<void> {
    await this.#hold?.started.promise;
  }

  releaseBlobDelete(): void {
    this.#hold?.release.resolve();
    this.#hold = undefined;
  }

  age(ms: number): void {
    this.sql.all("UPDATE notes SET deletedAt = deletedAt - ? WHERE deletedAt IS NOT NULL", ms);
    this.sql.all("UPDATE blobs_gone SET at = at - ?", ms);
  }

  crash(): void {
    this.ctx.abort("test crash");
  }

  dieHandling(n: number): void {
    this.#dieAt = n;
  }

  override webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (this.#dieAt === 0 || --this.#dieAt > 0) return super.webSocketMessage(ws, data);
    const dying = Object.assign(ws, { send: () => this.crash() });
    return super.webSocketMessage(dying, data);
  }

  proposals(): Array<string> {
    return this.sql
      .all<{ id: string }>("SELECT id FROM proposals WHERE status = 'open' ORDER BY id")
      .map((row) => row.id);
  }

  #onceRead: "hide" | "unseat" | "role" | undefined;

  /** Has an owner do this right after a member next reads a project: hide it, remove them, or change their role. */
  onceRead(then: "hide" | "unseat" | "role"): void {
    this.#onceRead = then;
  }

  override project(...args: Parameters<Base["project"]>): ReturnType<Base["project"]> {
    const said = super.project(...args);
    const then = this.#onceRead;
    if (!then || !said || !("rev" in said)) return said;
    this.#onceRead = undefined;
    const { member } = args[1];
    const rev = member.rev + 1;
    if (then === "unseat") this.unseat({ ...member, rev });
    else if (then === "role") this.seat({ ...member, role: "editor", rev });
    else {
      const hide = { op: "classify", noteId: said.project, baseRev: said.rev, class: "sensitive" } as const;
      const { status } = this.mutate(hide, { actor: "human" });
      if (status !== "applied") throw new Error(`The project didn't turn owners-only: ${status}`);
    }
    return said;
  }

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

  #slowSend: { held: PromiseWithResolvers<void>; fail: PromiseWithResolvers<never> } | undefined;

  /** Has the queue for slow jobs be down: each send waits for `failSlowSend`, then fails, as every later one does. */
  holdSlowSend(): void {
    const gate = { held: Promise.withResolvers<void>(), fail: Promise.withResolvers<never>() };
    this.#slowSend = gate;
    const sendBatch = () => {
      gate.held.resolve();
      return gate.fail.promise;
    };
    this.env = { ...this.env, FILE_JOBS: { ...this.env.JOBS, sendBatch } };
  }

  async slowSendHeld(): Promise<void> {
    await this.#slowSend?.held.promise;
  }

  failSlowSend(): void {
    this.#slowSend?.fail.reject(new Error("The queue is down"));
  }

  failIndex(noteId: string): void {
    this.sql.all("UPDATE jobs SET status = 'failed' WHERE kind = 'index' AND noteId = ?", noteId);
  }

  jobs(): Array<Job> {
    return this.sql.all<Job>("SELECT * FROM jobs ORDER BY id");
  }

  async beforeReminders(): Promise<void> {
    const [note] = this.sql.all<{
      id: string;
      path: string;
      raw: string;
      fm: string;
      rev: number;
      hash: string;
      seq: number;
      class: NoteClass;
    }>("SELECT id,path,raw,fm,rev,hash,seq,class FROM notes");
    if (!note) throw new Error("Expected a seeded note");
    await this.ctx.storage.deleteAll();
    const beforeReminders = 21;
    migrate(this.sql, { to: beforeReminders });
    this.sql.all(
      "INSERT INTO notes (id,path,raw,fm,rev,hash,seq,class) VALUES (?,?,?,?,?,?,?,?)",
      note.id,
      note.path,
      note.raw,
      note.fm,
      note.rev,
      note.hash,
      note.seq,
      note.class,
    );
    this.sql.all("INSERT OR REPLACE INTO meta (key,value) VALUES ('index',?)", INDEX_VERSION);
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

  noteRaw(noteId: string): string | null {
    return getNote(this.sql, noteId)?.raw ?? null;
  }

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

  sign(items: ReadonlyArray<PlanItem>): string {
    const signed = { credentialId: "test-passkey", counter: 0, assertion: "{}" };
    const approved = recordApproval(this.sql, items, signed, Date.now());
    if ("error" in approved) throw new Error(approved.error);
    return approved.approvalId;
  }

  connectionFor(oauthClientId: string): Connection | null {
    return oauthConnection(this.sql, oauthClientId) ?? null;
  }

  /** What an app and the person do in turn, played inside the record: a property's steps are a round trip each from outside. */
  async playApps(steps: ReadonlyArray<AppStep>) {
    const seen = [];
    for (const { app, does } of steps) {
      let allowed: boolean | undefined;
      const answer = does === "calls" ? await this.tool({ oauthClientId: app }, "describe", {}) : undefined;
      if (does === "is disconnected") this.disconnectApp(app);
      if (does === "is let back") allowed = this.allowApp(app);
      const connection = this.connectionFor(app);
      if (does === "is raised" && connection) {
        const plan = { ...connection, connectionId: connection.id, level: "write", sensitive: true } as const;
        const signature = { credentialId: "session-1", counter: 0, assertion: "{}" };
        const raised = this.grant(plan, { challenge: grantHash(plan), signature });
        if ("error" in raised) throw new Error(raised.error);
      }
      const now = this.connectionFor(app);
      seen.push({
        ok: answer?.ok,
        error: answer && !answer.ok ? answer.error : undefined,
        allowed,
        connection: now && { level: now.level, sensitive: now.sensitive },
        blocked: this.blockedApps().map((blocked) => blocked.oauthClientId),
      });
    }
    return seen;
  }

  setGrants(connectionId: string, grants: Pick<Connection, "level" | "sensitive" | "holdDays">): void {
    this.sql.all(
      "UPDATE connections SET level = ?, sensitive = ?, holdDays = ?, rev = rev + 1 WHERE id = ?",
      grants.level,
      grants.sensitive ? 1 : 0,
      grants.holdDays,
      connectionId,
    );
  }

  setManifest(yaml: string): void {
    this.sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", yaml);
  }

  expireFileTokens(): void {
    this.sql.all("UPDATE file_tokens SET expiresAt = 0");
  }

  async key(): Promise<Uint8Array> {
    return dataKey(this.sql, await this.vaultKeys());
  }

  wrappedDataKey(): Record<string, string> {
    return Object.fromEntries(
      this.sql
        .all<{ key: string; value: string }>(
          "SELECT key, value FROM meta WHERE key IN ('dataKey', 'vaultKeyId')",
        )
        .map((row) => [row.key, row.value]),
    );
  }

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

  nextLink(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#links.push(resolve));
  }

  nextProfile(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#profiles.push(resolve));
  }

  nextLookup(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#lookups.push(resolve));
  }

  vectorModels(): Array<string> {
    return this.sql
      .all<{ model: string }>("SELECT model FROM vectors ORDER BY chunkId")
      .map((row) => row.model);
  }

  nextFileInstall(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#files.push(resolve));
  }

  nextInstall(): Promise<"installed" | "dropped"> {
    return new Promise((resolve) => void this.#waiting.push(resolve));
  }
}

const fakeSession =
  (request: Request, env: Env): SignedIn =>
  async () => {
    const user = /(?:^|; )user=([\w-]+)/.exec(request.headers.get("cookie") ?? "")?.[1];
    if (user === undefined) return undefined;
    return {
      userId: user,
      email: async () => "nadia.karim@example.edu",
      baseId: env.BASE.idFromName(user).toString(),
    };
  };

/** "Help improve Kipi" events the site routes took, in place of Neon. */
const siteUsage: Array<UsageEvent> = [];

/** The checks the fake site session has let through, as `<user> <change>`: each counts once. */
const taken = new Set<string>();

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
      usage: {
        add: async (_, events) => void siteUsage.push(...events),
        set: async () => {},
        state: async () => ({ on: true, events: siteUsage.length }),
      },
    };
  };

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

const FIXTURE_PROFILE = "01M7E81W00NTC6KVRWAZQ5KQMG";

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
    if (pathname === "/cli/health") return cliHealth(request, env);
    if (pathname === "/cli/files" || pathname.startsWith("/cli/files/")) return cliFiles(request, env);
    return new Response("Not found", { status: 404 });
  },
};
