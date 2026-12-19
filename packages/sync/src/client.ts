import { merge } from "@brainiac/core";
import type { Change, ClientMessage, NoteState, PlanItem, Result, ServerMessage } from "@brainiac/core";

import { toSaved } from "./store.ts";
import type { Store, Write } from "./store.ts";

/** The last server-acknowledged version of a note. */
export interface Remote {
  readonly rev: number;
  readonly path: string;
  readonly raw: string;
  readonly class: "normal" | "sensitive";
}

/** A local change not yet answered, in order. Its base is the text it was made on, for the three-way merge. */
export interface Pending {
  readonly clientSeq: number;
  readonly changeId: string;
  readonly noteId: string;
  readonly baseRev: number;
  readonly change: Change;
  /** The person's approval of this change's plan, for a change resent after a `needsApproval` result. */
  readonly approvalId?: string;
}

/**
 * A saved local change the record kept out (conflict, invalid), with the reason. A refused one clears when an
 * edit made on its text lands (the person fixed it); a conflict clears once the record moves past `rev`
 * (someone picked a side, or changed the note again).
 */
export interface Blocked {
  readonly change: Change;
  readonly reason: string;
  readonly proposalId?: string;
  /** The note's revision when the record kept this edit out as a conflict. */
  readonly rev?: number;
  /** The plan the person signs to let this edit through (a verified value changed), and its hash. */
  readonly needsApproval?: { readonly planHash: string; readonly items: ReadonlyArray<PlanItem> };
  readonly restoreFailure?: Result["restoreFailure"];
}

/** Everything a client must keep across restarts, kept in a `Store`. */
export interface State {
  clientId: string;
  lastAssigned: number;
  ackedUpTo: number;
  cursor: number | null;
  readonly remote: Map<string, Remote>;
  pending: Array<Pending>;
  /** Per note, oldest first: a second refused edit never replaces the first. */
  readonly blocked: Map<string, Array<Blocked>>;
  /** Results received beyond `ackedUpTo` (they can arrive after a gap is refilled). */
  readonly answered: Set<number>;
}

export const emptyState = (clientId: string): State => ({
  clientId,
  lastAssigned: 0,
  ackedUpTo: 0,
  cursor: null,
  remote: new Map(),
  pending: [],
  blocked: new Map(),
  answered: new Set(),
});

export interface Options {
  readonly send: (message: ClientMessage) => void;
  /** A fresh client id, for repairing after a reset. */
  readonly newClientId: () => string;
  readonly schemaVersion: number;
  readonly appVersion: string;
  /**
   * Where the state is kept across restarts; without one it lives only in memory. Each change is written as
   * soon as it is made, without holding back the send: a send that outruns a write lost in a crash makes the
   * record's counters run ahead of the stored ones, and the next `welcome` repairs (see `receive`).
   */
  readonly store?: Store;
  /** Tracked files and displaced history may outlive the remote layer across a crash. */
  readonly cachedIds?: () => ReadonlyArray<string>;
  /**
   * The person chose "keep sensitive notes on this device" for a device they marked as theirs (contract §5).
   * Otherwise sensitive notes are never written to the store, and a restart takes a snapshot to get them
   * back. Pending and blocked edits to them are still written, since they are the person's unsent work.
   * shortcut: every restart with sensitive notes re-downloads the record; load them on demand instead once
   * the record serves single notes on demand (`get`, #17).
   */
  readonly keepSensitive?: boolean;
}

/**
 * One client of the sync protocol: a tab, a phone or the daemon. It keeps the remote and pending layers,
 * sends its changes strictly in `clientSeq` order, acknowledges results implicitly on every message, and
 * repairs under a new id when the record resets it. Rejected edits move to blocked; nothing is dropped.
 */
