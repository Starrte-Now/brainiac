// This tab's view of the person's record: one sync client over one WebSocket (`/sync`, the session cookie), kept
// in this tab's IndexedDB slot so a returning visit shows the record before the socket is up. Every edit goes
// through the client's mutate path; nothing here names a record, the session does. The store is keyed by the
// signed-in account, so two people sharing a browser never share a copy.
import { fresh } from "./auth.ts";
import { parseNote, pathKey, PathError, resolveFile } from "@kipi/core";
import type { DeletedNote, Manifest, PlanItem, ServerMessage } from "@kipi/core";
import { SyncClient } from "@kipi/sync";
import { openTabStore } from "@kipi/sync/browser";
import { useSyncExternalStore } from "react";

import type { Saved, SaveOnline } from "./fields.ts";
import { timed, track, watch } from "./usage.ts";

export type Status = "loading" | "connecting" | "live" | "offline" | "signed-out";

export interface NoteView {
  readonly id: string;
  readonly path: string;
  readonly raw: string;
  readonly class: "normal" | "sensitive";
}

/** A file as the person sees it (the record's `viewFile` for the person). */
export interface FileItem {
  readonly sha256: string;
  readonly class: "unclassified" | "vault" | "normal" | "sensitive";
  readonly kind: string | null;
  readonly mime: string;
  readonly bytes: number;
  readonly checks: "clean" | "found" | "unreadable";
  readonly findings: ReadonlyArray<string>;
  readonly confirmed: boolean;
  /** Where it sits in the record, which its sidecar note's `file:` resolves to; null for an upload from before. */
  readonly path: string | null;
  /** The person's own name for it. */
  readonly name: string | null;
  /** The person lets their agents see this photo itself. */
  readonly shared: boolean;
  /** A PDF with a picture whose text the checks read: searched, or waiting for the person to confirm its kind. */
  readonly text?: "searched" | "waiting";
  /** Whether a PDF holds JPEG page images `photos` can hand over, or `"pending"` before its first reading; omitted while unknown or not a PDF. */
  readonly pageImages?: boolean | "pending";
  /** A photo or scan no model takes, so sharing it gives agents nothing (`unreadableBy` in packages/base). */
  readonly unreadable?: "type" | "size" | "pages";
}

/** An open proposal as the record lists it for the person (`pending` in packages/base). */
export interface ProposalItem {
  readonly id: string;
  readonly kind: "change" | "conflict";
  /** Who proposed it: GitHub, an agent's host, the person's laptop. */
  readonly by: string;
  /** What accepting it does to each note. */
  readonly items: ReadonlyArray<PlanItem>;
  /** When a held change applies on its own; null when it waits for the person. */
  readonly autoApplyAt: number | null;
}

const LAST_USER = "kipi:user";
/** IndexedDB names start with this, so signing out can clear them all (apps/worker/src/auth/pages.ts). */
const STORE_PREFIX = "kipi:";
/**
 * Where the account page says the person signed out (apps/worker/src/auth/pages.ts): every open tab lets go of
 * its copy, so the page can delete it.
 */
const SIGN_OUT_CHANNEL = "kipi:session";

const listeners = new Set<() => void>();
let version = 0;
let status: Status = "loading";
let client: SyncClient | undefined;
let manifest: Manifest | null = null;
let files: ReadonlyArray<FileItem> = [];
let filesLoaded = false;
/**
 * The record's open proposals, from `/api/proposals`; `undefined` until it answers, `null` on failure. Kept in memory only, like
 * sensitive notes: a proposal can carry one's values, and this device may not be the person's own.
 */
