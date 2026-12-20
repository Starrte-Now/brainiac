import { createHash } from "node:crypto";
import {
  activity,
  selectNotes,
  onboardingActivity,
  allowApp,
  authenticate,
  blockApp,
  blockedApps,
  isBlocked,
  callTool,
  questionOf,
  readsSecrets,
  canSee,
  changesSince,
  classifyFile,
  dataKey,
  getFile,
  inBackground,
  installFile,
  installLookup,
  installLink,
  linkedOrcid,
  linkOrcid,
  unlinkOrcid,
  installProfile,
  linkWork,
  profileWork,
  requestChecks,
  repoDeleted,
  syncRepos,
  listDeleted,
  listFiles,
  manifestOf,
  mintFileToken,
  mayClear,
  photoFor,
  photoImages,
  readText,
  recordUpload,
  refuseUpload,
  rewrapDataKey,
  sealFile,
  shareFile,
  takeFileToken,
  unseal,
  viewFile,
  dismissFill,
  forgetSecret,
  listSecrets,
  pendingFills,
  releaseFill,
  saveSecret,
  draftRendering,
  packetOf,
  connect,
  connectionOf,
  decide,
  digest,
  emails,
  setEmail,
  samplesOf,
  setSharing,
  sharing,
  pending,
  proposalsRev,
  filesRev,
  disconnect,
  getConnection,
  allowScope,
  grant,
  grantHash,
  handoff,
  notePrivacy,
  listNotes,
  retryFile,
  mintToken,
  oauthConnection,
  PERSON,
  principalOf,
  releaseDue,
  restrict,
  search,
  withdraw,
  openReview,
  planHash,
  recordApproval,
  decline,
  waitingItems,
  waitingPlans,
  startReview,
  blobGone,
  blobsDue,
  approvalsFor,
  currentSeq,
  doSql,
  dueJobs,
  EMBED_MODEL,
  embedText,
  finishJob,
  getNote,
  jobInput,
  manifestVersion,
  markDispatched,
  migrate,
  mutate,
  mutateAll,
  nextWake,
  overLimit,
  planOf,
  purge,
  putChunks,
  reindex,
  retryBlob,
  schemaVersion,
  serve,
  setBilling,
  setPlan,
  undoRun,
  installReminders,
  reminderWork,
  archivePieces,
  cancelExport,
  claimExport,
  cleanedExport,
  downloadableExport,
  encryptExport,
  expireExports,
  exportInventory,
  exportHolds,
  exportKey,
  exportProgress,
  exportsToClean,
  exportState,
  exportUpload,
  failExport,
  finishExport,
  requestExport,
  retryCleanup,
  storedSnapshot,
  validRecipient,
  stillBuilding,
  streamOf,
} from "@kipi/base";
import type { Sample } from "@kipi/base";
import type {
  BlockedApp,
  Work,
  Repo,
  Synced,
  VaultKeys,
  Classified,
  FillView,
  Released,
  SavedSecret,
  SecretInput,
  SecretView,
  Digest,
  Rendering,
  FileToken,
  Extracted,
  FileView,
  Found,
  LinkSeen,
  Snapshot,
  LinkWork,
  Uploaded,
  Email,
  Answer,
  Observed,
  Approved,
  WaitingPlan,
  ChunkInput,
  Connection,
  Context,
  Decided,
  Pending,
  Forbidden,
  GrantPlan,
  Granted,
  Handoff,
  NotePrivacy,
  Signable,
  Mutation,
  MutationResult,
  NoteRow,
  Opened,
  PlanState,
  PlanView,
  Principal,
  Disclosed,
  Results,
  Sql,
  ProfileSeen,
  ProfileWork,
  Reminder,
  Waiting,
  Signature,
  ExportView,
  Inventory,
  ExportRequested,
} from "@kipi/base";
import { decodeClientMessage } from "@kipi/core";
import { DEV_CLIENT } from "./mcp/resource.ts";
import type { Selection, DeletedNote, Manifest, PlanItem, ServerMessage } from "@kipi/core";
import { DurableObject } from "cloudflare:workers";
import { Client } from "pg";

import { polarApp } from "./billing.ts";
import { uploadParts } from "./export-upload.ts";
import type { PacketFiles, PacketParts } from "./drafts.ts";
import type { Env } from "./env.ts";
import type { Models } from "./jobs.ts";
import type { Db } from "./registry.ts";
import { connectionTag, samplesIn } from "./samples.ts";
import type { Samples } from "./samples.ts";
import { clientOf, writeEvents } from "./telemetry.ts";
import type { Dataset, Embed } from "./telemetry.ts";

const RETRY_MS = 60_000;
/** How often a long export's build stops to send due jobs. */
const DISPATCH_EVERY_MS = 15_000;
/** The person canceled the export being built. */
class Canceled extends Error {}

/**
 * Who a sync socket speaks for: the person, or `connection:<id>`. The Worker's `/sync` route (devices.ts) sets it
 * on the upgrade request from the session or a CLI token, after dropping any the client sent; nothing outside the
 * Worker can reach a DO. What the socket may read, and whether it may write, comes from the connection's own row,
 * read again for every message and push, so narrowing a connection reaches its open sockets at once.
 */
export const ACTOR_HEADER = "x-kipi-actor";

/**
 * The person's passkey check for one change: the `challenge` a first call answered (a plan's hash, or the record's
 * challenge for a secret, a fill or a file), which names the exact change and the state it was asked in, and proof
 * their session signed a passkey challenge handed out for that one change on this record, which the Worker took so
 * no other request can (auth/approval-passkeys.ts `approvalOf`). The record refuses it if the challenge no longer
 * matches, so what they were shown is what lands.
 */
export interface Signed {
  readonly challenge: string;
  readonly signature: Signature;
}

/** What a socket remembers across hibernation. */
interface Socket {
  readonly actor: string;
  /** Set by the socket's hello; a mutate under another id is refused. */
  readonly clientId: string | null;
  readonly attempt?: number;
  readonly supportsSelection?: boolean;
  readonly disclosed?: { readonly digest: string; readonly seq: number };
}

/**
 * What a job works on, for the jobs consumer: a note to index, a file to extract (and index once cleared), or a
 * paper's DOI to look up, a profile to read, or a saved link to check. A lookup leaves with the DOI alone, a
 * profile read with its link (and for Google Scholar, paper titles), and a link check with its address, never the
 * note. A reminder leaves as the email's words, which name only normal notes.
 */
export type JobWork =
  | { readonly kind: "index"; readonly note: NoteRow }
  | { readonly kind: "doi"; readonly doi: string }
  | { readonly kind: "drift"; readonly work: ProfileWork }
  | { readonly kind: "link"; readonly work: LinkWork }
  | { readonly kind: "remind"; readonly reminder: Reminder }
  | {
      readonly kind: "file";
      readonly sha256: string;
      readonly mime: string;
      readonly fileKind: string | null;
      readonly bytes: Uint8Array;
      /** Whether to embed its pages: it is cleared if the checks come out clean. */
      readonly embed: boolean;
      /** Whether the person consented to search its text if it shows more than that text (`textConsent`). */
      readonly consent: boolean;
    };

/** What the outbox puts on the jobs queue: the record (this DO's own id, never from a request) and the job. */
export interface JobMessage {
  readonly base: string;
  readonly jobId: string;
}

/** Who asks for a change. Set by the transport from the session or token, never from the request body. */
export interface Caller {
  /** For the person on the site; a connection's actor is always `connection:<id>`. */
  readonly actor: string;
  /**
   * The connection a tool call comes through (a CLI token's, or an MCP client's consent): its level, sensitive
   * scope and hold window apply. Absent only on the site's session route, which speaks for the person.
   */
  readonly connectionId?: string;
  readonly runId?: string;
  /** An approval the person gave for this exact change (from `approve`); used up when the change lands. */
  readonly approvalId?: string;
  /** A review session the person opened (`openReview`) over the notes this change touches. */
  readonly review?: string;
}

/**
 * One instance per person's record: the authority for its notes, its change feed and its job dispatcher.
 * Every change goes through `mutate`, `undoRun` or a sync client's `mutate` message (`@kipi/base`), one
 * SQL transaction each with no I/O; each one is pushed to every sync socket, and follow-up work leaves
 * through the jobs outbox, dispatched by the alarm.
 */