export class SyncClient {
  readonly state: State;
  readonly #options: Options;
  #welcomed = false;
  #attempt = 0;
  /** `highWater` reported by the latest `welcome`, and how far catch-up (`snapshot`/`changes`) has already reflected. */
  #welcomeWater = 0;
  #caughtUpWater = 0;
  /** Notes whose remote, pending or blocked layer changed since the last commit. */
  readonly #touched = new Set<string>();
  readonly #remoteChanged = new Set<string>();
  #dirty = false;
  /** The next write replaces every stored remote note. */
  #clear = false;
  #saved: Promise<void> = Promise.resolve();
  /** A write failed and no full rewrite has landed since: the store may lack remote notes. */
  #broken = false;
  readonly #listeners = new Set<(noteIds: ReadonlySet<string>) => void>();
  /**
   * Changes the record accepted whose new revision hasn't reached the remote layer yet: a result arrives just
   * before its push, and without these the view would fall back to the older text (or none, for a create) in
   * between. Each goes once the remote layer has its revision. Not stored: a restart catches up first.
   */
  #landed: Array<Pending & { readonly rev: number }> = [];
  /**
   * Notes the record withholds from this client's principal. Not stored: while there are any, the stored cursor
   * is null, so a restart takes a snapshot, which names them again.
   */
  readonly #withheld = new Set<string>();
  #selected = false;

  constructor(state: State, options: Options) {
    this.state = state;
    this.#options = options;
    // Kept by an earlier run that had "keep sensitive notes" on: turning it off takes them off the device.
    if (!options.keepSensitive && [...state.remote.values()].some((note) => note.class === "sensitive")) {
      this.#clear = this.#dirty = true;
      this.#commit();
    }
  }

  /** The client kept in `store`, or a new one if it holds nothing yet. */
  static async open(options: Options & { readonly store: Store }): Promise<SyncClient> {
    const state = (await options.store.load()) ?? emptyState(options.newClientId());
    return new SyncClient(state, options);
  }

  /**
   * The text a person sees (remote + pending); undefined if gone. Each pending edit, in order, is merged over
   * the text so far from its own base, the way the record will merge it, with the edit kept where both sides
   * changed the same thing: the record then keeps it as a conflict, so it is never hidden here.
   */
  working(noteId: string): string | undefined {
    let text = this.state.remote.get(noteId)?.raw;
    for (const { noteId: id, change } of [...this.#landed, ...this.state.pending]) {
      if (id !== noteId || change.kind === "move" || change.kind === "restore") continue;
      if (change.kind === "delete") text = undefined;
      else if (change.kind === "create" || text === undefined) text = change.raw;
      else {
        try {
          text = merge(change.base, text, change.raw).raw;
        } catch {
          text = change.raw; // unreadable front-matter: shown as written; the record will say why it refuses it
        }
      }
    }
    return text;
  }

  /** The record withholds this note from this client (it turned sensitive, say): no copy of it may stay. */
  withheld(noteId: string): boolean {
    return this.#withheld.has(noteId);
  }

  /** Calls `listener` with the notes that changed after every change to the state, local or remote. */
  subscribe(listener: (noteIds: ReadonlySet<string>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Writes the whole state to the store again, as for a new store that must start with all of it. */
  saveAll(): void {
    this.#clear = this.#dirty = true;
    this.#commit();
  }

  /** Settles once every change so far is in the store; rejects if the latest write failed. */
  saved(): Promise<void> {
    return this.#saved;
  }

  connect(): void {
    this.#welcomed = false;
    this.#welcomeWater = 0;
    this.#caughtUpWater = 0;
    const { clientId, cursor, lastAssigned, ackedUpTo } = this.state;
    this.#options.send({
      type: "hello",
      clientId,
      cursor,
      lastAssigned,
      ackedUpTo,
      schemaVersion: this.#options.schemaVersion,
      appVersion: this.#options.appVersion,
      supportsSelection: true,
      attempt: ++this.#attempt,
    });
  }

  disconnect(): void {
    this.#welcomed = false;
  }

  create(noteId: string, path: string, raw: string, cls: Remote["class"]): void {
    this.#queue(noteId, { kind: "create", path, raw, class: cls });
    this.#commit();
  }

  /**
   * Queues `raw` as an edit of the note. `base` is the text it was made on: by default what the person sees,
   * but a save found on disk was made on the file's earlier text, and the record merges from the base.
   */
  edit(noteId: string, raw: string, base = this.working(noteId)): void {
    if (base === undefined) throw new Error(`No note ${noteId} to edit.`);
    this.#queue(noteId, { kind: "put", raw, base });
    this.#commit();
  }

  /** Queues a delete against the displayed text, or its revision when the device must not keep that text. */
  delete(noteId: string, base: string | number | undefined = this.working(noteId)): void {
    if (base === undefined) throw new Error(`No note ${noteId} to delete.`);
    this.#queue(noteId, { kind: "delete", base });
    this.#commit();
  }

  /** Restores the exact tombstone the person saw, using text the record still holds. */
  restore(noteId: string, rev: number, rename?: number): void {
    this.#queue(noteId, { kind: "restore", rev, ...(rename !== undefined && { rename }) });
    this.#commit();
  }

  /** Queues a move of the note to `path` (its file renamed on disk); the record rewrites every link to it. */
  move(noteId: string, path: string): void {
    this.#queue(noteId, { kind: "move", path });
    this.#commit();
  }

  /**
   * The person approved the plan `planHash` of a blocked edit to the note: the edit goes again, citing
   * `approvalId`, under a new `clientSeq` and a new `changeId`, since the record answers a `changeId` it has
   * seen with the answer it gave. False if no blocked edit has that plan.
   */
  approved(noteId: string, planHash: string, approvalId: string): boolean {
    const blocked = this.state.blocked.get(noteId)?.find((b) => b.needsApproval?.planHash === planHash);
    if (!blocked) return false;
    this.#unblock(noteId, (b) => b === blocked);
    this.#queue(noteId, blocked.change, { approvalId });
    this.#commit();
    return true;
  }

  /** Forgets the note's blocked edits: the person keeps the record's version, or picked in the proposal. */
  dismiss(noteId: string): void {
    if (!this.state.blocked.delete(noteId)) return;
    this.#touch(noteId);
    this.#commit();
  }

  #touch(noteId: string): void {
    this.#touched.add(noteId);
    this.#dirty = true;
  }

