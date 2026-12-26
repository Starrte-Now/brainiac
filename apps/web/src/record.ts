import {
  decodeServerMessage,
  parseNote,
  pathKey,
  PathError,
  resolveFile,
  isUlid,
  resolveRelation,
} from "@kipi/core";
import type { DeletedNote, Fields, Manifest } from "@kipi/core";
import { SyncClient } from "@kipi/sync";
import { openTabStore } from "@kipi/sync/browser";
import { useSyncExternalStore } from "react";

import { belongsTo, forgetPicked, knows } from "./adding.ts";
import { fresh } from "./auth.ts";
import type { FileItem, ProposalItem } from "./decode.ts";
import {
  decodeResponse,
  deletedListOf,
  errorOf,
  filesListOf,
  manifestOf,
  proposalsListOf,
  revOf,
  stringField,
} from "./decode.ts";
import type { Saved, SaveOnline } from "./fields.ts";
import { inPathOrder } from "./names.ts";
import { timed, track, watch } from "./usage.ts";

export type Status = "loading" | "connecting" | "live" | "offline" | "signed-out";

/** The server can be asked, whether or not the record itself has come yet. */
export const reachable = (now: Status) => now === "connecting" || now === "live";

/** The record is still on its way: what this tab lacks may only not be here yet. */
export const arriving = (now: Status) => now === "loading" || now === "connecting";

export interface NoteView {
  readonly id: string;
  readonly path: string;
  readonly raw: string;
  readonly class: "normal" | "sensitive";
  /** Its fields, or undefined when its front-matter can't be read. */
  readonly data: Fields | undefined;
}

export type { FileItem, ProposalItem } from "./decode.ts";

const LAST_USER = "kipi:user";
const STORE_PREFIX = "kipi:";
const SIGN_OUT_CHANNEL = "kipi:session";

const listeners = new Set<() => void>();
let version = 0;
let status: Status = "loading";
let client: SyncClient | undefined;
let manifest: Manifest | null = null;
let files: ReadonlyArray<FileItem> = [];
let filesLoaded = false;
let proposals: ReadonlyArray<ProposalItem> | null | undefined;
let proposalsAsked = 0;
let refreshAsked = 0;
let refreshFailed = false;
let schemaLoaded = false;
let release: (() => Promise<void>) | undefined;
let socket: WebSocket | undefined;
let retry = 0;
let wasLive = false;
let started = false;
/** Whose record this tab has open. The session is shared by every tab, and another of them can sign someone else in. */
let person: string | undefined;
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

export const remembered = () => {
  try {
    return localStorage.getItem(LAST_USER) ?? undefined;
  } catch {
    return undefined;
  }
};

async function openStore(user: string) {
  await release?.();
  release = undefined;
  socket?.close();
  if (stopped) return;
  const slot = await openTabStore(`${STORE_PREFIX}${user}`);
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Sign-out can stop the record during the await.
  if (stopped) return slot.release();
  const opened = await SyncClient.open({
    store: slot.store,
    send: (message) => socket?.send(JSON.stringify(message)),
    newClientId: () => crypto.randomUUID(),
    schemaVersion: 0,
    appVersion: "web",
  });
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Sign-out can stop the record during the await.
  if (stopped) return slot.release();
  release = slot.release;
  client = opened;
  client.subscribe(changed);
  changed();
}

const isOnline = () => navigator.onLine;

function subscribeOnline(listener: () => void) {
  addEventListener("online", listener);
  addEventListener("offline", listener);
  return () => {
    removeEventListener("online", listener);
    removeEventListener("offline", listener);
  };
}

export const useOnline = () => useSyncExternalStore(subscribeOnline, isOnline, () => false);

