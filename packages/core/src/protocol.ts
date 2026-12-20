import { type } from "arktype";

const Change = type({ kind: "'create'", path: "string", raw: "string", class: "'normal' | 'sensitive'" })
  .or({ kind: "'put'", raw: "string", base: "string" })
  .or({ kind: "'delete'", base: "string | number.integer >= 1" })
  .or({ kind: "'restore'", rev: "number.integer >= 1", "rename?": "number.integer >= 1" })
  .or({ kind: "'move'", path: "string" });
export type Change = typeof Change.infer;

const seq = "number.integer >= 0";

interface BeforeAfter<T> {
  readonly before?: T;
  readonly after?: T;
}

export interface Diff {
  readonly fields: Readonly<Record<string, BeforeAfter<unknown>>>;
  readonly body?: BeforeAfter<string>;
  readonly live?: BeforeAfter<boolean>;
  readonly class?: { readonly before: "normal" | "sensitive"; readonly after: "normal" | "sensitive" };
  readonly path?: { readonly before: string; readonly after: string };
}

export interface PlanItem {
  readonly noteId: string;
  readonly baseRev: number;
  readonly path: string;
  readonly class: "normal" | "sensitive";
  readonly patch: Diff;
}

export const ClientMessage = type({
  type: "'hello'",
  clientId: "string > 0",
  cursor: type("number.integer >= 0").or("null"),
  lastAssigned: seq,
  ackedUpTo: seq,
  schemaVersion: seq,
  appVersion: "string",
  "supportsSelection?": "true",
  attempt: seq,
}).or({
  type: "'mutate'",
  clientId: "string > 0",
  clientSeq: "number.integer >= 1",
  changeId: "0 < string <= 64",
  ackedUpTo: seq,
  noteId: "string > 0",
  baseRev: seq,
  change: Change,
  "approvalId?": "0 < string <= 64",
});
export type ClientMessage = typeof ClientMessage.infer;
export type Hello = Extract<ClientMessage, { type: "hello" }>;
export type Mutate = Extract<ClientMessage, { type: "mutate" }>;

export interface DeletedNote {
  readonly id: string;
  readonly rev: number;
  readonly path: string;
  readonly title: string | null;
  readonly type: string | null;
  readonly class: "normal" | "sensitive";
  readonly deletedAt: number;
  readonly expiresAt: number;
  readonly file: string | null;
}

export type NoteState =
  | {
      readonly noteId: string;
      readonly seq: number;
      readonly deleted: false;
      readonly rev: number;
      readonly path: string;
      readonly raw: string;
      readonly class: "normal" | "sensitive";
    }
  | {
      readonly noteId: string;
      readonly seq: number;
      readonly deleted: true;
      readonly withheld?: true;
    };

export interface Result {
  readonly type: "result";
  readonly clientId: string;
  readonly clientSeq: number;
  readonly changeId: string;
  readonly ok: boolean;
  readonly rev?: number;
  readonly conflict?: {
    readonly proposalId: string;
    readonly fields: ReadonlyArray<string>;
    readonly body: boolean;
    readonly deleted: boolean;
  };
  readonly needsApproval?: { readonly planHash: string; readonly items: ReadonlyArray<PlanItem> };
  readonly restoreFailure?: { readonly gone: true } | { readonly path: string; readonly rename: number };
  readonly error?: string;
}

export interface Selection {
  readonly notes: ReadonlyArray<string>;
  readonly folders: ReadonlyArray<string>;
  readonly types: ReadonlyArray<string>;
}

export interface Grants {
  readonly selected?: true;
  readonly level: "read" | "propose" | "write";
  readonly sensitive: boolean;
  readonly holdDays: number;
}

export type ServerMessage =
  | {
      readonly type: "welcome";
      readonly clientId: string;
      readonly highWater: number;
      readonly ackedUpTo: number;
      readonly connection?: Grants;
      readonly manifest?: string | null;
    }
  | {
      readonly type: "reset";
      readonly clientId: string;
      readonly clientSeq?: number;
      readonly reason: string;
    }
  | {
      readonly type: "snapshot";
      readonly selected?: boolean;
      readonly seq: number;
      readonly notes: ReadonlyArray<NoteState>;
      readonly attempt: number | null;
    }
  | {
      readonly type: "changes";
      readonly from: number;
      readonly to: number;
      readonly items: ReadonlyArray<NoteState>;
    }
  | Result
  | { readonly type: "proposals" }
  | { readonly type: "files" }
  | { readonly type: "manifest" }
  | {
      readonly type: "approved";
      readonly approvals: ReadonlyArray<{ readonly planHash: string; readonly approvalId: string }>;
    }
  | { readonly type: "gap"; readonly clientId: string; readonly highWater: number }
  | { readonly type: "error"; readonly message: string };

export function decodeClientMessage(text: string): ClientMessage | { readonly error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "Not JSON." };
  }
  const message = ClientMessage(data);
  return message instanceof type.errors ? { error: message.summary } : message;
}
