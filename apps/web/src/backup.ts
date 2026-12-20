// The record's export (docs/user/backup.md) as the site's backup page uses it: what an export would hold, the
// latest one's state, starting one with the person's passkey, canceling it, and a key only this browser makes.
import { sign } from "./approve.ts";
import { api } from "./record.ts";

/** What an export would hold now (`GET /api/export`), as the record counts it. */
export interface Inventory {
  readonly seq: number;
  readonly notes: { readonly live: number; readonly trashed: number; readonly sensitive: number };
  readonly revisions: number;
  readonly files: { readonly count: number; readonly bytes: number; readonly protected: number };
  readonly secrets: number;
  readonly questions: number;
  readonly proposals: number;
  readonly excluded: ReadonlyArray<{ readonly table: string; readonly why: string }>;
}

export interface ExportView {
  readonly id: string;
  readonly status: "building" | "ready" | "failed" | "canceled" | "expired" | "replaced";
  readonly seq: number;
  readonly snapshotAt: number;
  readonly progress: {
    readonly filesDone: number;
    readonly filesTotal: number;
    readonly bytesDone: number;
    readonly bytesTotal: number;
  };
  readonly recipient: string;
  readonly archiveBytes: number | null;
  readonly archiveSha256: string | null;
  readonly expiresAt: number | null;
  readonly error: string | null;
}

export interface BackupState {
  /** None while an export is being built: the page shows its progress instead. */
  readonly inventory: Inventory | null;
  readonly current: ExportView | null;
  readonly lastBackup: { readonly at: number; readonly seq: number } | null;
}

/** The record's answer, or undefined offline or on failure: it loads only from the record, never a cache. */
export async function backupState(): Promise<BackupState | undefined> {
  const res = await api("/api/export").catch(() => undefined);
  return res?.ok ? ((await res.json().catch(() => undefined)) as BackupState | undefined) : undefined;
}

/** The counts the page lists: what the person approves, and what the record binds their signature to. */
const listed = (i: Inventory | null | undefined) =>
  i && [i.seq, i.notes, i.revisions, i.files, i.secrets, i.questions, i.proposals];

/**
 * Starts an export encrypted to `recipient`: the record answers the challenge for this record, this key and this
 * snapshot, the person signs it with their passkey, and the signed request starts it. `shown` is the inventory on
 * the page: if anything it lists moved on since, nothing is signed, so the person approves only what they saw.
 */
export async function startExport(
  recipient: string,
  shown: Inventory | null,
): Promise<{ readonly error: string } | undefined> {
  const ask = (challenge?: string) =>
    api("/api/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipient, ...(challenge !== undefined && { challenge }) }),
    }).catch(() => undefined);
  const asked = await ask();
  if (!asked) return { error: "You're offline, so nothing started." };
  const body = await asked.json().catch(() => ({}));
  if (asked.status !== 409 || typeof body?.challenge !== "string")
    return { error: body?.error ?? "The export couldn't start." };
  if (JSON.stringify(listed(body.inventory)) !== JSON.stringify(listed(shown)))
    return {
      error:
        "Your record changed since this page loaded. Check what the export holds now, then approve again.",
    };
  const signed = await sign(body.challenge);
  if ("error" in signed) return signed;
  const started = await ask(signed.challenge);
  if (!started) return { error: "You're offline, so nothing started." };
  if (started.ok) return undefined;
  return {
    error: (await started.json().catch(() => ({})))?.error ?? "Your passkey's answer didn't check out.",
  };
}

export async function cancelExport(): Promise<boolean> {
  const res = await api("/api/export/cancel", { method: "POST" }).catch(() => undefined);
  return res?.ok ?? false;
}

/**
 * A new age key made in this browser: the secret key goes only into the file the person saves, never to the
 * server, which gets the public key alone. The library loads only when they ask for a key.
 */
export async function newKey(): Promise<{ readonly identity: string; readonly recipient: string }> {
  const { generateX25519Identity, identityToRecipient } = await import("age-encryption");
  const identity = await generateX25519Identity();
  return { identity, recipient: await identityToRecipient(identity) };
}

/** The key file's text, as age-keygen writes one, so `age -d -i` and `kipi export verify --identity` read it. */
export const keyFile = (key: { readonly identity: string; readonly recipient: string }, at: Date) =>
  `# Kipi export key, made ${at.toISOString()}\n# Keep this file safe: without it nobody can open your export.\n# public key: ${key.recipient}\n${key.identity}\n`;

/** Saves `text` as a file the person downloads, made in this tab. */
export function saveFile(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const AGE_RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/;

/** Whether `recipient` is an age public key, its checksum included, so a mistyped one is caught here. */
export async function validKey(recipient: string): Promise<boolean> {
  if (!AGE_RECIPIENT.test(recipient)) return false;
  const { Encrypter } = await import("age-encryption");
  try {
    new Encrypter().addRecipient(recipient);
    return true;
  } catch {
    return false;
  }
}

/** Bytes as the person reads them. */
export const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(0)} KB`
      : bytes < 1024 ** 3
        ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
        : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
