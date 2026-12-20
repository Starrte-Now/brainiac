import { merge } from "@kipi/core";
import type { Change, ClientMessage, NoteState, PlanItem, Result, ServerMessage } from "@kipi/core";

import { toSaved } from "./store.ts";
import type { Store, Write } from "./store.ts";

export interface Remote {
  readonly rev: number;
  readonly path: string;
  readonly raw: string;
  readonly class: "normal" | "sensitive";
}

export interface Pending {
  readonly clientSeq: number;
  readonly changeId: string;
  readonly noteId: string;
  readonly baseRev: number;
  readonly change: Change;
  readonly approvalId?: string;
}

export interface Blocked {
  readonly change: Change;
  readonly reason: string;
  readonly proposalId?: string;
  readonly rev?: number;
  readonly needsApproval?: { readonly planHash: string; readonly items: ReadonlyArray<PlanItem> };
  readonly restoreFailure?: Result["restoreFailure"];
}

export interface State {
  clientId: string;
  lastAssigned: number;
  ackedUpTo: number;
  cursor: number | null;
  readonly remote: Map<string, Remote>;
  pending: Array<Pending>;
  readonly blocked: Map<string, Array<Blocked>>;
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
  readonly newClientId: () => string;
  readonly schemaVersion: number;
  readonly appVersion: string;
  readonly store?: Store;
  readonly cachedIds?: () => ReadonlyArray<string>;
  readonly keepSensitive?: boolean;
}

export class SyncClient {
  readonly state: State;
  readonly #options: Options;
  #welcomed = false;
  #attempt = 0;
  #welcomeWater = 0;
  #caughtUpWater = 0;
  readonly #touched = new Set<string>();
  readonly #remoteChanged = new Set<string>();
  #dirty = false;
  #clear = false;
  #saved: Promise<void> = Promise.resolve();
  #broken = false;
  readonly #listeners = new Set<(noteIds: ReadonlySet<string>) => void>();
  #landed: Array<Pending & { readonly rev: number }> = [];
  readonly #withheld = new Set<string>();
  #selected = false;

  constructor(state: State, options: Options) {
    this.state = state;
    this.#options = options;
    if (!options.keepSensitive && [...state.remote.values()].some((note) => note.class === "sensitive")) {
      this.#clear = this.#dirty = true;
      this.#commit();
    }
  }