let proposals: ReadonlyArray<ProposalItem> | null | undefined;
/** Counts asks for the list, so an answer overtaken by a later ask is dropped. */
let proposalsAsked = 0;
/** The same for the manifest and the file list. */
let refreshAsked = 0;
/** The last read of them failed (offline at start, say): going live reads them again. */
let refreshFailed = false;
/** The record has answered with its manifest this visit: until then, checks that need the schema can't run. */
let schemaLoaded = false;
let release: (() => Promise<void>) | undefined;
let socket: WebSocket | undefined;
let retry = 0;
/** This visit's socket has been live before: going live again means it was away, and may have missed a push. */
let wasLive = false;
let started = false;
/** Signed out in some tab: this one holds no copy and never reconnects. */
let stopped = false;

/** For usage events (usage.ts): whether this visit reached the record yet, and since when it has been out of reach. */
let wentLive = false;
let offlineAt: number | undefined;

function changed() {
  version++;
  for (const listener of listeners) listener();
}

const setStatus = (next: Status) => {
  if (status === next) return;
  if (next === "live" && !wentLive) track("live", { ms: Math.round(performance.now()) });
  if (next === "live") wentLive = true;
  if (next === "offline") offlineAt ??= Date.now();
  else if (next === "live" && offlineAt !== undefined) {
    track("sync", { state: "back", ms: Date.now() - offlineAt });
    offlineAt = undefined;
  }
  status = next;
  changed();
};

