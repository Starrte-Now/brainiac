import { decodeRefusal, isFields, isPlanItem, isYamlValue, parseManifest, Refusal, str } from "@kipi/core";
import type { Fields, Manifest } from "@kipi/core";

const { type } = Refusal.$;

export type Asked<T> =
  | { readonly kind: "ok"; readonly value: T }
  | ({ readonly kind: "refused"; readonly status: number } & Refusal)
  | { readonly kind: "refused"; readonly status: number; readonly error?: undefined }
  | { readonly kind: "offline" };

export const errorOf = (asked: Exclude<Asked<unknown>, { kind: "ok" }>, fallback: string) =>
  asked.kind === "refused" && "error" in asked && asked.error ? asked.error : fallback;

export const jsonObject = (body: unknown): Fields | undefined =>
  isYamlValue(body) && isFields(body) ? body : undefined;

export const stringField =
  (key: string) =>
  (body: unknown): string | undefined => {
    const obj = jsonObject(body);
    return obj ? str(obj[key]) : undefined;
  };

export const revOf = (body: unknown): number | undefined => {
  const rev = jsonObject(body)?.["rev"];
  return typeof rev === "number" && Number.isSafeInteger(rev) && rev > 0 ? rev : undefined;
};

function refusedFrom(status: number, body: unknown): Extract<Asked<never>, { kind: "refused" }> {
  const refusal = decodeRefusal(body);
  if (refusal) return { kind: "refused", status, ...refusal };
  const obj = jsonObject(body);
  if (obj) {
    const error = str(obj["error"]) ?? str(obj["reason"]);
    if (obj["needsPasskey"] === true)
      return { kind: "refused", status, error: error ?? "", needsPasskey: true };
    if (error !== undefined) return { kind: "refused", status, error };
  }
  return { kind: "refused", status };
}

export async function decodeResponse(res: Response): Promise<Asked<void>>;
export async function decodeResponse<T>(
  res: Response,
  parse: (body: unknown) => T | undefined,
): Promise<Asked<T>>;
export async function decodeResponse<T>(
  res: Response,
  parse?: (body: unknown) => T | undefined,
): Promise<Asked<T | void>> {
  if (!res.ok) return refusedFrom(res.status, await res.json().catch(() => undefined));
  if (!parse) return { kind: "ok", value: undefined };
  const body: unknown = await res.json().catch(() => undefined);
  const value = parse(body);
  return value === undefined ? { kind: "refused", status: res.status } : { kind: "ok", value };
}

export function manifestOf(body: unknown): { readonly manifest: Manifest | null } | undefined {
  const obj = jsonObject(body);
  if (!obj || !("manifest" in obj)) return undefined;
  const raw = obj["manifest"];
  if (raw === null) return { manifest: null };
  try {
    return { manifest: parseManifest(JSON.stringify(raw)) };
  } catch {
    return undefined;
  }
}

const noteClass = "'normal' | 'sensitive'";
const unreadable = "'type' | 'size' | 'pages'";
const items = type("unknown").narrow(isPlanItem).array().readonly();

const FileItem = type({
  sha256: "string",
  class: "'unclassified' | 'vault' | 'normal' | 'sensitive'",
  kind: "string | null",
  mime: "string",
  bytes: "number",
  checks: "'clean' | 'found' | 'unreadable'",
  findings: type("string[]").readonly(),
  confirmed: "boolean",
  path: "string | null",
  name: "string | null",
  shared: "boolean",
  "opened?": "boolean",
  "text?": "'searched' | 'waiting'",
  "pageImages?": "boolean | 'pending'",
  "unreadable?": unreadable,
});

const Proposal = type({
  id: "string",
  kind: "'change' | 'conflict'",
  by: "string",
  from: "string",
  items,
  autoApplyAt: "number | null",
});

const Deleted = type({
  id: "string",
  rev: "number",
  path: "string",
  title: "string | null",
  type: "string | null",
  class: noteClass,
  deletedAt: "number",
  expiresAt: "number",
  file: "string | null",
});

const Waiting = type({
  approvalId: "string",
  planHash: "string",
  items,
  from: "string",
  by: "'site' | 'laptop' | 'agent'",
  at: "number",
  stale: "boolean",
});

