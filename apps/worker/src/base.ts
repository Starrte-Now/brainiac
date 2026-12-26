import { createHash } from "node:crypto";
import {
  askBackup,
  BACKUP_TEXT,
  backupView,
  endRestore,
  installBackup,
  openBackup,
  readBackup,
  restoring,
  sentFiles,
  spendBackup,
  stage,
  startRestore,
  takeBackup,
  addNote,
  agentSeat,
  companyName,
  endSeat,
  isCompany,
  ownerActor,
  recordCheck,
  saveMember,
  seatId,
  seatStill,
  startCompany,
  takeSeat,
  activity,
  selectNotes,
  setLevel,
  onboardingActivity,
  usedLately,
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
  fileId,
  getFile,
  inBackground,
  laptopFiles,
  laptopFilesDigest,
  laptopFileText,
  savingInFolder,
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
  syncAccount,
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
  hearProject,
  keeping,
  keepProject,
  unkeep,
  partIn,
  projectLine,
  listSecrets,
  pendingFills,
  releaseFill,
  saveSecret,
  draftRendering,
  packetOf,
  connect,
  connectionOf,
  acceptAll,
  decide,
  digest,
  emailOn,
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
  fileWords,
  findInFiles,
  retryFile,
  retryIndex,
  indexHealth,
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
  waitingMark,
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
  SLOW,
  undoAccepted,
  undoRun,
  installReminders,
  returnReminders,
  takeReminders,
  usageOf,
  writeDiary,
  keepTyped,
} from "@kipi/base";
import type { IndexHealth, Job, Sample, TypedNote, Written } from "@kipi/base";
import type {
  Agent,
  CompanyProject,
  Keeping,
  Member,
  OwnPart,
  Scope,
  BlockedApp,
  Work,
  GithubAccount,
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
  LaptopFile,
  LinkSeen,
  Snapshot,
  LinkWork,
  Uploaded,
  Email,
  Answer,
  Observed,
  AcceptedAll,
  UndoneAll,
  Approved,
  BackupView,
  Restored,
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
} from "@kipi/base";
import { type as schema } from "arktype";
import { decodeClientMessage } from "@kipi/core";
import { DEV_CLIENT, NEW_AGENT_SELECTION } from "./mcp/resource.ts";
import { parseNote, str } from "@kipi/core";
import type {
  DeletedNote,
  Fields,
  Manifest,
  MemberDetails,
  PlanItem,
  Selection,
  ServerMessage,
} from "@kipi/core";
import { DurableObject } from "cloudflare:workers";
import { Client } from "pg";

import { contents, digestOf, isSealed, readUpTo, restoreHash } from "./backup.ts";
import { polarApp } from "./billing.ts";
import { zipping } from "./zip.ts";
import type { PacketFiles, PacketParts } from "./drafts.ts";
import { asksPassages } from "./env.ts";
import type { Env } from "./env.ts";
import type { Models } from "./jobs.ts";
import { connectionTag, samplesIn } from "./samples.ts";
import { nameCompany } from "./companies.ts";
import type { Db } from "./registry.ts";
import type { Samples } from "./samples.ts";
import { clientOf, writeEvents } from "./telemetry.ts";
import type { Dataset, Embed } from "./telemetry.ts";
import { laptopEvent, usageIn } from "./usage.ts";
import type { LaptopHealth, Usage } from "./usage.ts";

const RETRY_MS = 60_000;
const ROLE_CHANGED = "Your place in this company changed just now. Try again.";

export const ACTOR_HEADER = "x-kipi-actor";

export interface Signed {
  readonly challenge: string;
  readonly signature: Signature;
}

const Socket = schema({
  actor: "string",
  clientId: "string | null",
  "attempt?": "number",
  "supportsSelection?": "boolean",
  "disclosed?": { digest: "string", seq: "number" },
  // The files a laptop's connection may keep, as it was last told to list them.
  "files?": "string",
});
type Socket = typeof Socket.infer;
const Attachment = Socket.or("null");
const DoiNote = schema({ doi: "string" });

/** What a company's record says of a project, before the server adds which company it is. */
type ToldProject = Omit<CompanyProject, "company">;

export type JobWork =
  | { readonly kind: "index"; readonly note: NoteRow }
  | { readonly kind: "doi"; readonly doi: string }
  | { readonly kind: "drift"; readonly work: ProfileWork }
  | { readonly kind: "link"; readonly work: LinkWork }
  | { readonly kind: "remind"; readonly reminder: Reminder }
  | { readonly kind: "project"; readonly told: ToldProject }
  | {
      readonly kind: "file";
      readonly sha256: string;
      readonly mime: string;
      readonly fileKind: string | null;
      readonly bytes: Uint8Array;
      readonly embed: boolean;
      readonly consent: boolean;
    };

export interface JobMessage {
  readonly base: string;
  readonly jobId: string;
  /** What the job is, so the quick ones in a batch run all at once. A message sent before this was added has none. */
  readonly kind?: Job["kind"];
}

export interface Caller {
  readonly actor: string;
  readonly connectionId?: string;
  readonly runId?: string;
  readonly approvalId?: string;
  readonly review?: string;
  /** A save in the connection's own folder, not a call it made. */
  readonly inFolder?: true;
  /** Someone in the company whose record this is, with the role the server found for them on this request. */
  readonly member?: Member;
}

/** Who a tool call comes from: an app or a laptop of the person's, or in a company's record, a member's agent. */
export type Via = (
  | { readonly oauthClientId: string }
  | { readonly connectionId: string }
  | { readonly member: Member; readonly agent: Agent }
) & {
  readonly background?: boolean;
  readonly origin?: string;
};

export interface Teammate {
  readonly seat: string;
  readonly name: string;
  readonly email?: string;
  readonly position?: string;
}

const REMEMBERED_CALLS = 100;
/** A longer call is a write or an import, which nobody repeats by habit. */
const REMEMBERED_CHARS = 2_000;
const REPEAT_MS = 10 * 60_000;