/** The account this device last signed in as; per-device settings (onboarding) are kept under it. */
export const remembered = () => {
  try {
    return localStorage.getItem(LAST_USER) ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * Opens the signed-in account's copy. Sign-out can land during any await here, so each one is followed by a check:
 * a copy opened after it is let go again at once, never kept or connected.
 */
async function openStore(user: string) {
  await release?.();
  release = undefined;
  socket?.close();
  if (stopped) return;
  const slot = await openTabStore(`${STORE_PREFIX}${user}`);
  if (stopped) return slot.release();
  const opened = await SyncClient.open({
    store: slot.store,
    send: (message) => socket?.send(JSON.stringify(message)),
    newClientId: () => crypto.randomUUID(),
    // The site keeps no SQL of its own, so it speaks no SQL schema version.
    schemaVersion: 0,
    appVersion: "web",
  });
  if (stopped) return slot.release();
  release = slot.release;
  client = opened;
  client.subscribe(changed);
  changed();
}

function connect() {
  if (
    stopped ||
    !client ||
    socket?.readyState === WebSocket.OPEN ||
    socket?.readyState === WebSocket.CONNECTING
  )
    return;
  if (!navigator.onLine) return setStatus("offline");
  const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/sync`);
  socket = ws;
  setStatus("connecting");
  ws.addEventListener("open", () => {
    if (socket !== ws) return;
    retry = 0;
    client?.connect();
  });
  ws.addEventListener("message", (event) => {
    if (socket !== ws || typeof event.data !== "string") return;
    const message: ServerMessage = JSON.parse(event.data);
    // The record's proposals changed: one came, went, or turned into a conflict.
    if (message.type === "proposals") return void loadProposals();
    // Its manifest changed (organize), or its files did (a file job's checks, a confirmed kind): forms, checks and
    // the file pane take them without a reload.
    if (message.type === "manifest" || message.type === "files") return void refresh();
    client?.receive(message);
    // Live once the client took the record's answer to its hello (what changed, or all of it): before that, this
    // tab holds only its stored copy, without the sensitive notes it never keeps. An answer it set aside (one an
    // earlier hello was overtaken by) leaves its cursor where it was.
    const cursor = client?.state.cursor;
    if (
      (message.type === "snapshot" && cursor === message.seq) ||
      (message.type === "changes" && cursor === message.to)
    ) {
      // Back online: proposals decided or made while this tab was away come in with the record, and so does a
      // manifest changed meanwhile (start already asked for it on the first connect, unless that failed).
      if (status !== "live") {
        void loadProposals();
        if (wasLive || refreshFailed) void refresh();
      }
      wasLive = true;
      setStatus("live");
    }
  });
  ws.addEventListener("close", () => {
    if (socket !== ws) return;
    socket = undefined;
    client?.disconnect();
    setStatus("offline");
    // Backs off to 30 s; coming back online or to the tab tries at once.
    if (!stopped) setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
  });
}

/** What a sensitive note's online save says when the tab is offline. */
export const OFFLINE_SENSITIVE = "Sensitive notes save only while you're online on this device.";

/** The latest text and revision the record accepted from this tab's online saves, per note. */
const accepted = new Map<string, { readonly rev: number; readonly raw: string }>();
/** Each note's online saves, in order: the next builds on what the last one wrote. */
const saving = new Map<string, Promise<unknown>>();

/** The latest text of a note saved online: what the save wrote, until the sync push brings it. */
const latest = (noteId: string) => {
  const remote = client?.state.remote.get(noteId);
  const mine = accepted.get(noteId);
  return mine && (!remote || mine.rev > remote.rev) ? mine : remote;
};

/** Saves a sensitive note's edit straight to the record, as the person; never through the client's queue. */
export const saveOnline: SaveOnline = (noteId, edit, from) => post(noteId, edit, from);

/** What a review edit came to; `ended` when the record says the review session no longer covers it. */
export type Reviewed = Saved | { readonly error: string; readonly ended: true };

/**
 * A review mode edit, straight to the record inside the review session the person signed (`review`), whatever the
 * note's class: the session is an online thing, and its edits never wait in this device's queue. Made on `from`,
 * the text the person saw, so a note changed meanwhile is a conflict, never an edit to values nobody looked at.
 */
export const saveReviewed = (
  noteId: string,
  edit: (raw: string) => string,
  review: string,
  from: { readonly rev: number; readonly raw: string },
): Promise<Reviewed> => post(noteId, edit, from, review);

/**
 * The text and revision a review card shows: the latest the record accepted. `undefined` while this tab has an
 * edit to the note still on its way, since a review must judge what the record holds.
 */
export function reviewBase(noteId: string): { readonly rev: number; readonly raw: string } | undefined {
  const base = latest(noteId);
  const pending = client?.state.pending.some((p) => p.noteId === noteId) ?? false;
  return base && !pending && !client?.state.blocked.get(noteId)?.length ? base : undefined;
}

function post(
  noteId: string,
  edit: (raw: string) => string,
  from?: { readonly rev: number; readonly raw: string },
  review?: string,
  approvalId?: string,
): Promise<Reviewed> {
  const run = async (): Promise<Reviewed> => {
    if (status !== "live")
      return { error: review ? "You're offline: review needs the record." : OFFLINE_SENSITIVE };
    const base = from ?? latest(noteId);
    if (!base) return { error: "This note is gone." };
    const raw = edit(base.raw);
    if (raw === base.raw) return undefined;
    const res = await api(`/api/notes/${noteId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        raw,
        baseRev: base.rev,
        ...(review !== undefined && { review }),
        ...(approvalId !== undefined && { approvalId }),
      }),
    }).catch(() => undefined);
    if (!res) return { error: "You're offline, so this edit wasn't saved." };
    const body = await res.json().catch(() => ({}));
    if (review !== undefined && body.needsApproval) return { error: body.error, ended: true };
    // The plan exactly as the record sent it: it is what the person sees, signs and the record checks.
    if (body.needsApproval && typeof body.planHash === "string" && Array.isArray(body.items))
      return {
        error: body.error,
        approval: {
          planHash: body.planHash,
          items: body.items,
          resend: (id: string) => post(noteId, () => raw, base, undefined, id),
        },
      };
    if (!res.ok) return { error: body.error ?? "This edit wasn't saved." };
    accepted.set(noteId, { rev: body.rev, raw });
    return { rev: body.rev, raw };
  };
  const next = (saving.get(noteId) ?? Promise.resolve()).then(run).finally(changed);
  saving.set(noteId, next);
  return next;
}

/**
 * Loads the manifest and the file list; both come from the record over HTTP, not the sync socket, which only says
 * when the manifest changed.
 */