  /**
   * Writes what changed to the store, then tells the listeners. The write starts now, not after the one
   * before it, so an edit is on its way to disk before a closing tab can stop it (both stores keep order).
   */
  #commit(onSync?: () => void): void {
    if (!this.#dirty && !onSync) return;
    this.#dirty = false;
    const { store } = this.#options;
    if (store) {
      const write = this.#write();
      const done = store.write(write, onSync);
      this.#saved = done;
      const settle = (failed: boolean) => {
        if (failed) this.#broken = this.#clear = this.#dirty = true;
        else if (write.clear) this.#broken = false;
        // Only the latest write repairs, with one full rewrite; if that fails too, the next change tries again,
        // so a full disk is never retried in a loop. Writes finish in order, so earlier failures are known here.
        if (this.#broken && this.#saved === done && !write.clear) this.#commit();
      };
      done.then(
        () => settle(false),
        () => settle(true),
      );
    }
    if (this.#touched.size === 0) return;
    const touched = new Set(this.#touched);
    this.#touched.clear();
    for (const listener of this.#listeners) listener(touched);
  }

  /** The write for what changed since the last one. */
  #write(): Write {
    const { remote } = this.state;
    const clear = this.#clear;
    const kept = (note: Remote | undefined) =>
      note && (note.class === "normal" || this.#options.keepSensitive) ? note : null;
    const saved = toSaved(this.state);
    // A revision-only change can still be approved from another tab after a restart. Its plan belongs in
    // the record, not on the device: the items can contain sensitive paths or values.
    const blocked = this.#options.keepSensitive
      ? saved.blocked
      : saved.blocked.flatMap(([id, list]) => {
          const safe = list.flatMap((entry) => {
            const { change, needsApproval } = entry;
            if (change.kind !== "restore" && !(change.kind === "delete" && typeof change.base === "number"))
              return [entry];
            return needsApproval
              ? [
                  {
                    change,
                    reason: "Approval is needed.",
                    needsApproval: { planHash: needsApproval.planHash, items: [] },
                  },
                ]
              : [];
          });
          return safe.length ? [[id, safe] as const] : [];
        });
    const withheld = this.#withheld.size > 0 || [...remote.values()].some((note) => !kept(note));
    const write = {
      // Without its sensitive or withheld notes the stored remote layer is incomplete, so a restart starts
      // over, and the snapshot it gets names every note to keep off the device again.
      saved: { ...saved, blocked, cursor: withheld ? null : saved.cursor },
      clear,
      remote: [...(clear ? remote.keys() : this.#remoteChanged)].map(
        (id) => [id, kept(remote.get(id))] as const,
      ),
    };
    this.#clear = false;
    this.#remoteChanged.clear();
    return write;
  }

  #queue(
    noteId: string,
    change: Change,
    { changeId = crypto.randomUUID(), approvalId }: { changeId?: string; approvalId?: string } = {},
  ): void {
    const pending: Pending = {
      clientSeq: ++this.state.lastAssigned,
      changeId,
      noteId,
      baseRev: this.state.remote.get(noteId)?.rev ?? 0,
      change,
      ...(approvalId !== undefined && { approvalId }),
    };
    this.state.pending.push(pending);
    this.#touch(noteId);
    if (this.#welcomed) this.#send(pending);
  }

  #send(pending: Pending): void {
    this.#options.send({
      type: "mutate",
      clientId: this.state.clientId,
      ackedUpTo: this.state.ackedUpTo,
      ...pending,
    });
  }

  /** Sends every pending change after `highWater`, in order. */
  #resend(highWater: number): void {
    for (const pending of this.state.pending) if (pending.clientSeq > highWater) this.#send(pending);
  }

  /** Keep unsent work, without an excluded note's old text, errors or multi-note approval plan. */
  #trimBlocked(): void {
    const { blocked, remote } = this.state;
    for (const [id, entries] of blocked) {
      const excluded = !remote.has(id);
      const stale = (entry: Blocked) =>
        excluded ||
        entry.restoreFailure !== undefined ||
        entry.needsApproval?.items.some((item) => !remote.has(item.noteId));
      if (!entries.some(stale)) continue;
      blocked.set(
        id,
        entries.map((entry) => {
          if (!stale(entry)) return entry;
          const { change, needsApproval } = entry;
          // Creates and restores awaiting approval have no live row. Only the hash is needed
          // to resume, and the record rechecks every item before announcing a signature.
          if (needsApproval && (change.kind === "create" || change.kind === "restore"))
            return {
              change,
              reason: "Approval is needed.",
              needsApproval: { planHash: needsApproval.planHash, items: [] },
            };
          return {
            change: excluded && "base" in change ? { ...change, base: "" } : change,
            reason: "Access changed. Review this edit.",
          };
        }),
      );
      this.#touch(id);
    }
  }

