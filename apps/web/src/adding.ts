import { useSyncExternalStore } from "react";

import { decodeResponse, errorOf, uploadedOf } from "./decode.ts";
import { fresh } from "./auth.ts";
import { timed } from "./usage.ts";

/** The record refuses anything larger (MAX_UPLOAD_BYTES in packages/base/src/vault.ts), so it's said before sending. */
export const MAX_BYTES = 25 * 1024 * 1024;
const AT_ONCE = 3;
const TRIES = 3;
const AGAIN_MS = 4_000;
/** As long as a passkey check opens private files for: what someone just picked from their own device needs none. */
const KEPT_MS = 10 * 60_000;

export type State =
  | { readonly kind: "waiting" }
  | { readonly kind: "sending"; readonly part: number }
  /** `again` when the record already held these exact bytes. */
  | { readonly kind: "added"; readonly sha256: string; readonly noteId?: string; readonly again: boolean }
  | { readonly kind: "failed"; readonly why: string; readonly retry: boolean };

export interface Adding {
  readonly id: number;
  readonly file: File;
  /** Who was signed in when it was picked. It goes in their record or in none. */
  readonly who: string | undefined;
  readonly state: State;
}

export type Sent =
  | { readonly kind: "added"; readonly sha256: string; readonly noteId?: string }
  | { readonly kind: "refused"; readonly why: string }
  /** Nothing answered. The file goes back in line. */
  | { readonly kind: "unreachable" };

export interface Adder {
  readonly list: () => ReadonlyArray<Adding>;
  readonly paused: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
  /** Resolves once every one of these files is added or has failed. */
  readonly add: (files: ReadonlyArray<File>) => Promise<ReadonlyArray<Adding>>;
  readonly retry: (ids: ReadonlyArray<number>) => void;
  readonly dismiss: (ids: ReadonlyArray<number>) => void;
  readonly resume: () => void;
  /** It is known now whose record is open, so what was added before that can go. */
  readonly opened: () => void;
  /** Signing out: nothing more is sent, what's on its way is cut off, and nothing is remembered. */
  readonly stop: () => void;
}

const settled = ({ state }: Adding) => state.kind === "added" || state.kind === "failed";
export const underway = (list: ReadonlyArray<Adding>) => list.some((item) => !settled(item));

function refusedAtOnce(file: File): string | undefined {
  if (file.size === 0) return "It's empty.";
  if (file.size > MAX_BYTES)
    return `It's ${Math.ceil(file.size / 1024 / 1024)} MB. Files can be up to 25 MB.`;
  return undefined;
}