export async function refresh() {
  const asked = ++refreshAsked;
  const next = await Promise.all([api("/api/schema"), api("/api/files")])
    .then(async ([schema, list]) => ({
      manifest: schema.ok ? (await schema.json()).manifest : manifest,
      schemaLoaded: schema.ok || schemaLoaded,
      files: list.ok ? (await list.json()).files : files,
      filesLoaded: list.ok || filesLoaded,
    }))
    // Offline: what this tab has stays; the next time it goes live it asks again.
    .catch(() => undefined);
  // An answer overtaken by a later ask (the manifest changed again meanwhile) would put the older one back.
  if (stopped || asked !== refreshAsked) return;
  refreshFailed = !next;
  if (!next) return;
  ({ manifest, files, filesLoaded, schemaLoaded } = next);
  changed();
}

/** Asks the record for its open proposals; the socket says when to ask again. */
export async function loadProposals() {
  const asked = ++proposalsAsked;
  const res = await api("/api/proposals").catch(() => undefined);
  const body = res?.ok ? await res.json().catch(() => undefined) : undefined;
  if (stopped || asked !== proposalsAsked) return;
  proposals = Array.isArray(body?.proposals) ? body.proposals : null;
  changed();
}

/**
 * Same-origin JSON calls to the Worker's site routes (apps/worker/src/site.ts), each with a session cookie that is
 * still good (auth.ts): Clerk's lasts a minute.
 */
export const api = async (path: string, init: RequestInit = {}) => {
  await fresh();
  return timed(path, init.method ?? "GET", () => fetch(path, { ...init, credentials: "same-origin" }));
};

/** Lets go of this tab's copy: the socket, the client and its IndexedDB connection and slot. */
async function stop() {
  stopped = true;
  const closing = socket;
  socket = undefined;
  closing?.close();
  client = undefined;
  accepted.clear();
  files = [];
  filesLoaded = false;
  proposals = undefined;
  manifest = null;
  schemaLoaded = false;
  await release?.();
  release = undefined;
  status = "signed-out";
  changed();
}