export class Base extends DurableObject<Env> {
  protected readonly sql: Sql;
  /** Dev scenarios waiting for the index consumer, never for a search result. */
  readonly #indexWaiters = new Set<() => void>();
  /**
   * R2 work running on a blob, by its key: an upload's or snapshot's put through its recording, or a purged blob's
   * delete. Blobs are named by their bytes, so a delete must never land between a re-upload's put and its row.
   */
  readonly #blobWork = new Map<string, Promise<void>>();
  /** The record's data key, unwrapped once per instance; reading the vault key is the only I/O it costs. */
  #dataKey: Promise<Uint8Array> | undefined;
  /** The proposals and files counters the person's sockets last heard about (`proposalsRev`, `filesRev`). */
  #heard: Record<"proposals" | "files", number>;
  /** The manifest version every socket last heard about (`manifestVersion`). */
  #manifest: number;
  // Scoped sockets have a private sequence. After hibernation the next push replaces their snapshot.
  readonly #disclosed = new WeakMap<WebSocket, Disclosed>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = doSql(ctx.storage);
    // Every wake: a record migrates the first time it is used after a deploy, and re-indexes in the background
    // when chunking or the embedding model changed. A migration can add background work (expiry reminders), so the
    // alarm is re-armed after one; the weekly questions email wakes every record, so none waits longer than a week.
    const { from, to } = migrate(this.sql);
    this.#heard = { proposals: proposalsRev(this.sql), files: filesRev(this.sql) };
    this.#manifest = manifestVersion(this.sql);
    if (reindex(this.sql) || from !== to) this.wake();
    // Plan limits apply only on a stage that can take payment (billing.ts), so nobody is refused before Pro exists.
    setBilling(this.sql, polarApp(env) !== undefined);
    // While a rotation runs (infra/README.md#rotating-the-vault-key), the record moves its data key onto the new
    // vault key the first time it wakes, off the request it woke for.
    if (env.VAULT_KEY_PREVIOUS)
      this.rewrapDataKey().catch((error: unknown) =>
        console.error("vault key rewrap failed", { error: String(error) }),
      );
  }

  schemaVersion(): number {
    return schemaVersion(this.sql);
  }

  /** The record's plan and what it holds, for the account page. */
  plan(): PlanView {
    return planOf(this.sql, Date.now());
  }

  /** Polar's word on the plan (billing.ts), from its signed webhook; an older word arriving late changes nothing. */
  setPlan(state: PlanState): boolean {
    return setPlan(this.sql, state);
  }

  /** The caller as the record knows it: a connection's grants come from its own table, never the caller. */
  private context(caller: Caller): Context | Forbidden {
    const { connectionId, ...rest } = caller;
    const now = Date.now();
    if (connectionId === undefined) return { ...rest, now };
    const connection = getConnection(this.sql, connectionId);
    if (!connection) return { status: "forbidden", reason: "This connection was disconnected." };
    return { ...rest, actor: `connection:${connection.id}`, connection, now };
  }

  mutate(mutation: Mutation, caller: Caller): MutationResult {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const result = mutate(this.sql, mutation, ctx);
    this.changed(before);
    return result;
  }

  /**
   * The dev seed (dev.ts): creates `mutations` as one change, all or none, only while the record holds no notes, so
   * it never adds to a record someone uses. One synchronous call, so two seeds at once can't interleave.
   */
  seedIfEmpty(
    mutations: ReadonlyArray<Mutation>,
    caller: Caller,
  ): ReturnType<typeof mutateAll> | { readonly status: "notEmpty"; readonly notes: number } {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const notes = listNotes(this.sql).length;
    if (notes > 0) return { status: "notEmpty", notes };
    const before = currentSeq(this.sql);
    const result = mutateAll(this.sql, mutations, ctx);
    this.changed(before);
    return result;
  }

  undoRun(runId: string, caller: Caller): ReturnType<typeof undoRun> {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const result = undoRun(this.sql, runId, ctx);
    this.changed(before);
    return result;
  }

  /** Live notes the caller may see: a connection sees sensitive ones only with the scope granted. */
  notes(caller: Caller): Array<NoteRow> | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    return listNotes(this.sql).filter((note) => canSee(ctx.connection, note));
  }

  /**
   * One MCP tool call, as the connection it comes through: an MCP client's, found by its OAuth client id (and
   * connected at the floor on its first call), or the CLI connection whose token the Worker checked here. Which
   * record answers is the Worker's choice from the token; nothing in the call names one. A background call
   * (nobody there) runs narrowed: normal notes only, and every change waits for the person. A call that asks a
   * question (`questionOf`) has it embedded first, and one that reads secrets (`readsSecrets`) gets the data key;
   * its grants are read after both, so a scope narrowed while the model works applies to the answer.
   */
  async tool(
    via: ({ readonly oauthClientId: string } | { readonly connectionId: string }) & {
      readonly background?: boolean;
      /** The site's origin the call came in on, for the links an answer gives the person. */
      readonly origin?: string;
    },
    name: string,
    args: unknown,
  ): Promise<Answer> {
    if ("oauthClientId" in via && isBlocked(this.sql, via.oauthClientId))
      return {
        ok: false,
        error: `The person disconnected this app from their record. They can let it back in on ${via.origin ?? "the site"}/account.`,
      };
    const found =
      "oauthClientId" in via
        ? this.addConnection(
            { kind: "oauth", oauthClientId: via.oauthClientId },
            this.env.STAGE !== "prod" && via.oauthClientId === DEV_CLIENT
              ? undefined
              : { notes: [], folders: [], types: [] },
          )
        : getConnection(this.sql, via.connectionId);
    if (!found) return { ok: false, error: "This connection was disconnected." };
    const question = questionOf(name, args);
    const embedded = question === undefined ? undefined : await this.#embed(question);
    const vector = embedded?.vector;
    // Only a call that reads secrets has the record's data key, so no other call can unseal one.
    const key =
      found.directReads && !via.background && readsSecrets(name, args) ? await this.dataKey() : undefined;
    // Read again after embedding or loading the key, by id: a grant narrowed meanwhile applies, and an app disconnected meanwhile
    // stays disconnected (`connect` would make it a new connection).
    const now = Date.now();
    const connection =
      question === undefined && key === undefined ? found : getConnection(this.sql, found.id);
    if (!connection) return { ok: false, error: "This connection was disconnected." };
    const before = currentSeq(this.sql);
    const observed: Array<Observed> = [];
    const answer = callTool(this.sql, name, args, {
      actor: `connection:${connection.id}`,
      connection,
      now,
      observe: (event) => observed.push(event),
      ...(via.background && { background: true }),
      ...(vector && { vector }),
      ...(key && { key }),
      ...(via.origin !== undefined && { origin: via.origin }),
    });
    this.changed(before);
    this.env.USAGE?.writeDataPoint({
      indexes: [this.ctx.id.toString()],
      blobs: ["tool", name],
      doubles: [1],
    });
    if (observed.length > 0)
      this.#share(observed, {
        now,
        question: question ?? "",
        client: clientOf(connection),
        conn: connectionTag(this.ctx.id.toString(), connection.id),
      });
    if (observed.length > 0)
      writeEvents(this.telemetry(), this.ctx.id.toString(), observed, {
        embed: embedded?.embed ?? "skipped",
        embedMs: embedded?.ms ?? 0,
        question: question ?? "",
        client: clientOf(connection),
      });
    return answer.ok && answer.attach !== undefined ? this.#withPhoto(answer, via) : answer;
  }

  /**
   * Sends a call's searches as "Help improve search" samples (packages/base sharing.ts), while it's on, after the
   * answer: Neon is never awaited on a tool call, and a sample that fails to go is only logged.
   */
  #share(observed: ReadonlyArray<Observed>, call: Parameters<typeof samplesOf>[2]): void {
    const { on, rev } = sharing(this.sql);
    const store = on ? this.samples() : undefined;
    let samples: Array<Sample> = [];
    try {
      samples = store ? samplesOf(this.sql, observed, call) : [];
    } catch (error) {
      // A sample is never worth failing the call it describes.
      console.error("search samples weren't made", error);
    }
    if (!store || samples.length === 0) return;
    this.ctx.waitUntil(
      store.add(this.ctx.id.toString(), rev, samples).catch((error: unknown) => {
        console.error("search samples weren't kept", error);
      }),
    );
  }

  /**
   * A `photos` answer with the photo or scan it names, read from R2 and opened, as images. The bytes are read after the call decided
   * it may have them, so it is decided again by the connection's row as it is now: a share the person turned off,
   * or a grant narrowed, while R2 answered holds.
   */
  async #withPhoto(
    answer: Extract<Answer, { readonly ok: true }>,
    via: Parameters<Base["tool"]>[0],
  ): Promise<Answer> {
    const { attach, ...rest } = answer;
    const file = attach && getFile(this.sql, attach.sha256);
    if (!attach || !file) return { ok: false, error: "That photo is gone." };
    const [key, object] = await Promise.all([this.dataKey(), this.env.BLOBS.get(file.r2Key)]);
    if (!object) throw new Error(`The record's file ${file.sha256} is missing from R2.`);
    const bytes = unseal(key, new Uint8Array(await object.arrayBuffer()), `file:${file.sha256}`);
    const connection =
      "oauthClientId" in via
        ? oauthConnection(this.sql, via.oauthClientId)
        : getConnection(this.sql, via.connectionId);
    const still =
      connection && photoFor(this.sql, via.background ? inBackground(connection) : connection, attach.noteId);
    if (!still || "error" in still || still.file.sha256 !== file.sha256)
      return { ok: false, error: still && "error" in still ? still.error : "That photo is gone." };
    const shown = photoImages(still.view.mime, bytes);
    if ("error" in shown) return { ok: false, error: shown.error };
    const value = {
      photo: still.view,
      untrusted: true,
      ...(shown.left !== undefined && { left: shown.left }),
    };
    return { ...rest, value, images: shown.images };
  }

  /**
   * The person disconnects an MCP client (the account page): its connection ends, and the record refuses it until
   * `allowApp`, whatever tokens it still holds.
   */
  disconnectApp(oauthClientId: string): void {
    const ended = blockApp(this.sql, oauthClientId, Date.now());
    if (ended) this.resync(ended.id, 4001, "This connection was disconnected.");
  }

  /** The person lets a disconnected app back in, to connect again from the floor. */
  allowApp(oauthClientId: string): boolean {
    return allowApp(this.sql, oauthClientId);
  }

  /** The apps the person disconnected and hasn't let back in, for the account page. */
  blockedApps(): Array<BlockedApp> {
    return blockedApps(this.sql);
  }

  /** The record's manifest (its types and their fields), for the site's forms; null until it has one. */
  manifest(): Manifest | null {
    return manifestOf(this.sql) ?? null;
  }

  /**
   * This week's email of questions (packages/base/src/questions.ts), for the Worker's weekly cron to send to the
   * record's owner; `undefined` when there is nothing to send. A sensitive question is only counted.
   */
  questionDigest(): Digest | undefined {
    return digest(this.sql, Date.now());
  }

  /**
   * Which emails go out (packages/base/src/emails.ts), the weekly questions and expiry reminders, after turning
   * `email` on or off if given. Each has its own switch, and only the site's session route changes one.
   */
  emails(email?: Email, on?: boolean): Record<Email, boolean> {
    if (email !== undefined && on !== undefined) setEmail(this.sql, email, on);
    return emails(this.sql);
  }

  /**
   * "Help improve search": whether the record's searches go to the Kipi team as redacted samples, and how many
   * are kept now, after turning it on or off if asked (packages/base sharing.ts). Only the site's session route may
   * call this. Off holds at once and deletes every sample kept; on again needs the person's passkey over the
   * `challenge` a first call returns. Neon is told either way, so asking again mends a change it missed.
   */
  async searchSharing(
    caller: Caller,
    change?: { readonly on: boolean; readonly signed?: Signed },
  ): Promise<
    | { readonly on: boolean; readonly samples: number }
    | { readonly status: "needsApproval"; readonly challenge: string }
    | { readonly error: string }
    | Forbidden
  > {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you can change that." };
    const changed = change ? setSharing(this.sql, change.on, ctx.now, change.signed) : sharing(this.sql);
    if ("status" in changed || "error" in changed) return changed;
    const store = this.samples();
    const id = this.ctx.id.toString();
    if (!store) return { on: changed.on, samples: 0 };
    try {
      if (change) await store.set(id, changed.on ? changed.rev : null);
      return { on: changed.on, samples: await store.count(id) };
    } catch (error) {
      console.error("search sharing", error);
      return {
        error: changed.on
          ? "Couldn't reach where samples are kept. Try again."
          : "It's off, but the samples already shared weren't deleted yet. Try again.",
      };
    }
  }

  /**
   * A saved Draft as Typst source, for the site's download route (the person's session only): it renders only
   * while every claim in it matches the record.
   */
  draftRendering(id: string): Rendering | { readonly error: string } {
    return draftRendering(this.sql, id, Date.now());
  }

  /**
   * An application's packet for the site's download route (the person's session only): its drafts as Typst
   * source and its cleared files' bytes, in the packet's order, and what the person adds by hand.
   */
  async packet(id: string): Promise<PacketFiles> {
    const packet = packetOf(this.sql, id, Date.now());
    if ("error" in packet) return packet;
    const key = await this.dataKey();
    const parts: PacketParts = [];
    const missing = [...packet.missing];
    // One file at a time, so only one sealed copy is in memory beside what the zip will hold.
    for (const part of packet.parts) {
      if (part.kind === "draft") {
        parts.push({ name: part.name, source: part.source });
        continue;
      }
      const object = await this.env.BLOBS.get(part.file.r2Key);
      if (!object) {
        // A bug, not a state: logged, and the packet still goes out with the file listed for the person.
        console.error("packet file missing from R2", part.file.sha256);
        missing.push({
          name: part.name,
          why: "is missing from storage: download it from the site, or upload it again",
        });
        continue;
      }
      const sealed = new Uint8Array(await object.arrayBuffer());
      parts.push({ name: part.name, bytes: unseal(key, sealed, `file:${part.file.sha256}`) });
    }
    return { name: packet.name, parts, missing };
  }

  /**
   * The person asks for their profiles to be checked for drift (packages/base/src/profiles.ts). Only the site's
   * signed-in person reaches it: a check is paid, so no connection starts one.
   */
  checkProfiles(): { readonly checking: number; readonly cached: number } {
    const asked = requestChecks(this.sql, Date.now());
    this.wake();
    return asked;
  }

  // The GitHub connector (connectors/github.ts reads GitHub; packages/base/src/github.ts decides). The Worker calls
  // these for an installation the record's owner linked, never from a request that names the record.

  /** What GitHub says about some repos: projects' `synced:` blocks refresh, new repos become proposals. */
  githubRepos(repos: ReadonlyArray<Repo>): Synced {
    const before = currentSeq(this.sql);
    const result = syncRepos(this.sql, repos, Date.now());
    this.changed(before);
    return result;
  }

  /** A repo deleted on GitHub: its project keeps its snapshot, marked archived. */
  githubRepoDeleted(repoId: string): void {
    const before = currentSeq(this.sql);
    repoDeleted(this.sql, repoId, Date.now());
    this.changed(before);
  }

  // The ORCID connector (connectors/orcid.ts proves the iD; packages/base/src/orcid.ts decides). Only the Worker's
  // ORCID routes call these, for the signed-in owner, with an iD from ORCID's own answer.

  /** Links the iD ORCID proved: its works become proposals, and every paper is looked up again for its position. */
  linkOrcid(orcid: string, works: ReadonlyArray<Work>): { readonly proposed: number } {
    const before = currentSeq(this.sql);
    const result = linkOrcid(this.sql, orcid, works, Date.now());
    this.changed(before);
    return result;
  }

  /** Forgets the linked iD; papers are looked up again without it. */
  unlinkOrcid(): void {
    unlinkOrcid(this.sql, Date.now());
    this.wake();
  }

  /** The linked ORCID iD, for the account page. */
  orcid(): string | null {
    return linkedOrcid(this.sql) ?? null;
  }

  /**
   * Search over the families the caller may see (`search` in @kipi/base). The question is embedded here, in
   * the cloud, so a laptop online gets the same ranking by forwarding its call; when Workers AI can't embed it,
   * the answer is keyword-only and says so.
   */
  async search(text: string, caller: Caller): Promise<Results | Forbidden> {
    const asked = this.context(caller);
    if ("status" in asked) return asked;
    const embedded = await this.#embed(text);
    // Read again after the model call: a grant narrowed meanwhile applies to this answer.
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const vector = embedded.vector;
    return search(this.sql, principalOf(ctx.connection), text, { ...(vector && { vector }), now: ctx.now });
  }

  /** Where "Help improve search" samples are kept (samples.ts): Neon, through Hyperdrive, a connection a query. */
  protected samples(): Samples | undefined {
    const { HYPERDRIVE } = this.env;
    const db: Db = {
      async query<Row>(text: string, values: Array<unknown>) {
        const client = new Client({ connectionString: HYPERDRIVE.connectionString });
        await client.connect();
        try {
          const { rows } = await client.query<Row & object>(text, values);
          return { rows };
        } finally {
          await client.end();
        }
      },
    };
    return samplesIn(db);
  }

  /** Where search telemetry goes (telemetry.ts); the bench reads it back to show what each search did. */
  protected telemetry(): Dataset | undefined {
    return this.env.SEARCH;
  }

  /** Workers AI, for questions' embeddings (the jobs consumer embeds chunks with its own). */
  protected models(): Pick<Models, "run"> | undefined {
    return this.env.AI;
  }

  /**
   * The question's embedding with `EMBED_MODEL`, and how getting it went for telemetry: `skipped`, with no vector,
   * when there is no question or nothing to compare it with (a record not embedded yet doesn't wait on the model for
   * a keyword-only answer), `failed` when Workers AI is missing or fails.
   */
  async #embed(text: string): Promise<{ vector?: Array<number>; embed: Embed; ms: number }> {
    if (text.trim() === "") return { embed: "skipped", ms: 0 };
    const embedded = this.sql.all("SELECT 1 FROM vectors WHERE model = ? LIMIT 1", EMBED_MODEL);
    if (embedded.length === 0) return { embed: "skipped", ms: 0 };
    const start = Date.now();
    const models = this.models();
    if (!models) return { embed: "failed", ms: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        models.run(EMBED_MODEL, { input: [embedText("query", text)] }),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), 5_000);
        }),
      ]);
      const vector = answer?.data?.[0]?.embedding;
      const ms = Date.now() - start;
      return vector ? { vector, embed: "ok", ms } : { embed: "failed", ms };
    } catch (error) {
      console.error("question embedding failed", error);
      return { embed: "failed", ms: Date.now() - start };
    } finally {
      clearTimeout(timer);
    }
  }

  // Proposals. A connection may withdraw its own; only the site's session route may decide one.

  withdraw(proposalId: string, caller: Caller): Decided {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = withdraw(this.sql, proposalId, ctx);
    this.wake();
    return result;
  }

  /** The open proposals the caller may see, with what each would change: the site's list to decide from. */
  listProposals(caller: Caller): Array<Pending> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : pending(this.sql, principalOf(ctx.connection));
  }

  decide(proposalId: string, decision: "accept" | "reject", caller: Caller): Decided {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const result = decide(this.sql, proposalId, decision, ctx);
    this.changed(before);
    return result;
  }

  // Connections. Only the site's session routes may call these, for the record's owner; the Worker routes a CLI
  // token to its record by the id inside it (`tokenBase`), and `authenticate` decides whether it is good.

  /** A new connection at the floor (propose, no sensitive notes, a 3-day hold), or an MCP client's existing one. */
  // Not `connect`: a Durable Object's `connect` is its TCP socket handler.
  addConnection(input: Parameters<typeof connect>[1], selection?: Selection): Connection {
    const now = Date.now();
    const connection = connect(this.sql, input, now, selection);
    // A new one shows on every open file's page, as one more agent the file could reach.
    if (connection.createdAt === now) this.#toPerson("files");
    return connection;
  }

  /** Owner session only. Send just what the picker shows, never the notes’ bodies. */
  selectionOptions(id?: string) {
    const connection = id ? getConnection(this.sql, id) : undefined;
    if (id && !connection) return null;
    return {
      selection: connection?.selection ?? null,
      rev: connection?.rev,
      sensitive: connection?.sensitive ?? false,
      notes: this.sql.all<Pick<NoteRow, "id" | "path" | "title" | "type" | "class">>(
        "SELECT id,path,title,type,class FROM notes WHERE deletedAt IS NULL ORDER BY path",
      ),
    };
  }

  selectNotes(id: string, rev: number, selection: Selection | null, signed?: Signed): Signable {
    const result = selectNotes(this.sql, id, rev, selection, signed);
    if ("connection" in result) this.resync(id);
    return result;
  }

  /** A new token for a CLI connection, naming this record. Shown once. */
  mintToken(connectionId: string): string {
    return mintToken(this.sql, this.ctx.id.toString(), connectionId, Date.now());
  }

  authenticate(token: string): Connection | null {
    return authenticate(this.sql, token, Date.now()) ?? null;
  }

  /** `kipi login`: a new CLI connection at the floor and its token, for the person's session route. Shown once. */
  login(selection?: Selection): string {
    return this.mintToken(this.addConnection({ kind: "cli" }, selection).id);
  }

  /** `kipi logout`: ends the connection a CLI token belongs to, closing its sockets. False if the token is no good here. */
  logout(token: string): boolean {
    const connection = authenticate(this.sql, token, Date.now());
    if (connection) this.disconnect(connection.id);
    return connection !== undefined;
  }

  /**
   * Loosens a connection with the person's passkey check for exactly this plan (contract §4, `grantHash`). The plan
   * names the connection's rev.
   */
  grant(plan: GrantPlan, signed: Signed): Granted {
    if (signed.challenge !== grantHash(plan))
      return { error: "This isn't the grant you approved. Approve it again." };
    const result = grant(this.sql, plan, signed.signature);
    // A grant can move or clear waiting releases: the alarm follows them.
    this.wake();
    if ("connection" in result) this.resync(plan.connectionId);
    return result;
  }

  /** Tightens a connection; no passkey needed. */
  restrict(connectionId: string, change: Parameters<typeof restrict>[2]): Granted {
    const result = restrict(this.sql, connectionId, change);
    this.wake();
    if ("connection" in result) this.resync(connectionId);
    return result;
  }

  /**
   * The person changes a connection's access to sensitive notes or direct reads. Only the
   * site's session route may call this. Letting it needs their passkey over the `challenge` a first call returns.
   */
  allowScope(
    connectionId: string,
    scope: "sensitive" | "directReads",
    on: boolean,
    caller: Caller,
    signed?: Signed,
  ): Signable | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you can grant that." };
    const before = getConnection(this.sql, connectionId)?.sensitive;
    const result = allowScope(this.sql, connectionId, scope, on, signed);
    // Its sockets close only when what it may see changed, so they sync again with the new grant.
    if ("connection" in result && result.connection.sensitive !== before) {
      this.wake();
      this.resync(connectionId);
    }
    return result;
  }

  /** How a note's file reaches each of the person's connections, and the prompt that hands it over (`handoff`). */
  handoff(noteId: string, caller: Caller): Handoff | Forbidden | { readonly error: string } {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : handoff(this.sql, noteId, ctx);
  }

  /** Only the owner can inspect old text. A connection's current scopes cannot authorize past content. */
  citedRevision(noteId: string, rev: number, caller: Caller) {
    if (caller.connectionId !== undefined) return null;
    const note = getNote(this.sql, noteId);
    if (!note || note.deletedAt !== null || !canSee(undefined, note)) return null;
    return (
      this.sql.all<{ raw: string }>(
        "SELECT raw FROM revisions WHERE noteId = ? AND rev = ?",
        noteId,
        rev,
      )[0] ?? null
    );
  }

  /** Why a note is sensitive, and which other sensitive notes quote it (`notePrivacy`). */
  notePrivacy(noteId: string, caller: Caller): NotePrivacy | Forbidden | { readonly error: string } {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : notePrivacy(this.sql, noteId, ctx);
  }

  onboardingActivity(): ReturnType<typeof onboardingActivity> {
    return onboardingActivity(this.sql);
  }

  /** Each connection and its most recent tool calls (the audit log), for the person's account page. */
  activity(): ReturnType<typeof activity> {
    return activity(this.sql);
  }

  disconnectLaptop(id: string): boolean {
    if (getConnection(this.sql, id)?.kind !== "cli") return false;
    this.disconnect(id);
    return true;
  }

  disconnect(connectionId: string): void {
    disconnect(this.sql, connectionId);
    this.resync(connectionId, 4001, "This connection was disconnected.");
  }

  /**
   * Closes a connection's open sockets after its grants change. A push re-reads only notes that changed, so a
   * narrowed one would keep notes it may no longer hold; its client says hello again and, its principal having
   * changed, gets a snapshot that names them as withheld.
   */
  private resync(connectionId: string, code = 4002, reason = "This connection's access changed."): void {
    for (const ws of this.ctx.getWebSockets()) {
      const socket: Socket | null = ws.deserializeAttachment();
      if (socket?.actor === `connection:${connectionId}`) ws.close(code, reason);
    }
    // What each file's page says reaches this connection changed too, so the person's open tabs read it again.
    this.#toPerson("files");
  }

  // Approvals. Only the site's session route may call these, with proof the person's session checked a passkey for
  // that one change (`Signed`, from auth/approval-passkeys.ts `approvalOf`); no agent, token or MCP tool reaches them,
  // so none can approve. The site's routes (site.ts) call approve (`/api/approve`), startReview and openReview.

  /**
   * Records the person's passkey check against `planHash(items)`, for the change with that exact effect to cite once
   * as `approvalId`. The items are the ones a `needsApproval` result returned, and the check must be for their hash.
   */
  approve(items: ReadonlyArray<PlanItem>, signed: Signed): Approved {
    if (signed.challenge !== planHash(items))
      return { error: "This isn't the change you approved. Look at it again and approve it." };
    const approved = recordApproval(this.sql, items, signed.signature, Date.now());
    if ("approvalId" in approved)
      // Every sync client (a laptop's daemon, another tab) resends a blocked edit with this plan.
      this.push(() => ({
        type: "approved",
        approvals: [{ planHash: planHash(items), approvalId: approved.approvalId }],
      }));
    return approved;
  }

  /**
   * Approves a plan the record kept waiting (`pend`) for an agent's or another device's change: the items are the
   * record's own, never the page's, so the approval covers exactly what the change will do.
   */
  approveWaiting(approvalId: string, signed: Signed): Approved {
    const items = waitingItems(this.sql, approvalId);
    if (!items) return { error: "This approval isn't waiting any more. Ask again for a new one." };
    return this.approve(items, signed);
  }

  /** The plans waiting for the person's passkey (or the one `approvalId` names), for the site's Approvals page. */
  pendingApprovals(approvalId?: string): Array<WaitingPlan> {
    return waitingPlans(this.sql, approvalId);
  }

  /** The person turns a waiting plan down; false if it wasn't waiting. */
  declineApproval(approvalId: string): boolean {
    return decline(this.sql, approvalId);
  }

  /** A nonce for the person to sign, opening a review session over the notes shown, for them alone. */
  startReview(noteIds: ReadonlyArray<string>, caller: Caller): string {
    return startReview(this.sql, noteIds, caller.actor, Date.now());
  }

  /**
   * Opens a review session with the person's passkey check made for its nonce: 10 minutes of verify, fix and undo on
   * its notes.
   */
  openReview(nonce: string, signed: Signed, caller: Caller): Opened {
    if (signed.challenge !== nonce) return { error: "This isn't the review you approved. Start it again." };
    return openReview(this.sql, nonce, caller.actor, signed.signature, Date.now());
  }

  // The vault (contract §5). Every upload is sealed with the record's data key before it reaches R2 and starts
  // unclassified; only the person confirms what a file is. The site's file routes (files.ts) call these.

  /**
   * Seals a file into R2, then records it, runs the checks over its text and writes its sidecar note, in one
   * transaction after the only awaits. `kind` from the person is their confirmation; from a connection, a
   * suggestion. `name` is the uploader's filename, which only the person is ever shown.
   */
  async upload(
    bytes: Uint8Array,
    input: { readonly mime: string; readonly kind?: string; readonly name?: string },
    caller: Caller,
  ): Promise<Uploaded> {
    const allowed = this.context(caller);
    if ("status" in allowed) return allowed;
    // Refused before anything reaches R2, so a refused upload leaves no blob behind.
    const refused = refuseUpload(allowed, input.kind);
    if (refused) return refused;
    const key = await this.dataKey();
    const { sha256, sealed } = sealFile(key, bytes);
    const r2Key = `blobs/${this.ctx.id.toString()}/${sha256}`;
    // Held through the recording, so a purged blob's delete can't land between this put and its row.
    return this.#onBlob(r2Key, async (): Promise<Uploaded> => {
      if (!getFile(this.sql, sha256)) {
        // A file the plan can't hold, or its sidecar note, never reaches R2.
        const full = overLimit(this.sql, Date.now(), { notes: 1, bytes: bytes.byteLength });
        if (full !== undefined) return { error: full };
        await this.env.BLOBS.put(r2Key, sealed);
        this.env.USAGE?.writeDataPoint({
          indexes: [this.ctx.id.toString()],
          blobs: ["upload", input.mime],
          doubles: [bytes.byteLength],
        });
      }
      // The puts awaited: the connection may have changed meanwhile, so it is loaded again.
      const ctx = this.context(caller);
      if ("status" in ctx) return ctx;
      const before = currentSeq(this.sql);
      const text = readText(bytes, input.mime);
      const upload = {
        sha256,
        r2Key,
        mime: input.mime,
        bytes: bytes.byteLength,
        text,
        ...(input.kind !== undefined && { kind: input.kind }),
        ...(input.name !== undefined && { name: input.name }),
      };
      // Checked again with no await before recording: another upload may have filled the plan while R2 answered.
      const fresh = !getFile(this.sql, sha256);
      if (fresh) {
        const full = overLimit(this.sql, Date.now(), { notes: 1, bytes: bytes.byteLength });
        if (full !== undefined) {
          await this.#dropBlob(r2Key, sha256, sealed);
          return { error: full };
        }
      }
      const result = recordUpload(this.sql, key, upload, ctx);
      this.changed(before);
      // A new file the record didn't keep (a passport's second note past the plan's cap, say) leaves no blob behind.
      if (fresh && "error" in result && !getFile(this.sql, sha256))
        await this.#dropBlob(r2Key, sha256, sealed);
      return result;
    });
  }

  /**
   * Runs `work` once no other work on the same blob is running, so a purged blob's delete and a re-upload of the
   * same bytes never interleave.
   */
  async #onBlob<T>(r2Key: string, work: () => Promise<T>): Promise<T> {
    for (let running = this.#blobWork.get(r2Key); running; running = this.#blobWork.get(r2Key)) await running;
    const done = work();
    const settled = done.then(
      () => undefined,
      () => undefined,
    );
    this.#blobWork.set(r2Key, settled);
    try {
      return await done;
    } finally {
      if (this.#blobWork.get(r2Key) === settled) this.#blobWork.delete(r2Key);
    }
  }

  /**
   * Deletes the blobs of files the purge removed, after it committed. One a re-upload of the same bytes owns again
   * stays; a failed delete is tried again a minute later (`nextWake` follows `blobs_gone`).
   */
  async #dropPurgedBlobs(now: number): Promise<void> {
    await Promise.all(
      blobsDue(this.sql, now).map(({ r2Key, sha256 }) =>
        this.#onBlob(r2Key, async () => {
          // An export being built still reads it: it goes once that export is built, failed or canceled.
          if (exportHolds(this.sql, r2Key)) return retryBlob(this.sql, r2Key, Date.now() + RETRY_MS);
          if (!getFile(this.sql, sha256)) await this.deleteBlob(r2Key);
          blobGone(this.sql, r2Key);
        }).catch((error: unknown) => {
          console.error("blob delete failed", error);
          retryBlob(this.sql, r2Key, Date.now() + RETRY_MS);
        }),
      ),
    );
  }

  /** R2's delete, a seam for tests that make it fail. */
  protected deleteBlob(r2Key: string): Promise<void> {
    return this.env.BLOBS.delete(r2Key);
  }

  /** Deletes a blob the record didn't keep. Blobs are named by their bytes: a same-file upload that recorded while the
   * delete ran, or an export still building from a purged file with these bytes, gets its blob back. */
  async #dropBlob(r2Key: string, sha256: string, sealed: Uint8Array): Promise<void> {
    // Held by an export being built: never gone, even for a moment. The purge deletes it once the export is done.
    if (exportHolds(this.sql, r2Key)) return;
    await this.env.BLOBS.delete(r2Key);
    if (getFile(this.sql, sha256) || exportHolds(this.sql, r2Key)) await this.env.BLOBS.put(r2Key, sealed);
  }

  /** What the caller may know about a file: a connection gets only a summary of one that isn't cleared. */
  file(sha256: string, caller: Caller): FileView | undefined | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const file = getFile(this.sql, sha256);
    return file && viewFile(ctx.connection, file, this.sql);
  }

  /**
   * The person says what a file is. Only the site's session route may call this. Loosening a kind they confirmed
   * before needs their passkey over the `challenge` a first call returns.
   */
  classifyFile(sha256: string, kind: string, caller: Caller, signed?: Signed): Classified {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = classifyFile(this.sql, sha256, kind, ctx, signed);
    // A confirmation can enqueue a file job: the alarm dispatches it.
    this.wake();
    return result;
  }

  /**
   * The person lets their agents see a photo itself, or stops them. Only the site's session route may call this.
   * Letting them needs the person's passkey over the `challenge` a first call returns (contract §4).
   */
  shareFile(sha256: string, on: boolean, caller: Caller, signed?: Signed): Classified {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = shareFile(this.sql, sha256, on, ctx, on ? signed : undefined);
    // Other tabs on this file hear that sharing changed.
    this.wake();
    return result;
  }

  /** The person asks Kipi to read a file again after its reading gave up. */
  retryFile(sha256: string, caller: Caller): ReturnType<typeof retryFile> {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = retryFile(this.sql, sha256, ctx);
    // The job it queues waits for the alarm.
    this.wake();
    return result;
  }

  /** The notes still available to restore, as the caller may see them. */
  deleted(caller: Caller): Array<DeletedNote> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : listDeleted(this.sql, principalOf(ctx.connection), ctx.now);
  }

  /** Every file, as the caller may know it. */
  files(caller: Caller): Array<FileView> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : listFiles(this.sql, ctx.connection);
  }

  /**
   * A single-use token that opens a file's original from the usercontent origin, for the person only. The Worker
   * says whether their session proved a passkey lately (`passkey`), which an unclassified or vault file needs.
   */
  fileToken(
    sha256: string,
    caller: Caller,
    opts: { readonly origin: string; readonly passkey: boolean },
  ): FileToken {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    return mintFileToken(this.sql, this.ctx.id.toString(), sha256, ctx, opts);
  }

  /**
   * The original a file token opens, once: the token is used up before the read, so a second request gets
   * nothing even while the first is still loading. Null for a token that is unknown, used or expired.
   */
  async openFile(
    token: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly origin: string } | null> {
    const taken = takeFileToken(this.sql, token, Date.now());
    if (!taken) return null;
    const { file, origin } = taken;
    const [key, object] = await Promise.all([this.dataKey(), this.env.BLOBS.get(file.r2Key)]);
    if (!object) throw new Error(`The record's file ${file.sha256} is missing from R2.`);
    const bytes = unseal(key, new Uint8Array(await object.arrayBuffer()), `file:${file.sha256}`);
    return { bytes, mime: file.mime, origin };
  }

  // Secrets and the fill path (secrets.ts). Only the site's session routes call these, for the person; an agent asks
  // for a fill with the `fill_form` tool and never gets a value back.

  secrets(caller: Caller): Array<SecretView> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : listSecrets(this.sql, ctx);
  }

  /**
   * The person saves a secret or changes its domain or policy. Letting it fill without asking where it didn't
   * before needs their passkey over the `challenge` a first call returns.
   */
  async saveSecret(input: SecretInput, caller: Caller, signed?: Signed): Promise<SavedSecret> {
    const key = await this.dataKey();
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    return saveSecret(this.sql, key, input, ctx, signed);
  }

  forgetSecret(name: string, caller: Caller): { forgot: boolean } | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : forgetSecret(this.sql, name, ctx);
  }

  /** The fills waiting for the page the person's extension is on. */
  fills(url: string, caller: Caller): Array<FillView> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : pendingFills(this.sql, url, ctx);
  }

  /**
   * The person presses Fill on the page at `url`: the fields' values, once, if the page is on every secret's saved
   * domain. An `ask` secret needs their passkey over the `challenge` a first call returns.
   */
  async fill(fillId: string, url: string, caller: Caller, signed?: Signed): Promise<Released> {
    const key = await this.dataKey();
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    return releaseFill(this.sql, key, fillId, url, ctx, signed);
  }

  dismissFill(fillId: string, caller: Caller): { dismissed: boolean } | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : dismissFill(this.sql, fillId, ctx);
  }

  // Exports of the whole record (export.ts, docs/user/backup.md). Only the site's session route reaches these: no
  // connection, agent or laptop can ask for one.

  /**
   * What an export would hold now, the latest export's state, and when the last backup was taken. While one builds,
   * the page polls this and shows no inventory, so none is counted.
   */
  exportStatus(caller: Caller):
    | {
        readonly inventory: Inventory | null;
        readonly current: ExportView | null;
        readonly lastBackup: { readonly at: number; readonly seq: number } | null;
      }
    | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    if (ctx.connection) return { status: "forbidden", reason: "Only you can export your record." };
    expireExports(this.sql, ctx.now);
    this.wake();
    const state = exportState(this.sql);
    return {
      inventory: state.current?.status === "building" ? null : exportInventory(this.sql),
      ...state,
    };
  }

  /**
   * The person asks for an export encrypted to the age key `recipient`: the challenge and what it would hold first,
   * then with their passkey over it the snapshot, copied into the record's own storage in the approval's
   * transaction, for the wake-up timer to build the archive from. A key whose checksum is wrong is refused first.
   */
  async requestExport(recipient: string, caller: Caller, signed?: Signed): Promise<ExportRequested> {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    if (!(await validRecipient(recipient)))
      return { error: "That isn't an age public key (age1…): check it was copied whole." };
    const asked = requestExport(this.sql, this.ctx.id.toString(), recipient, ctx, signed);
    this.wake();
    return asked;
  }

  /** The person stops the export being built, or withdraws the one ready to download. */
  cancelExport(caller: Caller): { readonly canceled: boolean } | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const canceled = cancelExport(this.sql, ctx);
    this.wake();
    return canceled;
  }

  /** The finished archive's storage key and size, while its download window is open; the Worker streams it. */
  exportDownload(
    caller: Caller,
  ):
    | { readonly key: string; readonly bytes: number; readonly sha256: string; readonly name: string }
    | undefined
    | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    if (ctx.connection) return { status: "forbidden", reason: "Only you can export your record." };
    return downloadableExport(this.sql, this.ctx.id.toString(), ctx.now);
  }

  /**
   * Deletes what failed, canceled, replaced or expired exports left in file storage: an archive, an unfinished
   * multipart upload. A failure is tried again a minute later.
   */
  async #cleanExports(): Promise<void> {
    const base = this.ctx.id.toString();
    expireExports(this.sql, Date.now());
    for (const { id, uploadId } of exportsToClean(this.sql, Date.now())) {
      const key = exportKey(base, id);
      try {
        if (uploadId) await this.#abortUpload(key, uploadId);
        await this.env.BLOBS.delete(key);
        cleanedExport(this.sql, id, Date.now());
      } catch (error) {
        console.error("export cleanup failed", { error: String(error) });
        retryCleanup(this.sql, id, Date.now() + RETRY_MS);
      }
    }
  }

  /** A file's sealed original for an export, a seam for tests that cut the build off mid-way. */
  protected exportBlob(r2Key: string): Promise<R2ObjectBody | null> {
    return this.env.BLOBS.get(r2Key);
  }

  /**
   * Aborts an unfinished multipart upload. One already gone (finished or aborted: R2's NoSuchUpload, 10024) is fine;
   * any other failure throws, so whoever asked keeps the upload's id to try again.
   */
  async #abortUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.env.BLOBS.resumeMultipartUpload(key, uploadId).abort();
    } catch (error) {
      if (!/10024|NoSuchUpload|does not exist/i.test(String(error))) throw error;
    }
  }

  /**
   * Builds the export waiting to be built, if any, from its snapshot (`export_rows`), read a page at a time: each
   * file's original read from file storage and opened one at a time, zipped, encrypted with age to the person's key
   * and written as a multipart upload, so no more than a page of rows, one file and one part are in memory. A file
   * missing from storage, or any failure, fails the export with a reason the person sees: a partial archive is
   * never marked ready. The person canceling stops it at the next file. Runs from the wake-up timer, which allows 15
   * minutes; an attempt cut off is taken over once its lease runs out (`claimExport`).
   */
  async #buildExport(): Promise<void> {
    const row = claimExport(this.sql, Date.now());
    this.wake();
    if (!row) return;
    const key = exportKey(this.ctx.id.toString(), row.id);
    let upload: R2MultipartUpload | undefined;
    let dispatched = Date.now();
    // The attempt before this one was cut off: its upload goes first. If file storage refuses, this attempt waits
    // out its lease and the next one tries again, the id kept so cleanup can abort it if none succeeds.
    if (row.uploadId) {
      try {
        await this.#abortUpload(key, row.uploadId);
      } catch (error) {
        console.error("export upload abort failed", { error: String(error) });
        return;
      }
    }
    try {
      exportUpload(this.sql, row.id, null);
      const sealKey = await this.dataKey();
      const snapshot = storedSnapshot(this.sql, row.id);
      if (!snapshot) throw new Canceled();
      upload = await this.env.BLOBS.createMultipartUpload(key);
      exportUpload(this.sql, row.id, upload.uploadId);
      const pieces = archivePieces(
        snapshot,
        async (file) => {
          // A turn of the event loop between files, so the person's edits and syncs are served while it builds
          // even when file storage answers at once.
          await new Promise((resolve) => {
            setTimeout(resolve, 0);
          });
          if (!stillBuilding(this.sql, row.id)) throw new Canceled();
          // Background work keeps going while a long export builds in this same wake-up.
          if (Date.now() - dispatched > DISPATCH_EVERY_MS) {
            dispatched = Date.now();
            await this.#dispatchDue(dispatched);
          }
          const object = await this.exportBlob(file.r2Key);
          if (!object) return undefined;
          return unseal(sealKey, new Uint8Array(await object.arrayBuffer()), `file:${file.sha256}`);
        },
        (files, bytes) => exportProgress(this.sql, row.id, files, bytes),
      );
      const archive = await uploadParts(upload, await encryptExport(row.recipient, streamOf(pieces)));
      upload = undefined;
      // Canceled while the last file was read or the last part went up: the upload is complete, so there's
      // nothing to abort, and the archive goes with the next cleanup.
      if (!finishExport(this.sql, row.id, archive, Date.now())) exportUpload(this.sql, row.id, null);
    } catch (error) {
      // Canceled meanwhile, its copy may have gone mid-read: not a failure either way.
      if (!(error instanceof Canceled) && stillBuilding(this.sql, row.id)) {
        console.error("export failed", { error: String(error) });
        failExport(
          this.sql,
          row.id,
          error instanceof Error && error.message.includes("missing from storage")
            ? "A file was missing from storage, so the export couldn't be complete. Start it again."
            : "The export couldn't be built. Start it again.",
          Date.now(),
        );
      }
      // Its id is forgotten only once the abort went through; otherwise the cleanup tries again.
      if (upload) {
        const unfinished = upload.uploadId;
        await this.#abortUpload(key, unfinished).then(
          () => exportUpload(this.sql, row.id, null),
          (error_: unknown) => console.error("export upload abort failed", { error: String(error_) }),
        );
      }
    }
    this.wake();
  }

  /** The stage's vault keys: reading them is I/O, so it happens before any transaction that uses them. */
  protected async vaultKeys(): Promise<VaultKeys> {
    const [current, previous] = await Promise.all([
      this.env.VAULT_KEY.get(),
      this.env.VAULT_KEY_PREVIOUS?.get(),
    ]);
    return { current, previous };
  }

  /**
   * Moves the record's data key onto the current vault key if the previous one wraps it; makes none if it has none.
   * The id of the vault key that wraps it now, for the registry (the rotation sweep, vault-rotation.ts).
   */
  async rewrapDataKey(): Promise<string> {
    return rewrapDataKey(this.sql, await this.vaultKeys());
  }

  private dataKey(): Promise<Uint8Array> {
    if (!this.#dataKey) {
      const loading = this.vaultKeys().then((keys) => dataKey(this.sql, keys));
      // A failed read of the vault key is tried again by the next call, not remembered.
      loading.catch(() => (this.#dataKey = undefined));
      this.#dataKey = loading;
    }
    return this.#dataKey;
  }

  /** Accepts a sync socket (hibernatable, so idle connections cost nothing). */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("Expected a WebSocket", { status: 426 });
    const actor = request.headers.get(ACTOR_HEADER);
    if (!actor || !this.sender(actor)) return new Response("Unauthorized", { status: 401 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ actor, clientId: null } satisfies Socket);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const send = (message: ServerMessage) => ws.send(JSON.stringify(message));
    const message = decodeClientMessage(typeof data === "string" ? data : new TextDecoder().decode(data));
    if ("error" in message) return send({ type: "error", message: message.error });
    const socket: Socket = ws.deserializeAttachment();
    const sender = this.sender(socket.actor);
    if (!sender) return ws.close(4001, "This connection was disconnected.");
    // An older laptop treats omissions as ordinary deletes and keeps recoverable history.
    const supportsSelection =
      message.type === "hello" ? !!message.supportsSelection : socket.supportsSelection;
    if (sender.reader.selection && !supportsSelection) {
      send({ type: "error", message: "Update Kipi before syncing selected notes." });
      return ws.close(4002, "Update Kipi before syncing selected notes.");
    }
    if (message.type === "hello")
      ws.serializeAttachment({
        ...socket,
        clientId: message.clientId,
        attempt: message.attempt,
        supportsSelection: !!message.supportsSelection,
      } satisfies Socket);
    else if (message.clientId !== socket.clientId)
      return send({ type: "error", message: "Say hello first." });
    let served;
    try {
      const ctx = { actor: socket.actor, now: Date.now(), readOnly: sender.readOnly };
      served = serve(this.sql, message, ctx, sender.reader);
    } catch (error) {
      // A bug, not a refusal (refusals come back as results): the transaction rolled back and the change
      // keeps its number, so the client resends it once the bug is fixed. Say so rather than going quiet.
      console.error("sync message failed", error);
      return send({ type: "error", message: "The record could not apply that message." });
    }
    for (const reply of served.replies) {
      if (reply.type === "snapshot" && reply.selected) this.remember(ws, reply);
      send(reply);
    }
    if (served.push) this.push(served.push);
    this.wake();
  }

  /**
   * What a socket's actor may do now: the person reads and writes everything; a connection reads what its grants
   * allow and, above read level, syncs file edits as unattributed ones (contract §3). `undefined` once it is gone.
   */
  private sender(actor: string): { readonly reader: Principal; readonly readOnly: boolean } | undefined {
    if (!actor.startsWith("connection:")) return { reader: PERSON, readOnly: false };
    const connection = connectionOf(this.sql, actor);
    return connection && { reader: principalOf(connection), readOnly: connection.level === "read" };
  }

  /** After a change from anywhere: re-arm the alarm and push what changed to every sync socket. */
  private changed(before: number): void {
    this.wake();
    if (currentSeq(this.sql) > before)
      this.push((reader, disclosed) => changesSince(this.sql, before, reader, null, disclosed));
  }

  // Hibernation discards the in-memory map. Keep only a bounded fingerprint in the socket
  // attachment so an edit outside this selection never causes a visible refresh on wake.
  private remember(
    ws: WebSocket,
    message: Extract<ServerMessage, { type: "snapshot" }> | Disclosed,
  ): boolean {
    const socket: Socket = ws.deserializeAttachment();
    const state =
      "notes" in message
        ? {
            seq: 0,
            revisions: new Map(message.notes.flatMap((n) => (n.deleted ? [] : [[n.noteId, n.rev] as const]))),
          }
        : message;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([...state.revisions].toSorted(([a], [b]) => a.localeCompare(b))))
      .digest("base64url");
    const unchanged = socket.disclosed?.digest === fingerprint;
    if (unchanged && "notes" in message && message.attempt === null) state.seq = socket.disclosed?.seq ?? 0;
    this.#disclosed.set(ws, state);
    ws.serializeAttachment({
      ...socket,
      disclosed: { digest: fingerprint, seq: state.seq },
    } satisfies Socket);
    return !unchanged;
  }

  /** Sends `text` to one socket; a closed or broken socket never stops fan-out to others or `wake()`. */
  #send(ws: WebSocket, text: string): void {
    try {
      ws.send(text);
    } catch {
      try {
        ws.close(1011, "Socket closed.");
      } catch {}
    }
  }

  /** Sends each socket that said hello what changed, as its principal may see it now. */
  private push(feed: (reader: Principal, disclosed?: Disclosed) => ServerMessage): void {
    // Most sockets of a record read as the person, so each distinct principal's message is built once.
    const built = new Map<string, string>();
    for (const ws of this.ctx.getWebSockets()) {
      const socket: Socket | null = ws.deserializeAttachment();
      if (!socket?.clientId) continue;
      const reader = this.sender(socket.actor)?.reader;
      if (!reader) {
        try {
          ws.close(4001, "This connection was disconnected.");
        } catch {}
        continue;
      }
      if (reader.selection) {
        if (!socket.supportsSelection) {
          ws.close(4002, "Update Kipi before syncing selected notes.");
          continue;
        }
        const disclosed = this.#disclosed.get(ws);
        const message = feed(reader, disclosed);
        if (message.type === "snapshot") {
          if (this.remember(ws, message)) ws.send(JSON.stringify({ ...message, attempt: socket.attempt }));
        } else if (message.type === "changes" && message.items.length && disclosed) {
          this.remember(ws, disclosed);
          ws.send(JSON.stringify(message));
        } else if (message.type === "approved") {
          const allowed = approvalsFor(this.sql, socket.actor, reader);
          const approvals = message.approvals.filter((a) =>
            allowed.some((b) => b.approvalId === a.approvalId),
          );
          if (approvals.length) ws.send(JSON.stringify({ type: "approved", approvals }));
        }
        continue;
      }
      const key = JSON.stringify(reader);
      let text = built.get(key);
      if (text === undefined) built.set(key, (text = JSON.stringify(feed(reader))));
      this.#send(ws, text);
    }
  }

  /**
   * What a job works on, or `null` when the job is done or stale (its note or file has moved on): a note, or a
   * file's opened bytes. For the jobs consumer only: it returns sensitive text and unclassified files with no
   * connection check, so no transport may expose it.
   */
  async jobInput(jobId: string): Promise<JobWork | null> {
    const input = jobInput(this.sql, jobId);
    if (!input) {
      // A stale job was dropped, which makes room on the queue like an install does.
      this.wake();
      return null;
    }
    if ("note" in input) {
      if (input.job.kind === "doi") return { kind: "doi", doi: String(JSON.parse(input.note.fm)["doi"]) };
      if (input.job.kind === "index") return { kind: "index", note: input.note };
      if (input.job.kind === "link") {
        const work = linkWork(input.note);
        if (work) return { kind: "link", work };
        // An address we may not fetch (not http or https) is never fetched: the link says so, as a check would.
        const before = currentSeq(this.sql);
        installLink(
          this.sql,
          jobId,
          { status: "unchecked", why: "it isn't a web address" },
          undefined,
          Date.now(),
        );
        this.changed(before);
        return null;
      }
      const work = profileWork(this.sql, input.note);
      if (work) return { kind: "drift", work };
      // Only a profile with a site and a link gets a job, at a revision that still has them; this can't happen.
      throw new Error(`drift job ${jobId} has no profile to read`);
    }
    if (!("file" in input)) return { kind: "remind", reminder: reminderWork(this.sql, Date.now()) };
    const { file } = input;
    const object = await this.env.BLOBS.get(file.r2Key);
    // Gone from R2 is a bug, not a state: fail the job loudly rather than mark the file read.
    if (!object) throw new Error(`file ${file.sha256} is missing from R2`);
    const sealed = new Uint8Array(await object.arrayBuffer());
    return {
      kind: "file",
      sha256: file.sha256,
      mime: file.mime,
      fileKind: file.kind,
      bytes: unseal(await this.dataKey(), sealed, `file:${file.sha256}`),
      embed: mayClear(file),
      consent: file.textConsent === 1,
    };
  }

  /** Marks the expiry reminders an email answered as sent (packages/base/src/reminders.ts). */
  installReminders(jobId: string, covered: ReadonlyArray<Waiting>): "installed" | "dropped" {
    const result = installReminders(this.sql, jobId, covered);
    this.wake();
    return result;
  }

  /** Installs an index job's chunks, only while the note is still at the job's revision. */
  installIndex(jobId: string, chunks: ReadonlyArray<ChunkInput>): "installed" | "dropped" {
    const result = finishJob(this.sql, jobId, (job) => putChunks(this.sql, job.noteId, job.rev, chunks));
    for (const check of this.#indexWaiters) check();
    // The job made room on the queue for the next one.
    this.wake();
    return result;
  }

  /** The dev route's barrier: an exact revision's index job has finished, regardless of what search returns. */
  async waitForIndex(id: string, rev: number): Promise<"indexed" | "changed" | "failed" | "timeout"> {
    const state = () => {
      const note = getNote(this.sql, id);
      if (!note || note.deletedAt !== null || note.rev !== rev) return "changed";
      const [job] = this.sql.all<{ status: string }>(
        "SELECT status FROM jobs WHERE kind = 'index' AND noteId = ? AND rev = ?",
        id,
        rev,
      );
      if (!job) return "indexed";
      if (job.status === "failed") return "failed";
      return undefined;
    };
    const current = state();
    if (current) return current;
    return new Promise((resolve) => {
      const check = () => {
        const ready = state();
        if (!ready) return;
        clearTimeout(timer);
        this.#indexWaiters.delete(check);
        resolve(ready);
      };
      const timer = setTimeout(() => {
        this.#indexWaiters.delete(check);
        resolve("timeout");
      }, 30_000);
      this.#indexWaiters.add(check);
    });
  }

  /**
   * Writes what a paper's DOI lookup found into its `synced:` block, as the DOI connector, while the paper is still
   * at the job's revision (packages/base/src/papers.ts).
   */
  installLookup(jobId: string, found: Found): "installed" | "dropped" {
    const before = currentSeq(this.sql);
    const result = installLookup(this.sql, jobId, found, Date.now());
    this.changed(before);
    return result;
  }

  /** Writes what a profile showed into its `synced:` block, as the profiles connector (packages/base/src/profiles.ts). */
  installProfile(jobId: string, seen: ProfileSeen): "installed" | "dropped" {
    const before = currentSeq(this.sql);
    const result = installProfile(this.sql, jobId, seen, Date.now());
    this.changed(before);
    return result;
  }

  /**
   * Writes what a link check found into its `synced:` block, as the links connector (packages/base/src/links.ts). A
   * snapshot is sealed into R2 first, the only await, and recorded with its sidecar in the install's transaction.
   */
  async installLink(jobId: string, seen: LinkSeen, pdf?: Uint8Array): Promise<"installed" | "dropped"> {
    // A plan with no room for the snapshot (or its sidecar note) gets the link check without it.
    if (pdf && overLimit(this.sql, Date.now(), { notes: 1, bytes: pdf.byteLength }) === undefined) {
      const key = await this.dataKey();
      const { sha256, sealed } = sealFile(key, pdf);
      const r2Key = `blobs/${this.ctx.id.toString()}/${sha256}`;
      return this.#onBlob(r2Key, async () => {
        if (!getFile(this.sql, sha256)) await this.env.BLOBS.put(r2Key, sealed);
        return this.#installLink(jobId, seen, { sha256, r2Key, bytes: pdf.byteLength, key });
      });
    }
    return this.#installLink(jobId, seen, undefined);
  }

  #installLink(jobId: string, seen: LinkSeen, snapshot: Snapshot | undefined): "installed" | "dropped" {
    const before = currentSeq(this.sql);
    const result = installLink(this.sql, jobId, seen, snapshot, Date.now());
    this.changed(before);
    return result;
  }

  /**
   * Installs a file job's extraction while the file is still at the job's revision: the checks run over it, a
   * passport's MRZ is written, and a cleared file's pages are indexed with `vectors` (vault.ts `installFile`).
   */
  async installFile(
    jobId: string,
    extracted: Extracted,
    vectors: ReadonlyArray<Uint8Array>,
  ): Promise<"installed" | "dropped"> {
    const key = await this.dataKey();
    const before = currentSeq(this.sql);
    const result = installFile(this.sql, key, jobId, extracted, vectors, Date.now());
    this.changed(before);
    return result;
  }

  /**
   * Dispatches due jobs, purges expired tombstones and applies held changes whose hold ran out. A job is marked dispatched only after the queue has
   * it, so a crash at any point sends it again; a dispatched job nobody acknowledges is sent again after its
   * lease. Both sides drop stale results, so a duplicate delivery costs work, not correctness.
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    purge(this.sql, now);
    const seq = currentSeq(this.sql);
    releaseDue(this.sql, now);
    if (currentSeq(this.sql) > seq)
      this.push((reader, disclosed) => changesSince(this.sql, seq, reader, null, disclosed));
    // Re-armed with the purge, no await between: a crash before the blobs below are deleted leaves the alarm on them.
    this.wake();
    if (!(await this.#dispatchDue(now))) return;
    // After the jobs, so a slow R2 never holds up indexing.
    await this.#dropPurgedBlobs(now);
    await this.#cleanExports();
    await this.#buildExport();
    this.wake();
  }

  /**
   * Sends due jobs to the queue. False when the queue is down: the jobs stay due, and the alarm tries again in a
   * minute rather than spinning, and rather than throwing, since the runtime stops retrying a failing alarm after a
   * few attempts.
   */
  async #dispatchDue(now: number): Promise<boolean> {
    const due = dueJobs(this.sql, now);
    if (due.length === 0) return true;
    try {
      await this.env.JOBS.sendBatch(
        due.map((job) => ({ body: { base: this.ctx.id.toString(), jobId: job.id } })),
      );
    } catch (error) {
      console.error("job dispatch failed", error);
      void this.ctx.storage.setAlarm(Date.now() + RETRY_MS);
      return false;
    }
    markDispatched(
      this.sql,
      due.map((job) => job.id),
      now,
    );
    return true;
  }

  /**
   * Points the alarm at the next background work, or clears it. No await separates it from the write it
   * follows, so the runtime commits both together.
   */
  private wake(): void {
    const at = nextWake(this.sql, Date.now());
    void (at === null ? this.ctx.storage.deleteAlarm() : this.ctx.storage.setAlarm(at));
    this.#tellPerson();
    this.#tellManifest();
  }

  /**
   * Tells the person's open tabs their proposals or their files changed, once per change, after the write that
   * changed them. Every write is followed by `wake`, so these reads cover every way a proposal comes, goes or turns
   * into a conflict, and every way a file is uploaded, checked, read or confirmed. Connections' sockets never hear
   * them: an agent has no proposals to decide and no file list on screen.
   */
  #tellPerson(): void {
    const now = { proposals: proposalsRev(this.sql), files: filesRev(this.sql) };
    for (const type of ["proposals", "files"] as const) {
      if (now[type] === this.#heard[type]) continue;
      this.#heard[type] = now[type];
      this.#toPerson(type);
    }
  }

  #toPerson(type: "proposals" | "files"): void {
    const text = JSON.stringify({ type } satisfies ServerMessage);
    for (const ws of this.ctx.getWebSockets()) {
      const socket: Socket | null = ws.deserializeAttachment();
      if (socket?.clientId && !socket.actor.startsWith("connection:")) this.#send(ws, text);
    }
  }

  /**
   * Tells every open socket the manifest changed, once per change, after the write that changed it (`wake` follows
   * every write, as for proposals). Only that it changed: the manifest itself goes to whoever asks again.
   * Sockets that haven't said hello hear it too, since a tab reads the manifest over HTTP while its hello is
   * on the way and could otherwise keep the one from before.
   */
  #tellManifest(): void {
    const version = manifestVersion(this.sql);
    if (version === this.#manifest) return;
    this.#manifest = version;
    const text = JSON.stringify({ type: "manifest" } satisfies ServerMessage);
    for (const ws of this.ctx.getWebSockets()) {
      const socket: Socket | null = ws.deserializeAttachment();
      if (socket && !this.sender(socket.actor)?.reader.selection) this.#send(ws, text);
    }
  }
}