const Unindexed = type({
  failed: type({
    id: "string",
    path: "string",
    title: "string | null",
    found: "'words' | 'nothing'",
  }).array(),
  pending: "string[]",
});

const NoteRefs = type({ id: "string", path: "string", title: "string" }).readonly().array().readonly();
const Privacy = type({
  class: noteClass,
  folder: "string | null",
  type: "string | null",
  gradeFields: type("string[]").readonly(),
  quotes: NoteRefs,
  quotedBy: NoteRefs,
});

const Reach = type({
  via: "'text'",
  confirmed: "boolean",
  reading: "'pending' | 'failed' | 'done'",
  pages: "number",
  whole: "boolean",
})
  .or({
    via: "'photo'",
    scan: "boolean",
    shared: "boolean",
    "unreadable?": unreadable,
    "reading?": "'pending' | 'failed'",
  })
  .or({ via: "'none'", why: "'secret' | 'unsupported'" });

const Access = type({
  id: "string",
  name: "string",
  connectedAt: "number",
  lastUsed: "number | null",
  sensitive: "boolean",
  sees: "boolean",
  "selected?": "boolean",
});

const FileText = type({
  pages: type({ page: "number", text: "string" }).readonly().array().readonly(),
  reach: Reach,
});
const FileHit = type({
  sha256: "string",
  page: "number",
  line: type({ before: "string", said: "string", after: "string" }).readonly(),
});
const Found = type({ found: FileHit.readonly().array().readonly() });

const Handoff = type({
  reach: Reach,
  "prompt?": "string",
  connections: Access.readonly().array().readonly(),
});
const Activity = type({
  connected: "boolean",
  "allowed?": "boolean",
  "used?": { by: "string[]", notes: type({ id: "string", times: "number" }).array() },
});
const Fill = type({
  id: "string",
  "challenge?": "string",
  fields: type({ field: "string", secret: "string" })
    .or({ field: "string", value: "string" })
    .array()
    .readonly(),
});

export type FileItem = Readonly<typeof FileItem.infer>;
export type ProposalItem = Readonly<typeof Proposal.infer>;
export type Waiting = Readonly<typeof Waiting.infer>;
export type NotePrivacyView = Readonly<typeof Privacy.infer>;
export type PrivacyNoteRef = NotePrivacyView["quotes"][number];
export type FileHit = Readonly<typeof FileHit.infer>;
export type HandoffView = Readonly<typeof Handoff.infer>;
export type Activity = Readonly<typeof Activity.infer>;
export type Fill = Readonly<typeof Fill.infer>;

export const decode =
  <T>(schema: { allows: (body: unknown) => body is T }) =>
  (body: unknown) =>
    schema.allows(body) ? body : undefined;

const Files = type({ files: FileItem.array() });
const Proposals = type({ proposals: Proposal.array() });
const DeletedNotes = type({ deleted: Deleted.array() });
const Approvals = type({ approvals: Waiting.array() });
const Fills = type({ fills: Fill.array() });
export const filesListOf = (body: unknown) => (Files.allows(body) ? body.files : undefined);
export const proposalsListOf = (body: unknown) => (Proposals.allows(body) ? body.proposals : undefined);
export const acceptedOf = decode(
  type({ accepted: "number", left: type({ id: "string", why: "string" }).array(), runs: "string[]" }),
);
export const undoneOf = decode(type({ undone: "number", left: "number" }));
export const deletedListOf = (body: unknown) => (DeletedNotes.allows(body) ? body.deleted : undefined);
export const waitingListOf = (body: unknown) => (Approvals.allows(body) ? body.approvals : undefined);
export const fillsOf = (body: unknown) => (Fills.allows(body) ? body.fills : undefined);
export const uploadedOf = decode(type({ "sidecar?": "string", file: { sha256: "string" } }));
export const privacyViewOf = decode(Privacy);
export const unindexedOf = decode(Unindexed);
export const handoffViewOf = decode(Handoff);
export const fileTextOf = decode(FileText);
export const foundOf = decode(Found);
export const activityOf = decode(Activity);
export const profileCheckOf = decode(type({ checking: "number", cached: "number" }));