export function adder({
  send,
  has,
  online,
  who = () => "whoever is here",
  later = (run) => void setTimeout(run, AGAIN_MS),
}: {
  readonly send: (
    file: File,
    progress: (part: number) => void,
    signal: AbortSignal,
    who: string | undefined,
  ) => Promise<Sent>;
  /** Whether the record already held a file before this one was sent. */
  readonly has: (sha256: string) => boolean;
  readonly online: () => boolean;
  /** Whose record is open now, or nobody's until that is known. Nothing is sent before it is. */
  readonly who?: () => string | undefined;
  readonly later?: (run: () => void) => void;
}): Adder {
  let list: ReadonlyArray<Adding> = [];
  let next = 1;
  let paused = false;
  const stopped = new AbortController();
  const tries = new Map<number, number>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const set = (id: number, state: State) => {
    list = list.map((item) => (item.id === id ? { ...item, state } : item));
    changed();
  };

  async function run(item: Adding) {
    const { id, file } = item;
    // Added as the page opened, before Kipi knew whose it was: it's for whoever that turned out to be.
    const whose = item.who ?? who();
    if (whose !== who()) {
      set(id, { kind: "failed", why: "Someone else signed in, so it wasn't sent.", retry: false });
      return pump();
    }
    list = list.map((one) => (one.id === id ? { ...one, who: whose } : one));
    set(id, { kind: "sending", part: 0 });
    const sent = await send(file, (part) => set(id, { kind: "sending", part }), stopped.signal, whose);
    if (stopped.signal.aborted) return;
    if (sent.kind === "added") {
      const again =
        has(sent.sha256) || list.some(({ state }) => state.kind === "added" && state.sha256 === sent.sha256);
      set(id, { ...sent, again });
    } else if (sent.kind === "refused") set(id, { kind: "failed", why: sent.why, retry: true });
    else {
      const tried = (tries.get(id) ?? 0) + (online() ? 1 : 0);
      tries.set(id, tried);
      if (tried >= TRIES) set(id, { kind: "failed", why: "Kipi couldn't be reached.", retry: true });
      else {
        set(id, { kind: "waiting" });
        if (!paused) {
          paused = true;
          changed();
          // Offline, the browser says when to go on. Online with no answer, it's tried again shortly.
          if (online()) later(resume);
        }
      }
    }
    pump();
  }

  function pump() {
    if (paused || stopped.signal.aborted || who() === undefined) return;
    let room = AT_ONCE - list.filter(({ state }) => state.kind === "sending").length;
    for (const item of list) {
      if (room <= 0) return;
      if (item.state.kind !== "waiting") continue;
      room--;
      void run(item);
    }
  }

  function resume() {
    if (!paused) return;
    paused = false;
    changed();
    pump();
  }

  return {
    list: () => list,
    paused: () => paused,
    opened: pump,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add: async (files) => {
      if (stopped.signal.aborted) return [];
      const added = files.map((file): Adding => {
        const why = refusedAtOnce(file);
        return {
          id: next++,
          file,
          who: who(),
          state: why ? { kind: "failed", why, retry: false } : { kind: "waiting" },
        };
      });
      const ids = new Set(added.map(({ id }) => id));
      list = [...added, ...list];
      changed();
      pump();
      return new Promise((resolve) => {
        const look = () => {
          const mine = list.filter(({ id }) => ids.has(id));
          if (underway(mine)) return;
          listeners.delete(look);
          resolve(mine);
        };
        listeners.add(look);
        look();
      });
    },
    retry: (ids) => {
      for (const id of ids) {
        tries.delete(id);
        if (list.some((item) => item.id === id && item.state.kind === "failed" && item.state.retry))
          set(id, { kind: "waiting" });
      }
      pump();
    },
    dismiss: (ids) => {
      list = list.filter((item) => !ids.includes(item.id) || !settled(item));
      changed();
    },
    resume,
    stop: () => {
      stopped.abort();
      list = [];
      changed();
    },
  };
}

/** What browsers leave blank: most systems don't know these by name. */
const TYPES: Readonly<Record<string, string>> = {
  heic: "image/heic",
  heif: "image/heif",
  md: "text/markdown",
  yaml: "application/yaml",
  yml: "application/yaml",
};
export const typeOf = (file: File) =>
  file.type || TYPES[file.name.split(".").at(-1)?.toLowerCase() ?? ""] || "application/octet-stream";

/** Sends one file and says how much of it has gone, which `fetch` can't. */
async function upload(
  file: File,
  progress: (part: number) => void,
  signal: AbortSignal,
  who: string | undefined,
): Promise<Sent> {
  await fresh();
  const res = await timed(
    "/api/files",
    "POST",
    () =>
      new Promise<Response>((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open("POST", "/api/files");
        request.setRequestHeader("content-type", typeOf(file));
        request.setRequestHeader("x-file-name", encodeURIComponent(file.name));
        // The server refuses it when someone else is signed in by the time it arrives (apps/worker/src/site.ts).
        if (who !== undefined) request.setRequestHeader("x-kipi-user", who);
        request.upload.addEventListener("progress", ({ loaded, total }) =>
          progress(total ? loaded / total : 0),
        );
        request.addEventListener("load", () =>
          resolve(new Response(request.responseText, { status: request.status })),
        );
        const lost = () => reject(new TypeError("The request didn't arrive."));
        request.addEventListener("error", lost);
        request.addEventListener("abort", lost);
        signal.addEventListener("abort", () => request.abort(), { once: true });
        if (signal.aborted) lost();
        else request.send(file);
      }),
  ).catch(() => undefined);
  if (!res || signal.aborted) return { kind: "unreachable" };
  const answer = await decodeResponse(res, uploadedOf);
  if (answer.kind === "ok") {
    const { file: kept, sidecar } = answer.value;
    keep(kept.sha256, file);
    return { kind: "added", sha256: kept.sha256, ...(sidecar !== undefined && { noteId: sidecar }) };
  }
  if (res.status === 401) return { kind: "refused", why: "You're signed out. Sign in, then try again." };
  return { kind: "refused", why: errorOf(answer, "The upload failed.") };
}

