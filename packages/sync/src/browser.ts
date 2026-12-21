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

interface SyncStores {
  client: {
    get(key: "saved"): IDBRequest<Saved | undefined>;
    put(value: Saved, key: "saved"): IDBRequest<IDBValidKey>;
  };
  remote: Pick<IDBObjectStore, "getAllKeys" | "clear" | "delete"> & {
    getAll(): IDBRequest<Array<Remote>>;
    put(value: Remote, key: string): IDBRequest<IDBValidKey>;
  };
}

const stores = (tx: IDBTransaction): SyncStores => ({
  client: tx.objectStore("client"),
  remote: tx.objectStore("remote"),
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
      const { client, remote } = stores(tx);
      const saved = client.get("saved");
      const ids = remote.getAllKeys();
      const notes = remote.getAll();
      await committed(tx);
      if (!saved.result) return undefined;
      return fromSaved(
        saved.result,
        notes.result.map((note, i) => {
          const id = ids.result[i];
          if (typeof id !== "string") throw new Error("Expected a note id in the remote store.");
          return [id, note];
        }),
      );
    },
    async write({ saved, clear, remote }) {
      const tx = (await db).transaction(["client", "remote"], "readwrite", { durability: "strict" });
      const { client, remote: notes } = stores(tx);
      client.put(saved, "saved");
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