/** Starts this tab's client once: the stored copy at once, then the session, then the socket. */
export async function start() {
  if (started) return;
  started = true;
  try {
    const channel = new BroadcastChannel(SIGN_OUT_CHANNEL);
    channel.addEventListener("message", (event) => {
      if (event.data === "signed-out") void stop();
    });
  } catch {
    // No BroadcastChannel: sign-out still deletes the copy once this tab closes.
  }
  const last = remembered();
  if (last) await openStore(last);
  let user: string | undefined;
  try {
    const res = await api("/api/session");
    if (res.status === 401) {
      await release?.();
      client = undefined;
      return setStatus("signed-out");
    }
    user = (await res.json()).user;
  } catch {
    return setStatus(client ? "offline" : "signed-out");
  }
  // Signed out while the session answered: stop() let the copy go, and nothing opens or connects again.
  if (stopped) return;
  if (!user) return setStatus("signed-out");
  watch();
  if (user !== last) {
    try {
      localStorage.setItem(LAST_USER, user);
    } catch {
      // Private windows: the copy just isn't found again next visit.
    }
    await openStore(user);
  }
  if (stopped) return;
  connect();
  addEventListener("online", connect);
  // A socket can sit open for a while after the network goes; offline is offline now (sensitive notes go read-only).
  addEventListener("offline", () => {
    if (stopped) return;
    const closing = socket;
    socket = undefined;
    client?.disconnect();
    setStatus("offline");
    closing?.close();
  });
  addEventListener("visibilitychange", () => document.visibilityState === "visible" && connect());
  await refresh();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Re-renders whenever anything in this tab's record changes. */
export function useRecord() {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
  return { status, client, manifest, files, filesLoaded, schemaLoaded, proposals };
}

/** The stored file a note's `file:` names, resolved from the note's own folder, as the record resolves it. */
export function fileOf(uploads: ReadonlyArray<FileItem>, path: string, file: unknown): FileItem | undefined {
  if (typeof file !== "string") return undefined;
  let key: string;
  try {
    key = pathKey(resolveFile(path, file));
  } catch (error) {
    if (error instanceof PathError) return undefined;
    throw error;
  }
  return uploads.find((f) => f.path !== null && pathKey(f.path) === key);
}

/** Live sidecars whose relative file path resolves to this upload. */
export function sidecarsOf(
  sync: SyncClient | undefined,
  path: string | null,
): Array<{ id: string; path: string }> {
  if (!sync || path === null) return [];
  const key = pathKey(path);
  const sidecars: Array<{ id: string; path: string }> = [];
  for (const [id, note] of sync.state.remote) {
    // Remote text identifies the stored attachment even while the sidecar has a pending delete.
    const file = parseNote(note.raw).data["file"];
    if (typeof file !== "string") continue;
    try {
      if (pathKey(resolveFile(note.path, file)) === key) sidecars.push({ id, path: note.path });
    } catch (error) {
      if (!(error instanceof PathError)) throw error;
    }
  }
  return sidecars.toSorted((a, b) => a.path.localeCompare(b.path));
}

/** The local edit is optimistic. Wait for both the result and the record's copy before offering a link. */
export function afterNoteChange(sync: SyncClient, id: string, kind: "delete" | "restore", done: () => void) {
  // Approval requeues the same change in one notification. Dismissal clears it without a retry.
  let awaitingApproval = false;
  const unsubscribe = sync.subscribe((ids) => {
    if (!ids.has(id)) return;
    const { pending, blocked, remote } = sync.state;
    if (sync.withheld(id)) return unsubscribe();
    if (pending.some((p) => p.noteId === id && p.change.kind === kind)) {
      awaitingApproval = false;
      return;
    }
    const refusal = blocked.get(id)?.findLast((b) => b.change.kind === kind);
    if (refusal?.needsApproval) {
      awaitingApproval = true;
      return;
    }
    if (refusal || awaitingApproval) return unsubscribe();
    if (remote.has(id) !== (kind === "restore")) return;
    unsubscribe();
    done();
  });
}

export async function loadDeleted(signal: AbortSignal): Promise<ReadonlyArray<DeletedNote>> {
  const response = await api("/api/deleted", { signal });
  if (!response.ok) throw new Error("Recently deleted notes couldn't be loaded.");
  return (await response.json()).deleted;
}

/** A note's `type` from its front-matter, per client and reused while the text is unchanged. */
const noteTypes = new WeakMap<
  SyncClient,
  Map<string, { readonly raw: string; readonly type: string | undefined }>
>();

function typeOf(
  cache: Map<string, { readonly raw: string; readonly type: string | undefined }>,
  id: string,
  raw: string,
): string | undefined {
  const cached = cache.get(id);
  if (cached?.raw === raw) return cached.type;
  let type: string | undefined;
  try {
    const value = parseNote(raw).data["type"];
    type = typeof value === "string" ? value : undefined;
  } catch {
    // Unreadable front-matter stays visible so the person can open and fix the note.
    type = undefined;
  }
  cache.set(id, { raw, type });
  return type;
}

/** Every record note this tab browses (remote + pending), leaving out internal `Question` notes. */
export function notesOf(sync: SyncClient | undefined, onlyType?: string): Array<NoteView> {
  if (!sync) return [];
  let cache = noteTypes.get(sync);
  if (!cache) {
    cache = new Map();
    noteTypes.set(sync, cache);
  }
  const notes: Array<NoteView> = [];
  const seen = new Set<string>();
  for (const [id, remote] of sync.state.remote) {
    const raw = sync.working(id);
    if (raw === undefined) continue;
    seen.add(id);
    const type = typeOf(cache, id, raw);
    if (type === "Question" || (onlyType !== undefined && type !== onlyType)) continue;
    notes.push({ id, path: remote.path, raw, class: remote.class });
  }
  for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
  return notes.toSorted((a, b) => a.path.localeCompare(b.path));
}