let owner: string | undefined;
/** Whose record this tab has open (record.ts). Another tab can sign someone else in, so the shared session won't do. */
export const belongsTo = (user: string) => {
  owner = user;
  adding.opened();
};

const local = new Map<string, { readonly file: File; url?: string }>();
function keep(sha256: string, file: File) {
  if (local.has(sha256)) return;
  const kept: { readonly file: File; url?: string } = { file };
  local.set(sha256, kept);
  setTimeout(() => {
    local.delete(sha256);
    if (kept.url) URL.revokeObjectURL(kept.url);
  }, KEPT_MS);
}
/** The person signed out of this browser: their files leave this tab with them. */
export function forgetPicked() {
  adding.stop();
  for (const { url } of local.values()) if (url) URL.revokeObjectURL(url);
  local.clear();
  known.clear();
  landed.clear();
}
/** The very file someone picked a moment ago, still in this tab. */
export const justPicked = (sha256: string) => local.get(sha256)?.file;
/** Where this tab can open it: seeing their own file back needs no passkey. */
export function pickedUrl(sha256: string): string | undefined {
  const kept = local.get(sha256);
  if (kept) kept.url ??= URL.createObjectURL(kept.file);
  return kept?.url;
}

const known = new Set<string>();
const landed = new Set<string>();
/** Whether the record's own list has shown a file since it was added. From then on, only that list speaks for it. */
export const hasLanded = (sha256: string) => landed.has(sha256);
/** Called with each list of the record's files, so one added twice is told apart from a new one. */
export const knows = (files: ReadonlyArray<{ readonly sha256: string }>) => {
  for (const { sha256 } of files) landed.add(sha256);
  if (underway(adding.list())) return;
  known.clear();
  for (const { sha256 } of files) known.add(sha256);
};

export const adding: Adder = adder({
  send: upload,
  has: (sha256) => known.has(sha256),
  online: () => navigator.onLine,
  who: () => owner,
});

const none: ReadonlyArray<Adding> = [];
export const useAdding = () => useSyncExternalStore(adding.subscribe, adding.list, () => none);
export const usePaused = () => useSyncExternalStore(adding.subscribe, adding.paused, () => false);

/** Files a system leaves in every folder. Nobody means to add one. */
const LITTER = /^(?:\.|Thumbs\.db$|desktop\.ini$|~\$)/i;

interface Entry {
  readonly isFile: boolean;
  readonly name: string;
}
const isFileEntry = (entry: Entry): entry is FileSystemFileEntry => entry.isFile;
const isFolder = (entry: Entry): entry is FileSystemDirectoryEntry => !entry.isFile;

async function within(entry: FileSystemEntry): Promise<Array<File>> {
  if (LITTER.test(entry.name)) return [];
  if (isFileEntry(entry)) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file(resolve, reject);
    });
    return [file];
  }
  if (!isFolder(entry)) return [];
  const reader = entry.createReader();
  const found: Array<FileSystemEntry> = [];
  // A browser hands a folder over in parts, and an empty part is the end.
  for (;;) {
    const part = await new Promise<Array<FileSystemEntry>>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (part.length === 0) break;
    found.push(...part);
  }
  return (await Promise.all(found.map(within))).flat();
}

/** Every file in what was dropped, those inside its folders too. */
export async function filesIn(dropped: DataTransfer): Promise<Array<File>> {
  // The browser empties a drop as soon as its event is over, so everything is taken from it first.
  const entries = [...dropped.items].map((item) => item.webkitGetAsEntry());
  const plain = [...dropped.files];
  if (!entries.some((entry) => entry?.isDirectory)) return plain;
  const found = await Promise.all(entries.map((entry) => (entry ? within(entry) : [])));
  return found.flat();
}
