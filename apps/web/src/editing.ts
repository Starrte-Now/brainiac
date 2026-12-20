import { Annotation, Transaction } from "@codemirror/state";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import type { SyncClient } from "@kipi/sync";

import { bodyOf, savesOnline, withBody } from "./fields.ts";
import type { Approval, Base, Saved } from "./fields.ts";

export const fromRecord = Annotation.define<boolean>();

function change(before: string, after: string) {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  let end = 0;
  while (
    end < before.length - from &&
    end < after.length - from &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  return { from, to: before.length - end, insert: after.slice(from, after.length - end) };
}

export function recordChange(state: EditorState, body: string): TransactionSpec | undefined {
  const before = state.doc.toString();
  if (before === body) return undefined;
  return {
    changes: change(before, body),
    annotations: [fromRecord.of(true), Transaction.addToHistory.of(false)],
  };
}

export type SaveFrom = (noteId: string, base: Base, raw: string) => Promise<Saved>;

export class BodyDraft {
  readonly #client: SyncClient;
  readonly #noteId: string;
  readonly #save: SaveFrom;
  readonly #changed: (body: string | undefined) => void;
  #base: Base;
  #body: string;
  #dirty = false;
  #saving = false;
  #conflict: string | undefined;
  #approval: Approval | undefined;

  constructor(
    client: SyncClient,
    noteId: string,
    save: SaveFrom,
    changed: (body: string | undefined) => void,
  ) {
    this.#client = client;
    this.#noteId = noteId;
    this.#save = save;
    this.#changed = changed;
    this.#base = this.#record() ?? { rev: 0, raw: "" };
    this.#body = bodyOf(this.#base.raw);
  }

  get body(): string {
    return this.#body;
  }

  get conflict(): string | undefined {
    return this.#conflict;
  }

  get approval(): Approval | undefined {
    return this.#approval;
  }

  type(body: string): void {
    this.#body = body;
    this.#dirty = true;
  }

  #record(): Base | undefined {
    const rev = this.#client.state.remote.get(this.#noteId)?.rev;
    const raw = this.#client.working(this.#noteId);
    return rev === undefined || raw === undefined ? undefined : { rev, raw };
  }

  flush(): void {
    if (!this.#dirty || this.#conflict !== undefined) return;
    const base = this.#base;
    const raw = withBody(base.raw, this.#body);
    if (!savesOnline(this.#client, this.#noteId)) {
      this.#dirty = false;
      this.#base = { rev: base.rev, raw };
      if (raw !== base.raw) this.#client.edit(this.#noteId, raw, base.raw);
      return;
    }
    if (this.#saving) return;
    this.#dirty = false;
    if (raw === base.raw) return;
    this.#saving = true;
    void this.#save(this.#noteId, base, raw).then((saved) => this.#landed(saved));
  }

  #landed(saved: Saved): void {
    this.#saving = false;
    if (saved && "error" in saved) {
      this.#conflict = saved.error;
      this.#approval = saved.approval;
      this.#dirty = true;
    } else if (saved) this.#base = saved;
    this.#changed(this.fromRecord());
  }

  async approved(approvalId: string): Promise<void> {
    const approval = this.#approval;
    if (!approval) return;
    this.#conflict = undefined;
    this.#approval = undefined;
    this.#saving = true;
    this.#landed(await approval.resend(approvalId));
  }

  fromRecord(): string | undefined {
    if (savesOnline(this.#client, this.#noteId)) {
      const record = this.#record();
      if (!record || this.#saving || this.#conflict !== undefined) return undefined;
      if (this.#dirty) {
        if (record.rev > this.#base.rev && bodyOf(record.raw) === bodyOf(this.#base.raw)) this.#base = record;
        this.flush();
        return undefined;
      }
      if (record.rev < this.#base.rev) return undefined;
    } else this.flush();
    const record = this.#record();
    if (!record) return undefined;
    this.#base = record;
    this.#body = bodyOf(record.raw);
    return this.#body;
  }

  retry(): void {
    this.#conflict = undefined;
    this.#approval = undefined;
    this.#dirty = true;
    this.flush();
  }

  takeRecord(): string | undefined {
    this.#conflict = undefined;
    this.#approval = undefined;
    this.#dirty = false;
    return this.fromRecord();
  }
}