function connect() {
  if (
    stopped ||
    !client ||
    socket?.readyState === WebSocket.OPEN ||
    socket?.readyState === WebSocket.CONNECTING
  )
    return;
  if (!isOnline()) return setStatus("offline");
  const now = remembered();
  if (now !== undefined && person !== undefined && now !== person) return void stop();
  // The server refuses a socket opened for someone other than who is signed in (apps/worker/src/devices.ts).
  const query = person === undefined ? "" : `?${new URLSearchParams({ user: person }).toString()}`;
  const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/sync${query}`);
  socket = ws;
  setStatus("connecting");
  ws.addEventListener("open", () => {
    if (socket !== ws) return;
    retry = 0;
    client?.connect();
  });
  ws.addEventListener("message", (event) => {
    if (socket !== ws || typeof event.data !== "string") return;
    const message = decodeServerMessage(event.data);
    if ("invalid" in message) return ws.close();
    if (message.type === "proposals") {
      waitingChanged?.();
      return void loadProposals();
    }
    if (message.type === "manifest" || message.type === "files") return refreshSoon();
    client?.receive(message);
    const cursor = client?.state.cursor;
    if (
      (message.type === "snapshot" && cursor === message.seq) ||
      (message.type === "changes" && cursor === message.to)
    ) {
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
    if (!stopped) setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry++));
  });
}

export const OFFLINE_SENSITIVE = "Sensitive notes save only while you're online on this device.";

const accepted = new Map<string, { readonly rev: number; readonly raw: string }>();
const saving = new Map<string, Promise<unknown>>();
/** How many edits to a note are on their way to the record. Only sensitive notes save this way. */
const sending = new Map<string, number>();
export const savingOnline = (noteId: string) => (sending.get(noteId) ?? 0) > 0;
const count = (noteId: string, by: 1 | -1) => {
  sending.set(noteId, (sending.get(noteId) ?? 0) + by);
  changed();
};

/** A browser finishes a small request after its page has closed. It refuses a large one, which then waits as usual. */
const KEEPALIVE_CHARS = 20_000;

const latest = (noteId: string) => {
  const remote = client?.state.remote.get(noteId);
  const mine = accepted.get(noteId);
  return mine && (!remote || mine.rev > remote.rev) ? mine : remote;
};

export const saveOnline: SaveOnline = (noteId, edit, from) => post(noteId, edit, from);

export type Reviewed = Saved | { readonly error: string; readonly ended: true };

export const saveReviewed = (
  noteId: string,
  edit: (raw: string) => string,
  review: string,
  from: { readonly rev: number; readonly raw: string },
): Promise<Reviewed> => post(noteId, edit, from, review);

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
      keepalive: raw.length < KEEPALIVE_CHARS,
      body: JSON.stringify({
        raw,
        baseRev: base.rev,
        ...(review !== undefined && { review }),
        ...(approvalId !== undefined && { approvalId }),
      }),
    }).catch(() => undefined);
    if (!res) return { error: "You're offline, so this edit wasn't saved." };
    const answer = await decodeResponse(res, revOf);
    if (answer.kind === "ok") {
      const saved = { rev: answer.value, raw };
      accepted.set(noteId, saved);
      return saved;
    }
    const error = errorOf(answer, "This edit wasn't saved.");
    if (review !== undefined && "needsApproval" in answer) return { error, ended: true };
    if ("planHash" in answer)
      return {
        error,
        approval: {
          planHash: answer.planHash,
          items: answer.items,
          resend: (id: string) => post(noteId, () => raw, base, undefined, id),
        },
      };
    return { error };
  };
  count(noteId, 1);
  const next = (saving.get(noteId) ?? Promise.resolve()).then(run).finally(() => count(noteId, -1));
  saving.set(noteId, next);
  return next;
}

let soon: ReturnType<typeof setTimeout> | undefined;
/** Forty files arriving say so forty times. The lists are read once they pause for a moment. */
const refreshSoon = () => {
  soon ??= setTimeout(() => {
    soon = undefined;
    void refresh();
  }, 200);
};

const ARRIVES_MS = 4_000;

/** Settles once a note the server just made is in this tab, or when waiting longer would help nobody. */
export function arrival(noteId: string): Promise<void> {
  const here = client;
  if (!here || here.state.remote.has(noteId)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, ARRIVES_MS);
    const stop = here.subscribe(() => here.state.remote.has(noteId) && done());
  });
}

export async function refresh() {
  const asked = ++refreshAsked;
  const next = await Promise.all([
    api("/api/schema").then((res) => decodeResponse(res, manifestOf)),
    api("/api/files").then((res) => decodeResponse(res, filesListOf)),
  ]).catch(() => undefined);
  if (stopped || asked !== refreshAsked) return;
  refreshFailed = !next;
  if (!next) return;
  const [schema, list] = next;
  if (schema.kind === "ok") {
    manifest = schema.value.manifest;
    schemaLoaded = true;
  }
  if (list.kind === "ok") {
    files = list.value;
    filesLoaded = true;
    knows(files);
  }
  changed();
}

let waitingChanged: (() => void) | undefined;
/** The record says what waits for the person changed. Its proposals load here, and what needs a passkey in approve.ts. */
export const onWaiting = (listener: () => void) => {
  waitingChanged = listener;
};

export async function loadProposals() {
  const asked = ++proposalsAsked;
  const res = await api("/api/proposals").catch(() => undefined);
  const answer = res && (await decodeResponse(res, proposalsListOf));
  if (stopped || asked !== proposalsAsked) return;
  proposals = answer?.kind === "ok" ? answer.value : null;
  changed();
}

export const api = async (path: string, init: RequestInit = {}) => {
  await fresh();
  const headers = new Headers(init.headers);
  if (person !== undefined) headers.set("x-kipi-user", person);
  return timed(path, init.method ?? "GET", () =>
    fetch(path, { ...init, headers, credentials: "same-origin" }),
  );
};

let closing = false;
/**
 * Lets go of this record before the browser opens another one or signs out, so nothing on the page is saved to the
 * wrong one and its copy here can be deleted. The page is on its way elsewhere, so it says nothing meanwhile.
 */
export async function letGo() {
  closing = true;
  await stop();
}

async function stop() {
  stopped = true;
  const open = socket;
  socket = undefined;
  open?.close();
  if (closing) {
    await release?.();
    release = undefined;
    return;
  }
  client = undefined;
  accepted.clear();
  forgetPicked();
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

/** Goes where the other tabs went. Its copy closes first, so nothing here is saved to either record on the way. */
async function follow() {
  await letGo();
  location.replace("/");
}

export async function start() {
  if (started) return;
  started = true;
  try {
    const channel = new BroadcastChannel(SIGN_OUT_CHANNEL);
    channel.addEventListener("message", (event) => {
      if (closing) return;
      if (event.data === "signed-out") void stop();
      // Signed out of this one alone: another account is open now, and this tab goes to it.
      else if (event.data === `signed-out ${person}`) void follow();
    });
  } catch {}
  // Someone else's record was opened from another tab: this one still shows, and would still save to, the one before.
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key === LAST_USER && newValue !== null && person !== undefined && newValue !== person && !closing)
      void follow();
  });
  const last = remembered();
  if (last) {
    person = last;
    belongsTo(last);
    await openStore(last);
  }
  let user: string | undefined;
  try {
    const res = await api("/api/session");
    if (res.status === 401) {
      await release?.();
      client = undefined;
      return setStatus("signed-out");
    }
    user = stringField("user")(await res.json());
  } catch {
    return setStatus(client ? "offline" : "signed-out");
  }
  if (stopped) return;
  if (!user) return setStatus("signed-out");
  watch();
  person = user;
  belongsTo(user);
  if (user !== last) {
    try {
      localStorage.setItem(LAST_USER, user);
    } catch {}
    await openStore(user);
  }
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- Sign-out can stop the record while openStore awaits storage.
  if (stopped) return;
  connect();
  // What waits comes with the record rather than after it, so the page is drawn once.
  void loadProposals();
  // A socket can sit open for a while after the network goes; offline is offline now (sensitive notes go read-only).
  subscribeOnline(() => {
    if (stopped) return;
    if (isOnline()) return connect();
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

/** Goes up with every change to the record. For work too slow to repeat on each render. */
export const useRecordVersion = () =>
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );

export function useRecord() {
  useRecordVersion();
  return { status, client, manifest, files, filesLoaded, schemaLoaded, proposals };
}

/** What was worked out of a tab's notes. Pages ask for it on every draw, and reading YAML costs more than drawing. */
interface Read {
  readonly fields: Map<string, { readonly raw: string; readonly data: Fields | undefined }>;
  /** Each note's id by the key of its path, until a note changes. */
  ids: ReadonlyMap<string, string> | undefined;
}
const reads = new WeakMap<SyncClient, Read>();

function readOf(sync: SyncClient): Read {
  const known = reads.get(sync);
  if (known) return known;
  const read: Read = { fields: new Map(), ids: undefined };
  reads.set(sync, read);
  sync.subscribe((changed) => {
    read.ids = undefined;
    for (const id of changed) if (!sync.state.remote.has(id)) read.fields.delete(id);
  });
  return read;
}

/** The fields of a note whose text is `raw`, read once for each text. Undefined when they can't be read. */
export function fieldsIn(sync: SyncClient, noteId: string, raw: string): Fields | undefined {
  const { fields } = readOf(sync);
  const known = fields.get(noteId);
  if (known?.raw === raw) return known.data;
  let data: Fields | undefined;
  try {
    data = parseNote(raw).data;
  } catch {}
  fields.set(noteId, { raw, data });
  return data;
}

function idsByPath(sync: SyncClient): ReadonlyMap<string, string> {
  const read = readOf(sync);
  if (read.ids) return read.ids;
  const ids = new Map<string, string>();
  for (const [id, note] of sync.state.remote) {
    const key = pathKey(note.path);
    if (!ids.has(key)) ids.set(key, id);
  }
  read.ids = ids;
  return ids;
}

const uploadsByPath = new WeakMap<ReadonlyArray<FileItem>, ReadonlyMap<string, FileItem>>();

function byPath(uploads: ReadonlyArray<FileItem>): ReadonlyMap<string, FileItem> {
  const known = uploadsByPath.get(uploads);
  if (known) return known;
  const found = new Map<string, FileItem>();
  for (const file of uploads) {
    const key = file.path === null ? undefined : pathKey(file.path);
    if (key !== undefined && !found.has(key)) found.set(key, file);
  }
  uploadsByPath.set(uploads, found);
  return found;
}

export function fileOf(uploads: ReadonlyArray<FileItem>, path: string, file: unknown): FileItem | undefined {
  if (typeof file !== "string") return undefined;
  let key: string;
  try {
    key = pathKey(resolveFile(path, file));
  } catch (error) {
    if (error instanceof PathError) return undefined;
    throw error;
  }
  return byPath(uploads).get(key);
}

/** The upload a note is about, if it's about one. */
export function fileOfNote(
  sync: SyncClient,
  uploads: ReadonlyArray<FileItem>,
  noteId: string,
): FileItem | undefined {
  const note = sync.state.remote.get(noteId);
  return note && fileOf(uploads, note.path, fieldsIn(sync, noteId, note.raw)?.["file"]);
}

export function sidecarsOf(
  sync: SyncClient | undefined,
  path: string | null,
): Array<{ id: string; path: string }> {
  if (!sync || path === null) return [];
  const key = pathKey(path);
  const sidecars: Array<{ id: string; path: string }> = [];
  for (const [id, note] of sync.state.remote) {
    const file = fieldsIn(sync, id, note.raw)?.["file"];
    if (typeof file !== "string") continue;
    try {
      if (pathKey(resolveFile(note.path, file)) === key) sidecars.push({ id, path: note.path });
    } catch (error) {
      if (!(error instanceof PathError)) throw error;
    }
  }
  return sidecars.toSorted((a, b) => a.path.localeCompare(b.path));
}

export function afterNoteChange(sync: SyncClient, id: string, kind: "delete" | "restore", done: () => void) {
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
  const answer = await decodeResponse(response, deletedListOf);
  if (answer.kind !== "ok") throw new Error("Recently deleted notes couldn't be loaded.");
  return answer.value;
}

export function notesOf(sync: SyncClient | undefined, onlyType?: string): Array<NoteView> {
  if (!sync) return [];
  const notes: Array<NoteView> = [];
  for (const [id, remote] of sync.state.remote) {
    const raw = sync.working(id);
    if (raw === undefined) continue;
    const data = fieldsIn(sync, id, raw);
    const type = data?.["type"];
    if (type === "Question" || (onlyType !== undefined && type !== onlyType)) continue;
    notes.push({ id, path: remote.path, raw, class: remote.class, data });
  }
  return notes.toSorted((a, b) => inPathOrder(a.path, b.path));
}

/** The note a relation written in another note points at, by path or by id. */
export function resolveNote(sync: SyncClient, noteId: string, target: string) {
  const notes = sync.state.remote;
  if (isUlid(target)) return target;
  const from = notes.get(noteId);
  if (!from) return;
  return noteAt(sync, from.path, target);
}

/** The note at a path written in the text or the fields of the one at `from`. */
export function noteAt(sync: SyncClient, from: string, target: string) {
  try {
    return idsByPath(sync).get(pathKey(resolveRelation(from, target)));
  } catch {
    return;
  }
}