  static async open(options: Options & { readonly store: Store }): Promise<SyncClient> {
    const state = (await options.store.load()) ?? emptyState(options.newClientId());
    return new SyncClient(state, options);
  }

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
          text = change.raw;
        }
      }
    }
    return text;
  }

  withheld(noteId: string): boolean {
    return this.#withheld.has(noteId);
  }

  subscribe(listener: (noteIds: ReadonlySet<string>) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  saveAll(): void {
    this.#clear = this.#dirty = true;
    this.#commit();
  }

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

  edit(noteId: string, raw: string, base = this.working(noteId)): void {
    if (base === undefined) throw new Error(`No note ${noteId} to edit.`);
    this.#queue(noteId, { kind: "put", raw, base });
    this.#commit();
  }

  delete(noteId: string, base: string | number | undefined = this.working(noteId)): void {
    if (base === undefined) throw new Error(`No note ${noteId} to delete.`);
    this.#queue(noteId, { kind: "delete", base });
    this.#commit();
  }

  restore(noteId: string, rev: number, rename?: number): void {
    this.#queue(noteId, { kind: "restore", rev, ...(rename !== undefined && { rename }) });
    this.#commit();
  }

  move(noteId: string, path: string): void {
    this.#queue(noteId, { kind: "move", path });
    this.#commit();
  }

  approved(noteId: string, planHash: string, approvalId: string): boolean {
    const blocked = this.state.blocked.get(noteId)?.find((b) => b.needsApproval?.planHash === planHash);
    if (!blocked) return false;
    this.#unblock(noteId, (b) => b === blocked);
    this.#queue(noteId, blocked.change, { approvalId });
    this.#commit();
    return true;
  }

  dismiss(noteId: string): void {
    if (!this.state.blocked.delete(noteId)) return;
    this.#touch(noteId);
    this.#commit();
  }

  #touch(noteId: string): void {
    this.#touched.add(noteId);
    this.#dirty = true;
  }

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

  #write(): Write {
    const { remote } = this.state;
    const clear = this.#clear;
    const kept = (note: Remote | undefined) =>
      note && (note.class === "normal" || this.#options.keepSensitive) ? note : null;
    const saved = toSaved(this.state);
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

  #resend(highWater: number): void {
    for (const pending of this.state.pending) if (pending.clientSeq > highWater) this.#send(pending);
  }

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

  #awaitingPush({ clientSeq, noteId }: Pending, rev: number): boolean {
    return (
      clientSeq > this.#caughtUpWater &&
      !this.#withheld.has(noteId) &&
      (this.state.remote.get(noteId)?.rev ?? 0) < rev
    );
  }

  #dropLanded(drop: (landed: Pending & { readonly rev: number }) => boolean): void {
    for (const landed of this.#landed) if (drop(landed)) this.#touch(landed.noteId);
    this.#landed = this.#landed.filter((landed) => !drop(landed));
  }

  #unblock(noteId: string, drop: (blocked: Blocked) => boolean): void {
    const list = this.state.blocked.get(noteId);
    const kept = list?.filter((b) => !drop(b));
    if (!list || !kept || kept.length === list.length) return;
    if (kept.length > 0) this.state.blocked.set(noteId, kept);
    else this.state.blocked.delete(noteId);
    this.#touch(noteId);
  }

  receive(message: ServerMessage, onSync?: () => void): void {
    const received = this.#receive(message);
    this.#commit(received ? onSync : undefined);
  }

  #receive(message: ServerMessage): true | void {
    const { state } = this;
    if ("clientId" in message && message.clientId !== state.clientId) return;
    switch (message.type) {
      case "welcome":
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
        if (message.attempt !== this.#attempt) return;
        this.#selected = !!message.selected;
        if (!message.selected) this.#withheld.clear();
        else if (this.#options.cachedIds) {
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
        this.#dropLanded(() => true);
        this.#caughtUpWater = Math.max(this.#caughtUpWater, this.#welcomeWater);
        this.#remoteChanged.clear();
        this.#clear = true;
        this.#dirty = true;
        this.#take(message.notes);
        if (this.#selected) this.#trimBlocked();
        state.cursor = message.seq;
        return true;
      case "changes":
        if (state.cursor === null || message.from > state.cursor) return this.connect();
        if (message.to < state.cursor) return;
        this.#caughtUpWater = Math.max(this.#caughtUpWater, this.#welcomeWater);
        if (message.to === state.cursor)
          return message.from === state.cursor && !message.items.length ? true : undefined;
        this.#dropLanded((l) => !message.items.some((item) => item.noteId === l.noteId));
        this.#take(message.items);
        if (this.#selected && message.items.some((item) => item.deleted)) this.#trimBlocked();
        state.cursor = message.to;
        return true;
      case "result": {
        if (message.clientSeq <= state.ackedUpTo || state.answered.has(message.clientSeq)) return;
        const pending = state.pending.find((p) => p.clientSeq === message.clientSeq);
        if (pending ? pending.changeId !== message.changeId : message.clientSeq > state.lastAssigned) {
          return this.#repair();
        }
        state.pending = state.pending.filter((p) => p.clientSeq !== message.clientSeq);
        this.#dirty = true;
        if (pending) this.#touch(pending.noteId);
        const { rev } = message;
        if (
          pending &&
          message.ok &&
          !message.conflict &&
          rev !== undefined &&
          this.#awaitingPush(pending, rev)
        )
          this.#landed.push({ ...pending, rev });
        if (pending && message.ok && !message.conflict && pending.change.kind === "put") {
          const refused = (b: Blocked) => !b.proposalId && b.change.kind !== "delete";
          const fixed = new Set([pending.change.base]);
          for (const b of (state.blocked.get(pending.noteId) ?? []).toReversed()) {
            if (refused(b) && b.change.kind === "put" && fixed.has(b.change.raw)) fixed.add(b.change.base);
          }
          this.#unblock(pending.noteId, (b) => refused(b) && "raw" in b.change && fixed.has(b.change.raw));
        }
        if (pending && message.ok && !message.conflict && pending.change.kind === "create") {
          this.#unblock(pending.noteId, (b) => !b.proposalId && b.change.kind === "create");
        }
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
          if (this.#selected && "base" in pending.change && !state.remote.has(pending.noteId))
            this.#trimBlocked();
        }
        state.answered.add(message.clientSeq);
        while (state.answered.delete(state.ackedUpTo + 1)) state.ackedUpTo++;
        return;
      }
      case "reset":
        if (message.clientSeq === undefined || state.pending.some((p) => p.clientSeq === message.clientSeq))
          this.#repair();
        return;
      case "approved":
        for (const { planHash, approvalId } of message.approvals) {
          const noteIds = [...state.blocked].flatMap(([noteId, blocked]) =>
            blocked.some((b) => b.needsApproval?.planHash === planHash) ? [noteId] : [],
          );
          for (const noteId of noteIds) this.approved(noteId, planHash, approvalId);
        }
        return;
      case "error":
        return;
      case "files":
      case "manifest":
      case "proposals":
        return;
    }
  }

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
    for (const p of pending)
      this.#queue(p.noteId, p.change, {
        changeId: p.changeId,
        ...(p.approvalId !== undefined && { approvalId: p.approvalId }),
      });
    this.connect();
  }
}
