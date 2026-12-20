import type { Remote } from "./client.ts";
import { fromSaved } from "./store.ts";
import type { Saved, Store } from "./store.ts";

const opened = (request: IDBOpenDBRequest) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

const committed = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.addEventListener("complete", () => resolve());
    tx.addEventListener("abort", () => reject(tx.error ?? new Error("IndexedDB write aborted.")));
  });

export function indexedDbStore(name: string): Store & { readonly close: () => Promise<void> } {
  const opening = indexedDB.open(name, 1);
  opening.addEventListener("upgradeneeded", () => {
    opening.result.createObjectStore("client");
    opening.result.createObjectStore("remote");
  });
  const db = opened(opening);
  return {
    async load() {
      const tx = (await db).transaction(["client", "remote"], "readonly");
      const saved = tx.objectStore("client").get("saved");
      const ids = tx.objectStore("remote").getAllKeys();
      const notes = tx.objectStore("remote").getAll();
      await committed(tx);
      const value: Saved | undefined = saved.result;
      if (!value) return undefined;
      const remote: Array<Remote> = notes.result;
      return fromSaved(
        value,
        remote.map((note, i) => [String(ids.result[i]), note]),
      );
    },
    async write({ saved, clear, remote }) {
      const tx = (await db).transaction(["client", "remote"], "readwrite", { durability: "strict" });
      tx.objectStore("client").put(saved, "saved");
      const notes = tx.objectStore("remote");
      if (clear) notes.clear();
      for (const [noteId, note] of remote) {
        if (note) notes.put(note, noteId);
        else notes.delete(noteId);
      }
      await committed(tx);
    },
    async close() {
      (await db).close();
    },
  };
}

export async function openTabStore(
  prefix: string,
  locks: LockManager = navigator.locks,
): Promise<{ readonly store: Store; readonly release: () => Promise<void> }> {
  for (let slot = 0; ; slot++) {
    const name = `${prefix}:${slot}`;
    const unlock = await hold(locks, name);
    if (!unlock) continue;
    const store = indexedDbStore(name);
    // Closing the tab's connection first, so a sign-out deleting the database isn't blocked by it.
    const release = async () => {
      await store.close();
      await unlock();
    };
    return { store, release };
  }
}

function hold(locks: LockManager, name: string): Promise<(() => Promise<void>) | undefined> {
  return new Promise((resolve, reject) => {
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const request = locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(undefined);
      resolve(async () => {
        release();
        await request;
      });
      return released;
    });
    request.catch(reject);
  });
}