  #take(items: ReadonlyArray<NoteState>): void {
    for (const item of items) {
      this.#touch(item.noteId);
      this.#remoteChanged.add(item.noteId);
      this.#landed = this.#landed.filter(
        (l) => l.noteId !== item.noteId || (!item.deleted && l.rev > item.rev),
      );
      if (item.deleted && item.withheld) this.#withheld.add(item.noteId);
      else this.#withheld.delete(item.noteId);
      if (item.deleted) {
        this.state.remote.delete(item.noteId);
        // Once the record has deleted the note, a blocked delete for it is resolved.
        this.#unblock(item.noteId, (b) => b.change.kind === "delete");
      } else {
        const rev = item.rev;
        this.#unblock(item.noteId, (b) => b.rev !== undefined && b.rev < rev);
        this.state.remote.set(item.noteId, {
          rev: item.rev,
          path: item.path,
          raw: item.raw,
          class: item.class,
        });
      }
    }
  }

  /** Drops the landed changes `drop` picks; their notes' view changes, so listeners hear of them. */
  #dropLanded(drop: (landed: Pending & { readonly rev: number }) => boolean): void {
    for (const landed of this.#landed) if (drop(landed)) this.#touch(landed.noteId);
    this.#landed = this.#landed.filter((landed) => !drop(landed));
  }

  /** Drops the note's blocked edits that `drop` picks. */
  #unblock(noteId: string, drop: (blocked: Blocked) => boolean): void {
    const list = this.state.blocked.get(noteId);
    const kept = list?.filter((b) => !drop(b));
    if (!list || !kept || kept.length === list.length) return;
    if (kept.length > 0) this.state.blocked.set(noteId, kept);
    else this.state.blocked.delete(noteId);
    this.#touch(noteId);
  }

  /** Only an accepted snapshot or catch-up can publish the laptop's offline access. */
  receive(message: ServerMessage, onSync?: () => void): void {
    const received = this.#receive(message);
    this.#commit(received ? onSync : undefined);
  }

  #receive(message: ServerMessage): true | void {
    const { state } = this;
    if ("clientId" in message && message.clientId !== state.clientId) return; // meant for an id we left
    switch (message.type) {
      case "welcome":
        // The record has seen more from this id than this copy did: it is a restored backup or a copy.
        if (message.highWater > state.lastAssigned || message.ackedUpTo > state.ackedUpTo)
          return this.#repair();
        this.#welcomed = true;
        this.#welcomeWater = message.highWater;
        this.#resend(message.highWater);
        return;
      case "gap":
        this.#resend(message.highWater);
        return;
      case "snapshot":
        // Only the answer to this client's latest hello counts; an older one has been overtaken.
        if (message.attempt !== this.#attempt) return;
        // A selected snapshot cannot name unrelated notes. Only this device knows which copies to erase.
        this.#selected = !!message.selected;
        if (!message.selected) this.#withheld.clear();
        else if (this.#options.cachedIds) {
          // Giving a new local file an id displaces its original before the record ever sees it.
          const creating = new Set(
            state.pending.filter((p) => p.change.kind === "create").map((p) => p.noteId),
          );
          for (const id of this.#options.cachedIds()) {
            if (creating.has(id) || state.blocked.get(id)?.some((b) => b.change.kind === "create")) continue;
            this.#touch(id);
            this.#withheld.add(id);
          }
        }
        for (const noteId of state.remote.keys()) {
          this.#touch(noteId);
          if (message.selected) this.#withheld.add(noteId);
        }
        state.remote.clear();
        this.#dropLanded(() => true); // the snapshot is the record as a whole
        this.#caughtUpWater = Math.max(this.#caughtUpWater, this.#welcomeWater);
        this.#remoteChanged.clear();
        this.#clear = true;
        this.#dirty = true;
        this.#take(message.notes);
        if (this.#selected) this.#trimBlocked();
        state.cursor = message.seq;
        return true;
      case "changes":
        // A push that starts after our cursor means we missed one: catch up through hello.
        if (state.cursor === null || message.from > state.cursor) return this.connect();
        if (message.to < state.cursor) return;
        // Even a no-op catch-up (`to === cursor`) proves we have seen every change up to `welcome.highWater`.
        this.#caughtUpWater = Math.max(this.#caughtUpWater, this.#welcomeWater);
        if (message.to === state.cursor)
          return message.from === state.cursor && !message.items.length ? true : undefined;
        // The record pushes an applied change right after its result. A landed change whose note isn't in the
        // next push was never applied (a no-op, say against a deleted note), so it stops showing.
        this.#dropLanded((l) => !message.items.some((item) => item.noteId === l.noteId));
        this.#take(message.items);
        if (this.#selected && message.items.some((item) => item.deleted)) this.#trimBlocked();
        state.cursor = message.to;
        return true;
      case "result": {
        if (message.clientSeq <= state.ackedUpTo || state.answered.has(message.clientSeq)) return;
        const pending = state.pending.find((p) => p.clientSeq === message.clientSeq);
        // Another machine's change under this id and number (a copied vault): repair, don't take its result.
        if (pending ? pending.changeId !== message.changeId : message.clientSeq > state.lastAssigned) {
          return this.#repair();
        }
        state.pending = state.pending.filter((p) => p.clientSeq !== message.clientSeq);
        this.#dirty = true;
        if (pending) this.#touch(pending.noteId);
        const { rev } = message;
        // Only track live mutations in `#landed`: a replayed result (`clientSeq <= #caughtUpWater`) is already
        // reflected in (or superseded by) the catch-up `snapshot`/`changes`, so adding it would resurrect deleted notes.
        if (
          pending &&
          message.ok &&
          !message.conflict &&
          rev !== undefined &&
          message.clientSeq > this.#caughtUpWater &&
          !this.#withheld.has(pending.noteId)
        ) {
          if ((state.remote.get(pending.noteId)?.rev ?? 0) < rev) this.#landed.push({ ...pending, rev });
        }
        // An edit made on refused text landed whole: the person fixed it, and every refused edit it grew from.
        if (pending && message.ok && !message.conflict && pending.change.kind === "put") {
          const refused = (b: Blocked) => !b.proposalId && b.change.kind !== "delete";
          const fixed = new Set([pending.change.base]);
          // Newest first: each refused edit's base is the text of the one refused before it.
          for (const b of (state.blocked.get(pending.noteId) ?? []).toReversed()) {
            if (refused(b) && b.change.kind === "put" && fixed.has(b.change.raw)) fixed.add(b.change.base);
          }
          this.#unblock(pending.noteId, (b) => refused(b) && "raw" in b.change && fixed.has(b.change.raw));
        }
        // A create landed: a refused create of the same note (sent again once fixed) no longer stands.
        if (pending && message.ok && !message.conflict && pending.change.kind === "create") {
          this.#unblock(pending.noteId, (b) => !b.proposalId && b.change.kind === "create");
        }
        // A move landed: one refused before it no longer stands, since the note is where this one put it.
        if (pending && message.ok && pending.change.kind === "move") {
          this.#unblock(pending.noteId, (b) => b.change.kind === "move");
        }
        if (pending && message.ok && pending.change.kind === "restore") {
          this.#unblock(pending.noteId, (b) => b.change.kind === "restore");
        }
        if (pending && (!message.ok || message.conflict)) {
          const blocked = state.blocked.get(pending.noteId) ?? [];
          state.blocked.set(pending.noteId, [
            ...blocked,
            {
              change: pending.change,
              reason: message.error ?? (message.conflict ? "conflict" : "refused"),
              ...(message.conflict && { proposalId: message.conflict.proposalId }),
              ...(message.conflict && message.rev !== undefined && { rev: message.rev }),
              ...(message.needsApproval && { needsApproval: message.needsApproval }),
              ...(message.restoreFailure && { restoreFailure: message.restoreFailure }),
            },
          ]);
          // A fresh refusal was already filtered by the record. Only local merge bases may be stale.
          if (this.#selected && "base" in pending.change && !state.remote.has(pending.noteId))
            this.#trimBlocked();
        }
        state.answered.add(message.clientSeq);
        while (state.answered.delete(state.ackedUpTo + 1)) state.ackedUpTo++;
        return;
      }
      case "reset":
        // Only the copy that still holds the change repairs; a late duplicate of a finished one is ignored. One
        // naming no change says the id isn't ours (another actor registered it), so we can't use it at all.
        if (message.clientSeq === undefined || state.pending.some((p) => p.clientSeq === message.clientSeq))
          this.#repair();
        return;
      case "approved":
        // Each blocked edit the person approved elsewhere (on the site or phone) goes again, citing it.
        for (const { planHash, approvalId } of message.approvals) {
          // Read first: resending unblocks, which changes the map.
          const noteIds = [...state.blocked].flatMap(([noteId, blocked]) =>
            blocked.some((b) => b.needsApproval?.planHash === planHash) ? [noteId] : [],
          );
          for (const noteId of noteIds) this.approved(noteId, planHash, approvalId);
        }
        return;
      case "error":
        return;
      // The site's record answers these itself (apps/web/src/record.ts); they change no note.
      case "files":
      case "manifest":
      case "proposals":
        return;
    }
  }

  /**
   * Under a new id, sends every pending change again, in order, exactly as it was made (same changeId,
   * same base text). The record answers a changeId it has seen with its first answer and merges only the rest.
   */
  #repair(): void {
    const { state } = this;
    const pending = state.pending;
    state.clientId = this.#options.newClientId();
    state.lastAssigned = 0;
    state.ackedUpTo = 0;
    state.answered.clear();
    state.pending = [];
    this.#welcomed = false;
    this.#dirty = true;
    // Same changeIds: the record knows which of these already landed under the old id.
    for (const p of pending)
      this.#queue(p.noteId, p.change, {
        changeId: p.changeId,
        ...(p.approvalId !== undefined && { approvalId: p.approvalId }),
      });
    this.connect();
  }
}