export class Base extends DurableObject<Env> {
  protected readonly sql: Sql;
  readonly #indexWaiters = new Set<() => void>();
  readonly #blobWork = new Map<string, Promise<void>>();
  #dataKey: Promise<Uint8Array> | undefined;
  #heard: Record<"proposals" | "files", string>;
  #manifest: number;
  readonly #disclosed = new WeakMap<WebSocket, Disclosed>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = doSql(ctx.storage);
    const { from, to } = migrate(this.sql);
    this.#heard = this.#toHear();
    this.#manifest = manifestVersion(this.sql);
    if (reindex(this.sql) || from !== to) this.#scheduleAndNotify();
    setBilling(this.sql, polarApp(env) !== undefined);
    if (env.VAULT_KEY_PREVIOUS)
      this.rewrapDataKey().catch((error: unknown) =>
        console.error("vault key rewrap failed", { error: String(error) }),
      );
  }

  schemaVersion(): number {
    return schemaVersion(this.sql);
  }

  plan(): PlanView {
    return planOf(this.sql, Date.now());
  }

  setPlan(state: PlanState): boolean {
    return setPlan(this.sql, state);
  }

  private context(caller: Caller): Context | Forbidden {
    const { connectionId, inFolder, member, ...rest } = caller;
    const now = Date.now();
    if (member) {
      const seat = takeSeat(this.sql, member, now);
      if (!seat) return { status: "forbidden", reason: ROLE_CHANGED };
      return member.role === "owner"
        ? { ...rest, actor: ownerActor(seat), now }
        : { ...rest, actor: `connection:${seat.id}`, connection: seat, now };
    }
    if (connectionId === undefined) return { ...rest, now };
    const found = getConnection(this.sql, connectionId);
    if (!found) return { status: "forbidden", reason: "This connection was disconnected." };
    const connection = inFolder ? savingInFolder(found) : found;
    return { ...rest, actor: `connection:${connection.id}`, connection, now };
  }

  writeDiary(entry: Parameters<typeof writeDiary>[1], caller: Caller): Written {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const written = writeDiary(this.sql, entry, ctx);
    this.changed(before);
    return written;
  }

  keepTyped(note: TypedNote, caller: Caller): Written {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const kept = keepTyped(this.sql, note, ctx);
    this.changed(before);
    return kept;
  }

  mutate(mutation: Mutation, caller: Caller): MutationResult {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const result = mutate(this.sql, mutation, ctx);
    this.changed(before);
    return result;
  }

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

  /** The name last sent to the lists that show it, and the sending under way. */
  #named: string | undefined;
  #naming: Promise<unknown> = Promise.resolve();

  /**
   * Sends the profile's name to the shared database when it changed. One at a time, each reading the name as it is
   * then, so two quick renames end on the later. One that fails goes again with the next change, or when the company's
   * page is opened.
   */
  #nameLists(): void {
    if (!isCompany(this.sql) || companyName(this.sql) === this.#named) return;
    this.#naming = this.#naming.then(async () => {
      const name = companyName(this.sql);
      if (name === undefined || name === this.#named) return;
      try {
        await nameCompany(this.#db(), this.ctx.id.toString(), name);
        this.#named = name;
      } catch (error) {
        console.error("company name wasn't sent", error);
      }
    });
    this.ctx.waitUntil(this.#naming);
  }

  /** The company's name now, once the lists that show it have it too, for someone still in the place they had. */
  async companyName(member: Member): Promise<{ readonly name: string | undefined } | Forbidden> {
    this.#nameLists();
    await this.#naming;
    return seatStill(this.sql, member)
      ? { name: companyName(this.sql) }
      : { status: "forbidden", reason: ROLE_CHANGED };
  }

  startCompany(name: string): void {
    startCompany(this.sql, name, Date.now());
    this.#scheduleAndNotify();
  }

  /** Who the notes this member may see say is in the company. The server has the accounts and roles. */
  team(member: Member): Array<Teammate> | Forbidden {
    const reader = takeSeat(this.sql, member, Date.now());
    if (!reader) return { status: "forbidden", reason: ROLE_CHANGED };
    return listNotes(this.sql, { type: "TeamMember" }).flatMap((note) => {
      if (!canSee(reader, note)) return [];
      const { data } = parseNote(note.raw);
      const [seat, email, position] = [str(data["account"]), str(data["email"]), str(data["position"])];
      return seat
        ? [{ seat, name: note.title ?? "", ...(email && { email }), ...(position && { position }) }]
        : [];
    });
  }

  /** Holds a member to a role just given them, before their next request. */
  seat(member: Member): void {
    takeSeat(this.sql, member, Date.now());
  }

  saveMember(member: Member, details: MemberDetails, proven: ReadonlyArray<string>): MutationResult {
    const before = currentSeq(this.sql);
    const now = Date.now();
    const seat = takeSeat(this.sql, member, now);
    if (!seat) return { status: "forbidden", reason: ROLE_CHANGED };
    const result = saveMember(this.sql, seat, details, now, proven);
    this.changed(before);
    return result;
  }

  addNote(type: string, title: string, fields: Fields, caller: Caller): MutationResult {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const result = addNote(this.sql, type, title, fields, ctx);
    this.changed(before);
    return result;
  }

  /** What this member may take along of a project here, and what the notes say they do on it. */
  project(
    noteId: string,
    caller: Caller & { readonly member: Member },
  ): (ToldProject & { readonly role?: string }) | Forbidden | undefined {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const note = getNote(this.sql, noteId);
    if (note?.type !== "Project" || note.deletedAt !== null || !canSee(ctx.connection, note))
      return undefined;
    const role = partIn(this.sql, note, seatId(caller.member.userId), ctx.connection);
    return { ...this.#told(note), ...(role && { role }) };
  }

  #told(note: NoteRow): ToldProject {
    return { project: note.id, rev: note.rev, line: projectLine(this.sql, note) };
  }

  /** Why this caller gets no answer about kept projects: only the person does, and only from their own record. */
  #notOwnRecord(caller: Caller): Forbidden | undefined {
    if (isCompany(this.sql))
      return { status: "forbidden", reason: "Only a person's own record keeps a company's project." };
    return this.#notPerson(caller);
  }

  /** Whether this person's own record has a company's project. */
  keeping(company: string, project: string, caller: Caller): Keeping | Forbidden {
    return this.#notOwnRecord(caller) ?? keeping(this.sql, company, project);
  }

  keepProject(
    kept: Parameters<typeof keepProject>[1],
    part: OwnPart,
    caller: Caller,
  ): ReturnType<typeof keepProject> {
    const refused = this.#notOwnRecord(caller);
    if (refused) return refused;
    const result = keepProject(this.sql, kept, part, Date.now());
    this.#scheduleAndNotify();
    return result;
  }

  unkeep(company: string, project: string, caller: Caller): Keeping | Forbidden {
    const refused = this.#notOwnRecord(caller);
    if (refused) return refused;
    const left = unkeep(this.sql, company, project, Date.now());
    this.#scheduleAndNotify();
    return left;
  }

  hearProject(told: CompanyProject): void {
    hearProject(this.sql, told, Date.now());
    this.#scheduleAndNotify();
  }

  /** Ends what someone who left could do here. Their note stays: it says who changed what. */
  unseat(member: Pick<Member, "userId" | "rev">): void {
    this.resync(endSeat(this.sql, member), 4001, "You left this company.");
  }

  /** Keeps the proof that a passkey approved a change to who is in the company. False if it was already used. */
  keepCheck(change: { readonly company: string }, signed: Signed, caller: Caller): boolean | Forbidden {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    return recordCheck(this.sql, signed.challenge, change, signed.signature, Date.now());
  }

  /** What the person lets this agent do, for a call to one of their companies. */
  agent(via: Via): Agent | { readonly error: string } {
    const found = this.#found(via);
    if ("error" in found) return found;
    if (via.background) return { error: "A background run can't work in companies." };
    if (!found.companies)
      return {
        error: `This agent can't work in the person's companies yet. They can let it at ${via.origin ?? "the site"}/account#connection-permissions, with their passkey.`,
      };
    const { level, sensitive, holdDays } = found;
    return { level, sensitive, holdDays };
  }

  notes(caller: Caller): Array<NoteRow> | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    return listNotes(this.sql).filter((note) => canSee(ctx.connection, note));
  }

  /** The connection a call comes through, made on an app's first one. */
  #found(via: Via): Connection | { readonly error: string } {
    if ("member" in via) {
      if (!isCompany(this.sql)) return { error: "This isn't a company's record." };
      const seat = takeSeat(this.sql, via.member, Date.now());
      return seat ? agentSeat(seat, via.agent) : { error: ROLE_CHANGED };
    }
    if (!("oauthClientId" in via))
      return getConnection(this.sql, via.connectionId) ?? { error: "This connection was disconnected." };
    if (isBlocked(this.sql, via.oauthClientId))
      return {
        error: `The person disconnected this app from their record. They can let it back in on ${via.origin ?? "the site"}/account.`,
      };
    return this.addConnection(
      { kind: "oauth", oauthClientId: via.oauthClientId },
      this.env.STAGE !== "prod" && via.oauthClientId === DEV_CLIENT ? undefined : NEW_AGENT_SELECTION,
    );
  }

  /** The connection a call came through, as it is now, if it still is. */
  #still(via: Via): Connection | undefined {
    if ("oauthClientId" in via) return oauthConnection(this.sql, via.oauthClientId);
    if ("connectionId" in via) return getConnection(this.sql, via.connectionId);
    const seat = seatStill(this.sql, via.member);
    return seat && agentSeat(seat, via.agent);
  }

  async tool(via: Via, name: string, args: unknown): Promise<Answer> {
    let answer: Answer | undefined;
    const started = Date.now();
    try {
      answer = await this.#answer(via, name, args);
      return answer;
    } finally {
      this.#reportUsage(via, name, args, answer, Date.now() - started);
    }
  }

  /** The last short calls and when each was made, to tell a repeat. In memory only. */
  readonly #lastCalls = new Map<string, number>();

  #isRepeat(from: string, name: string, args: unknown): boolean {
    const now = Date.now();
    const call = JSON.stringify([from, name, args]);
    if (call.length > REMEMBERED_CHARS) return false;
    const before = this.#lastCalls.get(call);
    this.#lastCalls.delete(call);
    this.#lastCalls.set(call, now);
    for (const oldest of this.#lastCalls.keys()) {
      if (this.#lastCalls.size <= REMEMBERED_CALLS) break;
      this.#lastCalls.delete(oldest);
    }
    return before !== undefined && now - before < REPEAT_MS;
  }

  /** Sends what a tool call came to (packages/base usage.ts) after the answer: Neon is never awaited on a call. */
  #reportUsage(via: Via, name: string, args: unknown, answer: Answer | undefined, waitMs: number): void {
    try {
      const connection = this.#still(via);
      const events = usageOf({
        tool: name,
        args,
        answer,
        client: clientOf(
          connection ??
            ("oauthClientId" in via
              ? { kind: "oauth", oauthClientId: via.oauthClientId }
              : { kind: "cli", oauthClientId: null }),
        ),
        conn: connection && connectionTag(this.ctx.id.toString(), connection.id),
        background: via.background ?? false,
        waitMs,
        repeat: this.#isRepeat(connection?.id ?? "", name, args),
      });
      this.ctx.waitUntil(
        this.usage()
          .add(this.ctx.id.toString(), events)
          .catch((error: unknown) => console.error("usage events weren't kept", error)),
      );
    } catch (error) {
      // An event is never worth failing the call it describes.
      console.error("usage events weren't made", error);
    }
  }

  async #answer(via: Via, name: string, args: unknown): Promise<Answer> {
    const found = this.#found(via);
    if ("error" in found) return { ok: false, error: found.error };
    const question = questionOf(name, args);
    const embedded = question === undefined ? undefined : await this.#embed(question);
    const vector = embedded?.vector;
    const key =
      found.directReads && !via.background && readsSecrets(name, args) ? await this.dataKey() : undefined;
    const now = Date.now();
    // It may have changed or ended while the question was embedded or the key loaded.
    const connection = question === undefined && key === undefined ? found : this.#still(via);
    if (!connection) return { ok: false, error: "This connection was disconnected." };
    const before = currentSeq(this.sql);
    const observed: Array<Observed> = [];
    const answer = callTool(this.sql, name, args, {
      actor: `connection:${connection.id}`,
      connection,
      now,
      observe: (event) => void observed.push(event),
      passages: this.passages(),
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

  #share(observed: ReadonlyArray<Observed>, call: Parameters<typeof samplesOf>[2]): void {
    const { on, rev } = sharing(this.sql);
    const store = on ? this.samples() : undefined;
    let samples: Array<Sample> = [];
    try {
      samples = store ? samplesOf(this.sql, observed, call) : [];
    } catch (error) {
      console.error("search samples weren't made", error);
    }
    if (!store || samples.length === 0) return;
    this.ctx.waitUntil(
      store.add(this.ctx.id.toString(), rev, samples).catch((error: unknown) => {
        console.error("search samples weren't kept", error);
      }),
    );
  }

  async #withPhoto(answer: Extract<Answer, { readonly ok: true }>, via: Via): Promise<Answer> {
    const { attach, ...rest } = answer;
    const file = attach && getFile(this.sql, attach.sha256);
    if (!attach || !file) return { ok: false, error: "That photo is gone." };
    const [key, object] = await Promise.all([this.dataKey(), this.env.BLOBS.get(file.r2Key)]);
    if (!object) throw new Error(`The record's file ${file.sha256} is missing from R2.`);
    const bytes = unseal(key, new Uint8Array(await object.arrayBuffer()), `file:${file.sha256}`);
    const connection = this.#still(via);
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

  disconnectApp(oauthClientId: string): void {
    const ended = blockApp(this.sql, oauthClientId, Date.now());
    if (ended) this.resync(ended.id, 4001, "This connection was disconnected.");
  }

  allowApp(oauthClientId: string): boolean {
    return allowApp(this.sql, oauthClientId);
  }

  blockedApps(): Array<BlockedApp> {
    return blockedApps(this.sql);
  }

  manifest(caller: Caller): Manifest | null | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : (manifestOf(this.sql) ?? null);
  }

  /** Why this caller isn't the record's person, for what only they do. A company's owner is, while they are one. */
  #notPerson(caller: Caller): Forbidden | undefined {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    return ctx.connection && { status: "forbidden", reason: "Only the record's owner can do that." };
  }

  questionDigest(): Digest | undefined {
    return digest(this.sql, Date.now());
  }

  emails(email?: Email, on?: boolean): Record<Email, boolean> {
    if (email !== undefined && on !== undefined) setEmail(this.sql, email, on);
    return emails(this.sql);
  }

  /** Whether a company's owners are mailed what expires: one switch for all of them, for any of them to change. */
  companyReminders(caller: Caller & { readonly member: Member }, on?: boolean): { on: boolean } | Forbidden {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    if (on !== undefined) setEmail(this.sql, "reminders", on);
    return { on: emailOn(this.sql, "reminders") };
  }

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

  draftRendering(id: string): Rendering | { readonly error: string } {
    return draftRendering(this.sql, id, Date.now());
  }

  async packet(id: string): Promise<PacketFiles> {
    const packet = packetOf(this.sql, id, Date.now());
    if ("error" in packet) return packet;
    const key = await this.dataKey();
    const parts: PacketParts = [];
    const missing = [...packet.missing];
    for (const part of packet.parts) {
      if (part.kind === "draft") {
        parts.push({ name: part.name, source: part.source });
        continue;
      }
      const object = await this.env.BLOBS.get(part.file.r2Key);
      if (!object) {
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

  async backupView(caller: Caller): Promise<(BackupView & { readonly missing: number }) | Forbidden> {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    return { ...backupView(this.sql), missing: (await this.#missingFiles()).size };
  }

  /** The files the record lists whose bytes aren't in storage. A backup says so up front and names them inside. */
  async #missingFiles(): Promise<Set<string>> {
    const files = this.sql.all<{ sha256: string; r2Key: string }>("SELECT sha256, r2Key FROM files");
    const there = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.env.BLOBS.list({
        prefix: this.#blobKey(""),
        ...(cursor !== undefined && { cursor }),
      });
      for (const { key } of page.objects) there.add(key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor !== undefined);
    return new Set(files.filter(({ r2Key }) => !there.has(r2Key)).map(({ sha256 }) => sha256));
  }

  #blobKey(sha256: string): string {
    return `blobs/${this.ctx.id.toString()}/${sha256}`;
  }

  /** Asks for a passkey, then gives the one download it opens. */
  startBackup(
    caller: Caller,
    signed?: Signed,
  ): { readonly challenge: string } | { readonly token: string } | { readonly error: string } | Forbidden {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    if (backupView(this.sql).tooLong)
      return {
        error: "Your notes and their versions are longer than one backup can hold. Tell the Kipi team.",
      };
    const now = Date.now();
    const token = signed && openBackup(this.sql, signed.challenge, signed.signature, now);
    return token === undefined ? { challenge: askBackup(this.sql, now) } : { token };
  }

  async backup(token: string, caller: Caller): Promise<ReadableStream | undefined> {
    if (this.#notPerson(caller) || !spendBackup(this.sql, token, Date.now())) return undefined;
    const [key, missing] = await Promise.all([this.dataKey(), this.#missingFiles()]);
    const draft = takeBackup(this.sql, Date.now(), missing);
    const open = async (id: string) => {
      const object = await this.env.BLOBS.get(this.#blobKey(id));
      return object ? unseal(key, new Uint8Array(await object.arrayBuffer()), `file:${id}`) : undefined;
    };
    const { readable, writable } = new IdentityTransformStream();
    const send = async () => {
      const writer = writable.getWriter();
      try {
        for await (const piece of zipping(contents(draft, this.env.SIGNING_SECRET, open)))
          await writer.write(piece);
        await writer.close();
      } catch (error) {
        console.error("backup stopped", error);
        await writer.abort(error).catch(() => {});
      }
    };
    this.ctx.waitUntil(send());
    return readable;
  }

  startRestore(
    index: { readonly digest: string; readonly seal: string },
    caller: Caller,
    signed?: Signed,
  ):
    | { readonly challenge: string }
    | { readonly sent: Array<string> }
    | { readonly error: string }
    | Forbidden {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    if (!backupView(this.sql).empty)
      return { error: "A backup goes only into an empty Kipi, and this one isn't empty." };
    const now = Date.now();
    const challenge = restoreHash(index.digest);
    const open = restoring(this.sql, now);
    // Signed for already: it goes on from the files it has.
    if (open?.digest !== index.digest || open.seal !== index.seal) {
      if (signed?.challenge !== challenge || !startRestore(this.sql, index, signed, now))
        return { challenge };
      this.#scheduleAndNotify();
    }
    return { sent: [...sentFiles(this.sql, (id) => this.#blobKey(id)).keys()] };
  }

  async restoreFile(
    id: string,
    bytes: Uint8Array,
    caller: Caller,
  ): Promise<{ readonly sent: true } | { readonly error: string } | Forbidden> {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    const { sha256, sealed } = sealFile(await this.dataKey(), bytes);
    const r2Key = this.#blobKey(sha256);
    return this.#onBlob(r2Key, async () => {
      const open = restoring(this.sql, Date.now());
      if (!open) return { error: "This restore ended. Start it again." };
      const full = overLimit(this.sql, Date.now(), { bytes: open.bytes + bytes.byteLength });
      if (full !== undefined) return { error: full };
      await this.env.BLOBS.put(r2Key, sealed);
      const still = restoring(this.sql, Date.now());
      if (still?.digest !== open.digest) {
        await this.#dropBlob(r2Key, sha256, sealed);
        return { error: "This restore ended. Start it again." };
      }
      stage(this.sql, still, id, { sha256, r2Key, bytes: bytes.byteLength, digest: digestOf(bytes) });
      this.#scheduleAlarm();
      return { sent: true };
    });
  }

  async finishRestore(
    index: ReadableStream<Uint8Array>,
    caller: Caller,
  ): Promise<Restored | { readonly error: string } | Forbidden> {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    const bytes = await readUpTo(index, 2 * BACKUP_TEXT);
    const now = Date.now();
    const open = restoring(this.sql, now);
    if (!bytes || !open || digestOf(bytes) !== open.digest)
      return { error: "This isn't the backup you approved. Start the restore again." };
    const backup = readBackup(new TextDecoder().decode(bytes));
    if ("error" in backup) return backup;
    const before = currentSeq(this.sql);
    const restored = installBackup(this.sql, backup, {
      genuine: isSealed(this.env.SIGNING_SECRET, open.digest, open.seal),
      now,
      sent: sentFiles(this.sql, (id) => this.#blobKey(id)),
    });
    if ("error" in restored) return restored;
    endRestore(this.sql, now);
    this.changed(before);
    return restored;
  }

  cancelRestore(caller: Caller): Forbidden | undefined {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    endRestore(this.sql, Date.now());
    this.#scheduleAndNotify();
    return undefined;
  }

  checkProfiles(): { readonly checking: number; readonly cached: number } {
    const asked = requestChecks(this.sql, Date.now());
    this.#scheduleAndNotify();
    return asked;
  }

  githubRepos(repos: ReadonlyArray<Repo>): Synced {
    const before = currentSeq(this.sql);
    const result = syncRepos(this.sql, repos, Date.now());
    this.changed(before);
    return result;
  }

  githubAccount(account: GithubAccount): Synced {
    const before = currentSeq(this.sql);
    const result = syncAccount(this.sql, account, Date.now());
    this.changed(before);
    return result;
  }

  githubRepoDeleted(repoId: string): void {
    const before = currentSeq(this.sql);
    repoDeleted(this.sql, repoId, Date.now());
    this.changed(before);
  }

  linkOrcid(orcid: string, works: ReadonlyArray<Work>): { readonly proposed: number } {
    const before = currentSeq(this.sql);
    const result = linkOrcid(this.sql, orcid, works, Date.now());
    this.changed(before);
    return result;
  }

  unlinkOrcid(): void {
    unlinkOrcid(this.sql, Date.now());
    this.#scheduleAndNotify();
  }

  orcid(): string | null {
    return linkedOrcid(this.sql) ?? null;
  }

  async search(text: string, caller: Caller): Promise<Results | Forbidden> {
    const asked = this.context(caller);
    if ("status" in asked) return asked;
    const embedded = await this.#embed(text);
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const vector = embedded.vector;
    return search(this.sql, principalOf(ctx.connection), text, { ...(vector && { vector }), now: ctx.now });
  }

  protected samples(): Samples | undefined {
    return samplesIn(this.#db());
  }

  /** Where "Help improve Kipi" events are kept (usage.ts), the same way. */
  protected usage(): Usage {
    return usageIn(this.#db());
  }

  #db(): Db {
    const { HYPERDRIVE } = this.env;
    return {
      // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Db callers specify the row shape for each pg query.
      async query<Row>(text: string, values: Array<unknown>): Promise<{ rows: Array<Row> }> {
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
  }

  protected telemetry(): Dataset | undefined {
    return this.env.SEARCH;
  }

  protected passages(): boolean {
    return asksPassages(this.env);
  }

  protected models(): Pick<Models, "run"> | undefined {
    return this.env.AI;
  }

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

  withdraw(proposalId: string, caller: Caller): Decided {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = withdraw(this.sql, proposalId, ctx);
    this.#scheduleAndNotify();
    return result;
  }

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

  acceptProposals(ids: ReadonlyArray<string>, caller: Caller): AcceptedAll | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const result = acceptAll(this.sql, ids, ctx);
    this.changed(before);
    return result;
  }

  undoAccepted(runs: ReadonlyArray<string>, caller: Caller): UndoneAll | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const before = currentSeq(this.sql);
    const result = undoAccepted(this.sql, runs, ctx);
    this.changed(before);
    return result;
  }

  // Not `connect`: a Durable Object's `connect` is its TCP socket handler.
  addConnection(input: Parameters<typeof connect>[1], selection?: Selection): Connection {
    const now = Date.now();
    const connection = connect(this.sql, input, now, selection);
    if (connection.createdAt === now) this.#toPerson("files");
    return connection;
  }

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

  setLevel(
    id: string,
    rev: number,
    change: Pick<GrantPlan, "level" | "holdDays">,
    signed?: Signed,
  ): Signable {
    const result = setLevel(this.sql, id, rev, change, signed);
    if ("connection" in result && result.connection.rev !== rev) {
      this.#scheduleAndNotify();
      this.resync(id);
    }
    return result;
  }

  mintToken(connectionId: string): string {
    return mintToken(this.sql, this.ctx.id.toString(), connectionId, Date.now());
  }

  authenticate(token: string): Connection | null {
    return authenticate(this.sql, token, Date.now()) ?? null;
  }

  login(selection?: Selection): string {
    return this.mintToken(this.addConnection({ kind: "cli" }, selection).id);
  }

  logout(token: string): boolean {
    const connection = authenticate(this.sql, token, Date.now());
    if (connection) this.disconnect(connection.id);
    return connection !== undefined;
  }

  grant(plan: GrantPlan, signed: Signed): Granted {
    if (signed.challenge !== grantHash(plan))
      return { error: "This isn't the grant you approved. Approve it again." };
    const result = grant(this.sql, plan, signed.signature);
    this.#scheduleAndNotify();
    if ("connection" in result) this.resync(plan.connectionId);
    return result;
  }

  restrict(connectionId: string, change: Parameters<typeof restrict>[2]): Granted {
    const result = restrict(this.sql, connectionId, change);
    this.#scheduleAndNotify();
    if ("connection" in result) this.resync(connectionId);
    return result;
  }

  allowScope(
    connectionId: string,
    scope: Scope,
    on: boolean,
    caller: Caller,
    signed?: Signed,
  ): Signable | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you can grant that." };
    const before = getConnection(this.sql, connectionId)?.sensitive;
    const result = allowScope(this.sql, connectionId, scope, on, signed);
    if ("connection" in result && result.connection.sensitive !== before) {
      this.#scheduleAndNotify();
      this.resync(connectionId);
    }
    return result;
  }

  handoff(noteId: string, caller: Caller): Handoff | Forbidden | { readonly error: string } {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : handoff(this.sql, noteId, ctx);
  }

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

  notePrivacy(noteId: string, caller: Caller): NotePrivacy | Forbidden | { readonly error: string } {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : notePrivacy(this.sql, noteId, ctx);
  }

  onboardingActivity(): ReturnType<typeof onboardingActivity> & {
    readonly used: ReturnType<typeof usedLately>;
  } {
    return { ...onboardingActivity(this.sql), used: usedLately(this.sql, Date.now()) };
  }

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

  private resync(connectionId: string, code = 4002, reason = "This connection's access changed."): void {
    for (const ws of this.ctx.getWebSockets()) {
      const socket = Attachment.assert(ws.deserializeAttachment());
      if (socket?.actor === `connection:${connectionId}`) ws.close(code, reason);
    }
    this.#toPerson("files");
  }

  approve(items: ReadonlyArray<PlanItem>, signed: Signed, caller: Caller): Approved | Forbidden {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    if (signed.challenge !== planHash(items))
      return { error: "This isn't the change you approved. Look at it again and approve it." };
    const approved = recordApproval(this.sql, items, signed.signature, Date.now());
    if ("approvalId" in approved)
      this.push(() => ({
        type: "approved",
        approvals: [{ planHash: planHash(items), approvalId: approved.approvalId }],
      }));
    this.#tellPerson();
    return approved;
  }

  approveWaiting(approvalId: string, signed: Signed, caller: Caller): Approved | Forbidden {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    const items = waitingItems(this.sql, approvalId);
    if (!items) return { error: "This approval isn't waiting any more. Ask again for a new one." };
    return this.approve(items, signed, caller);
  }

  pendingApprovals(caller: Caller, approvalId?: string): Array<WaitingPlan> | Forbidden {
    return this.#notPerson(caller) ?? waitingPlans(this.sql, approvalId);
  }

  declineApproval(approvalId: string, caller: Caller): boolean | Forbidden {
    const refused = this.#notPerson(caller);
    if (refused) return refused;
    const declined = decline(this.sql, approvalId);
    this.#tellPerson();
    return declined;
  }

  /** How many decisions wait for whoever may make them here. */
  waitingCount(caller: Caller): number {
    const proposals = this.listProposals(caller);
    const plans = this.pendingApprovals(caller);
    return ("status" in proposals ? 0 : proposals.length) + ("status" in plans ? 0 : plans.length);
  }

  startReview(noteIds: ReadonlyArray<string>, caller: Caller): string {
    return startReview(this.sql, noteIds, caller.actor, Date.now());
  }

  openReview(nonce: string, signed: Signed, caller: Caller): Opened {
    if (signed.challenge !== nonce) return { error: "This isn't the review you approved. Start it again." };
    return openReview(this.sql, nonce, caller.actor, signed.signature, Date.now());
  }

  async upload(
    bytes: Uint8Array,
    input: { readonly mime: string; readonly kind?: string; readonly name?: string },
    caller: Caller,
  ): Promise<Uploaded> {
    const allowed = this.context(caller);
    if ("status" in allowed) return allowed;
    const refused = refuseUpload(allowed, input.kind);
    if (refused) return refused;
    const key = await this.dataKey();
    const { sha256, sealed } = sealFile(key, bytes);
    const r2Key = this.#blobKey(sha256);
    return this.#onBlob(r2Key, async (): Promise<Uploaded> => {
      const kept = getFile(this.sql, sha256) !== undefined;
      if (!kept) {
        const full = overLimit(this.sql, Date.now(), { notes: 1, bytes: bytes.byteLength });
        if (full !== undefined) return { error: full };
        await this.env.BLOBS.put(r2Key, sealed);
        this.env.USAGE?.writeDataPoint({
          indexes: [this.ctx.id.toString()],
          blobs: ["upload", input.mime],
          doubles: [bytes.byteLength],
        });
      }
      const ctx = this.context(caller);
      if ("status" in ctx) {
        if (!kept) await this.#dropBlob(r2Key, sha256, sealed);
        return ctx;
      }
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
      if (fresh && "error" in result && !getFile(this.sql, sha256))
        await this.#dropBlob(r2Key, sha256, sealed);
      return result;
    });
  }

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

  async #dropPurgedBlobs(now: number): Promise<void> {
    await Promise.all(
      blobsDue(this.sql, now).map(({ r2Key, sha256 }) =>
        this.#onBlob(r2Key, async () => {
          if (!getFile(this.sql, sha256)) await this.deleteBlob(r2Key);
          blobGone(this.sql, r2Key);
        }).catch((error: unknown) => {
          console.error("blob delete failed", error);
          retryBlob(this.sql, r2Key, Date.now() + RETRY_MS);
        }),
      ),
    );
  }

  protected deleteBlob(r2Key: string): Promise<void> {
    return this.env.BLOBS.delete(r2Key);
  }

  async #dropBlob(r2Key: string, sha256: string, sealed: Uint8Array): Promise<void> {
    await this.env.BLOBS.delete(r2Key);
    if (getFile(this.sql, sha256)) await this.env.BLOBS.put(r2Key, sealed);
  }

  file(sha256: string, caller: Caller): FileView | undefined | Forbidden {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const file = getFile(this.sql, sha256);
    return file && viewFile(ctx.connection, file, this.sql);
  }

  classifyFile(sha256: string, kind: string, caller: Caller, signed?: Signed): Classified {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = classifyFile(this.sql, sha256, kind, ctx, signed);
    this.#scheduleAndNotify();
    return result;
  }

  shareFile(sha256: string, on: boolean, caller: Caller, signed?: Signed): Classified {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = shareFile(this.sql, sha256, on, ctx, on ? signed : undefined);
    this.#scheduleAndNotify();
    return result;
  }

  fileWords(sha256: string, passkey: boolean, caller: Caller): ReturnType<typeof fileWords> {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : fileWords(this.sql, sha256, ctx, passkey);
  }

  findInFiles(text: string, passkey: boolean, caller: Caller): ReturnType<typeof findInFiles> {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : findInFiles(this.sql, text, ctx, passkey);
  }

  retryFile(sha256: string, caller: Caller): ReturnType<typeof retryFile> {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = retryFile(this.sql, sha256, ctx);
    this.#scheduleAndNotify();
    return result;
  }

  unindexed(): IndexHealth {
    return indexHealth(this.sql, PERSON);
  }

  retryIndex(noteId: string, caller: Caller): ReturnType<typeof retryIndex> {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    const result = retryIndex(this.sql, noteId, ctx);
    this.#scheduleAndNotify();
    return result;
  }

  deleted(caller: Caller): Array<DeletedNote> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : listDeleted(this.sql, principalOf(ctx.connection), ctx.now);
  }

  files(caller: Caller): Array<FileView> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : listFiles(this.sql, ctx.connection);
  }

  fileToken(
    sha256: string,
    caller: Caller,
    opts: { readonly origin: string; readonly passkey: boolean },
  ): FileToken {
    const ctx = this.context(caller);
    if ("status" in ctx) return ctx;
    return mintFileToken(this.sql, this.ctx.id.toString(), sha256, ctx, opts);
  }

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

  laptopFiles(connectionId: string, keepsSensitive: boolean): Array<LaptopFile> | Forbidden {
    const ctx = this.context({ actor: "laptop", connectionId });
    if ("status" in ctx) return ctx;
    return ctx.connection ? laptopFiles(this.sql, ctx.connection, keepsSensitive) : [];
  }

  async openLaptopFile(
    connectionId: string,
    keepsSensitive: boolean,
    id: string,
  ): Promise<{ readonly bytes: Uint8Array; readonly sha256: string } | null> {
    const allowed = () => {
      const files = this.laptopFiles(connectionId, keepsSensitive);
      return !("status" in files) && files.some((file) => file.id === id);
    };
    const file = allowed() ? getFile(this.sql, id) : undefined;
    if (!file) return null;
    const [key, object] = await Promise.all([this.dataKey(), this.env.BLOBS.get(file.r2Key)]);
    if (!object) throw new Error(`The record's file ${id} is missing from R2.`);
    const bytes = unseal(key, new Uint8Array(await object.arrayBuffer()), `file:${id}`);
    // Reclassified, moved out of the selection or disconnected while it loaded: it stays here.
    if (!allowed()) return null;
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  laptopFileText(connectionId: string, keepsSensitive: boolean, id: string) {
    const ctx = this.context({ actor: "laptop", connectionId });
    if ("status" in ctx || !ctx.connection) return null;
    return laptopFileText(this.sql, ctx.connection, keepsSensitive, id) ?? null;
  }

  /** Keeps how a laptop's sync is going (usage.ts), while its person shares usage. */
  async laptopHealth(connectionId: string, health: LaptopHealth): Promise<void> {
    const record = this.ctx.id.toString();
    await this.usage().add(record, [laptopEvent(health, connectionTag(record, connectionId))]);
  }

  /**
   * Answers with the file's id and what this laptop's files do, the same whether or not the record had it or the
   * connection may see it.
   */
  async saveLaptopFile(
    connectionId: string,
    bytes: Uint8Array,
    input: { readonly mime: string; readonly name?: string },
  ): Promise<{ readonly id: string; readonly opens: boolean } | Forbidden | { readonly error: string }> {
    const saved = await this.upload(bytes, input, { actor: "laptop", connectionId, inFolder: true });
    if ("status" in saved || "error" in saved) return saved;
    return {
      id: fileId(await this.dataKey(), bytes),
      opens: getConnection(this.sql, connectionId)?.filesOpenSince !== undefined,
    };
  }

  secrets(caller: Caller): Array<SecretView> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : listSecrets(this.sql, ctx);
  }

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

  fills(url: string, caller: Caller): Array<FillView> | Forbidden {
    const ctx = this.context(caller);
    return "status" in ctx ? ctx : pendingFills(this.sql, url, ctx);
  }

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

  protected async vaultKeys(): Promise<VaultKeys> {
    const [current, previous] = await Promise.all([
      this.env.VAULT_KEY.get(),
      this.env.VAULT_KEY_PREVIOUS?.get(),
    ]);
    return { current, previous };
  }

  async rewrapDataKey(): Promise<string> {
    return rewrapDataKey(this.sql, await this.vaultKeys());
  }

  private dataKey(): Promise<Uint8Array> {
    if (!this.#dataKey) {
      const loading = this.vaultKeys().then((keys) => dataKey(this.sql, keys));
      loading.catch(() => (this.#dataKey = undefined));
      this.#dataKey = loading;
    }
    return this.#dataKey;
  }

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
    const socket = Socket.assert(ws.deserializeAttachment());
    const sender = this.sender(socket.actor);
    if (!sender) return ws.close(4001, "This connection was disconnected.");
    const supportsSelection =
      message.type === "hello" ? !!message.supportsSelection : socket.supportsSelection;
    if (sender.reader.selection && !supportsSelection) {
      send({ type: "error", message: "Update Kipi before syncing selected notes." });
      return ws.close(4002, "Update Kipi before syncing selected notes.");
    }
    if (message.type === "hello") {
      const connection = connectionOf(this.sql, socket.actor);
      ws.serializeAttachment({
        ...socket,
        clientId: message.clientId,
        attempt: message.attempt,
        supportsSelection: !!message.supportsSelection,
        ...(connection && { files: laptopFilesDigest(this.sql, connection) }),
      } satisfies Socket);
    } else if (message.clientId !== socket.clientId)
      return send({ type: "error", message: "Say hello first." });
    let served;
    try {
      const ctx = { actor: socket.actor, now: Date.now(), readOnly: sender.readOnly };
      served = serve(this.sql, message, ctx, sender.reader);
    } catch (error) {
      console.error("sync message failed", error);
      return send({ type: "error", message: "The record could not apply that message." });
    }
    for (const reply of served.replies) {
      if (reply.type === "snapshot" && reply.selected) this.remember(ws, reply);
      send(reply);
    }
    if (served.push) this.push(served.push);
    this.#scheduleAndNotify();
  }

  private sender(actor: string): { readonly reader: Principal; readonly readOnly: boolean } | undefined {
    if (!actor.startsWith("connection:")) return { reader: PERSON, readOnly: false };
    const connection = connectionOf(this.sql, actor);
    return connection && { reader: principalOf(connection), readOnly: connection.level === "read" };
  }

  private changed(before: number): void {
    this.#scheduleAndNotify();
    this.#nameLists();
    if (currentSeq(this.sql) > before)
      this.push((reader, disclosed) => changesSince(this.sql, before, reader, null, disclosed));
  }

  private remember(
    ws: WebSocket,
    message: Extract<ServerMessage, { type: "snapshot" }> | Disclosed,
  ): boolean {
    const socket = Socket.assert(ws.deserializeAttachment());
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
    const previous = socket.disclosed;
    const unchanged = previous?.digest === fingerprint;
    if (unchanged && "notes" in message && message.attempt === null) state.seq = previous.seq;
    this.#disclosed.set(ws, state);
    ws.serializeAttachment({
      ...socket,
      disclosed: { digest: fingerprint, seq: state.seq },
    } satisfies Socket);
    return !unchanged;
  }

  #send(ws: WebSocket, text: string): void {
    try {
      ws.send(text);
    } catch {
      try {
        ws.close(1011, "Socket closed.");
      } catch {}
    }
  }

  private push(feed: (reader: Principal, disclosed?: Disclosed) => ServerMessage): void {
    const built = new Map<string, string>();
    for (const ws of this.ctx.getWebSockets()) {
      const socket = Attachment.assert(ws.deserializeAttachment());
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

  async jobInput(jobId: string): Promise<JobWork | null> {
    const input = jobInput(this.sql, jobId);
    if (!input) {
      this.#scheduleAndNotify();
      return null;
    }
    if ("note" in input) {
      if (input.job.kind === "doi")
        return { kind: "doi", doi: DoiNote.assert(JSON.parse(input.note.fm)).doi };
      if (input.job.kind === "index") return { kind: "index", note: input.note };
      if (input.job.kind === "project") return { kind: "project", told: this.#told(input.note) };
      if (input.job.kind === "link") {
        const work = linkWork(input.note);
        if (work) return { kind: "link", work };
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
      throw new Error(`drift job ${jobId} has no profile to read`);
    }
    if (!("file" in input)) return { kind: "remind", reminder: takeReminders(this.sql, Date.now()) };
    const { file } = input;
    const object = await this.env.BLOBS.get(file.r2Key);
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

  installReminders(jobId: string, covered: ReadonlyArray<Waiting>): "installed" | "dropped" {
    const result = installReminders(this.sql, jobId, covered);
    this.#scheduleAndNotify();
    return result;
  }

  returnReminders(covered: ReadonlyArray<Waiting>): void {
    returnReminders(this.sql, covered);
    this.#scheduleAndNotify();
  }

  projectTold(jobId: string): void {
    finishJob(this.sql, jobId, () => {});
    this.#scheduleAndNotify();
  }

  installIndex(jobId: string, chunks: ReadonlyArray<ChunkInput>): "installed" | "dropped" {
    const result = finishJob(this.sql, jobId, (job) => putChunks(this.sql, job.noteId, job.rev, chunks));
    for (const check of this.#indexWaiters) check();
    this.#scheduleAndNotify();
    return result;
  }

  /** Where a note's indexing has got to, and what else this record has out, for a wait on it that ran out. */
  indexState(id: string) {
    const [job] = this.sql.all<Pick<Job, "status" | "attempts" | "dispatchedAt">>(
      "SELECT status, attempts, dispatchedAt FROM jobs WHERE kind = 'index' AND noteId = ?",
      id,
    );
    return {
      job: job && {
        status: job.status,
        attempts: job.attempts,
        ...(job.dispatchedAt !== null && { sentAgo: Date.now() - job.dispatchedAt }),
      },
      out: this.sql.all<{ kind: string; status: string; n: number }>(
        "SELECT kind, status, count(*) AS n FROM jobs GROUP BY kind, status",
      ),
    };
  }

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

  installLookup(jobId: string, found: Found): "installed" | "dropped" {
    const before = currentSeq(this.sql);
    const result = installLookup(this.sql, jobId, found, Date.now());
    this.changed(before);
    return result;
  }

  installProfile(jobId: string, seen: ProfileSeen): "installed" | "dropped" {
    const before = currentSeq(this.sql);
    const result = installProfile(this.sql, jobId, seen, Date.now());
    this.changed(before);
    return result;
  }

  async installLink(jobId: string, seen: LinkSeen, pdf?: Uint8Array): Promise<"installed" | "dropped"> {
    if (pdf && overLimit(this.sql, Date.now(), { notes: 1, bytes: pdf.byteLength }) === undefined) {
      const key = await this.dataKey();
      const { sha256, sealed } = sealFile(key, pdf);
      const r2Key = this.#blobKey(sha256);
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

  override async alarm(): Promise<void> {
    const now = Date.now();
    purge(this.sql, now);
    const seq = currentSeq(this.sql);
    releaseDue(this.sql, now);
    if (currentSeq(this.sql) > seq)
      this.push((reader, disclosed) => changesSince(this.sql, seq, reader, null, disclosed));
    this.#scheduleAndNotify();
    const due = dueJobs(this.sql, now);
    const down = new Set<boolean>();
    for (const slow of [false, true]) {
      const jobs = due.filter(({ kind }) => SLOW[kind] === slow);
      if (jobs.length === 0) continue;
      try {
        await ((slow && this.env.FILE_JOBS) || this.env.JOBS).sendBatch(
          jobs.map((job) => ({ body: { base: this.ctx.id.toString(), jobId: job.id, kind: job.kind } })),
        );
      } catch (error) {
        console.error("job dispatch failed", { slow }, error);
        down.add(slow);
        continue;
      }
      markDispatched(
        this.sql,
        jobs.map((job) => job.id),
        now,
      );
    }
    await this.#dropPurgedBlobs(now);
    if (down.size === 0) return this.#scheduleAndNotify();
    // Jobs for a queue that is down stay due. They are tried again in a minute rather than spinning, and rather than
    // throwing, since the runtime stops retrying a failing alarm after a few attempts. Nothing else waits for them.
    const at = Date.now();
    void this.ctx.storage.setAlarm(Math.min(at + RETRY_MS, nextWake(this.sql, at, down) ?? Infinity));
  }

  /**
   * Points the alarm at the next background work, or clears it. No await separates it from the write it
   * follows, so the runtime commits both together.
   */
  #scheduleAlarm(): void {
    const at = nextWake(this.sql, Date.now());
    void (at === null ? this.ctx.storage.deleteAlarm() : this.ctx.storage.setAlarm(at));
  }

  #scheduleAndNotify(): void {
    this.#scheduleAlarm();
    this.#tellPerson();
    this.#tellManifest();
  }

  /** What waits for a passkey is told with the proposals: a tab asks for both again. */
  #toHear(): Record<"proposals" | "files", string> {
    return {
      proposals: `${proposalsRev(this.sql)} ${waitingMark(this.sql)}`,
      files: `${filesRev(this.sql)}`,
    };
  }

  #tellPerson(): void {
    const now = this.#toHear();
    for (const type of ["proposals", "files"] as const) {
      if (now[type] === this.#heard[type]) continue;
      this.#heard[type] = now[type];
      this.#toPerson(type);
      if (type === "files") this.#tellLaptops();
    }
  }

  #tellLaptops(): void {
    for (const ws of this.ctx.getWebSockets()) {
      const socket = Attachment.assert(ws.deserializeAttachment());
      const connection = socket?.clientId ? connectionOf(this.sql, socket.actor) : undefined;
      if (!socket || !connection) continue;
      const files = laptopFilesDigest(this.sql, connection);
      if (files === socket.files) continue;
      ws.serializeAttachment({ ...socket, files } satisfies Socket);
      this.#send(ws, JSON.stringify({ type: "files" } satisfies ServerMessage));
    }
  }

  #toPerson(type: "proposals" | "files"): void {
    const text = JSON.stringify({ type } satisfies ServerMessage);
    for (const ws of this.ctx.getWebSockets()) {
      const socket = Attachment.assert(ws.deserializeAttachment());
      if (socket?.clientId && !socket.actor.startsWith("connection:")) this.#send(ws, text);
    }
  }

  #tellManifest(): void {
    const version = manifestVersion(this.sql);
    if (version === this.#manifest) return;
    this.#manifest = version;
    const text = JSON.stringify({ type: "manifest" } satisfies ServerMessage);
    for (const ws of this.ctx.getWebSockets()) {
      const socket = Attachment.assert(ws.deserializeAttachment());
      if (socket && !this.sender(socket.actor)?.reader.selection) this.#send(ws, text);
    }
  }
}
