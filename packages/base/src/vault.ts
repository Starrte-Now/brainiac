import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "node:crypto";

import {
  findClash,
  isVaultKind as onlyForThem,
  likelyKind,
  namesPrivate,
  parsePassport,
  pathKey,
  relationTo,
  scan,
  ulid,
} from "@kipi/core";
import type { Finding, Passport } from "@kipi/core";

import { canonical, recordCheck } from "./approvals.ts";
import type { Signature } from "./approvals.ts";
import { canSee, connectionOf, principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { enqueue, filesChanged, finishJob } from "./jobs.ts";
import { attachmentPath, freeAt, getNote, namedFiles, usedPaths } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { mutate } from "./mutate.ts";
import type { Context, Forbidden, MutationResult } from "./mutate.ts";
import { extracts, isImage, isPdf, mediaType, needsReading, pdfJpegs, PIPELINE, WORD } from "./pages.ts";
import { chunkFile, fileOwner, putFileChunks } from "./search.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

const IV = 12;
const TAG = 16;

export function seal(key: Uint8Array, plaintext: Uint8Array, context: string): Uint8Array {
  const iv = randomBytes(IV);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function unseal(key: Uint8Array, sealed: Uint8Array, context: string): Uint8Array {
  const bytes = Buffer.from(sealed);
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, IV))
    .setAAD(Buffer.from(context))
    .setAuthTag(bytes.subarray(IV, IV + TAG));
  return Buffer.concat([decipher.update(bytes.subarray(IV + TAG)), decipher.final()]);
}

export interface VaultKeys {
  readonly current: string;
  readonly previous: string | undefined;
}

export const vaultKeyId = (vaultKey: string): string =>
  createHash("sha256").update(`kipi vault key id\0${vaultKey}`).digest("hex").slice(0, 16);

const wrapping = (vaultKey: string) => createHash("sha256").update(vaultKey).digest();

function unwrap(sql: Sql, keys: VaultKeys): Uint8Array | undefined {
  const rows = sql.all<{ key: string; value: string }>(
    "SELECT key, value FROM meta WHERE key IN ('dataKey', 'vaultKeyId')",
  );
  const wrapped = rows.find((row) => row.key === "dataKey")?.value;
  if (wrapped === undefined) return undefined;
  const id = rows.find((row) => row.key === "vaultKeyId")?.value;
  const held = [keys.current, keys.previous].filter((key) => key !== undefined);
  for (const vaultKey of held.filter((key) => id === undefined || vaultKeyId(key) === id)) {
    let key: Uint8Array;
    try {
      key = unseal(wrapping(vaultKey), Buffer.from(wrapped, "base64"), "dataKey");
    } catch {
      continue;
    }
    if (vaultKey !== keys.current || id === undefined) store(sql, key, keys.current);
    return key;
  }
  throw new Error(
    `This record's data key is wrapped by vault key ${id ?? "(unrecorded)"}, which this Worker doesn't hold ` +
      `(it holds ${held.map(vaultKeyId).join(", ")}). Bind that key again as VAULT_KEY_PREVIOUS ` +
      "(infra/README.md#rotating-the-vault-key); a new data key would orphan everything the record sealed.",
  );
}

function store(sql: Sql, key: Uint8Array, vaultKey: string) {
  sql.all(
    "INSERT OR REPLACE INTO meta (key, value) VALUES ('dataKey', ?), ('vaultKeyId', ?)",
    Buffer.from(seal(wrapping(vaultKey), key, "dataKey")).toString("base64"),
    vaultKeyId(vaultKey),
  );
}

export function dataKey(sql: Sql, keys: VaultKeys): Uint8Array {
  return sql.transaction(() => {
    const existing = unwrap(sql, keys);
    if (existing) return existing;
    const key = randomBytes(32);
    store(sql, key, keys.current);
    return key;
  });
}

export function rewrapDataKey(sql: Sql, keys: VaultKeys): string {
  sql.transaction(() => unwrap(sql, keys));
  return vaultKeyId(keys.current);
}

/** A file's id in the record: keyed, so nobody without the key can test a guess at a file's bytes against it. */
export const fileId = (key: Uint8Array, bytes: Uint8Array): string =>
  createHmac("sha256", key).update(bytes).digest("hex");

export function sealFile(key: Uint8Array, bytes: Uint8Array): { sha256: string; sealed: Uint8Array } {
  const sha256 = fileId(key, bytes);
  return { sha256, sealed: seal(key, bytes, `file:${sha256}`) };
}

const PLAIN = new Set(["text/plain", "text/markdown", "text/csv"]);

const hexWord = (token: string) =>
  [2, 4, 8].includes(token.length) && /\d/.test(token) && /[a-f]/i.test(token);

export function readText(bytes: Uint8Array, mime: string): string | undefined {
  if (!PLAIN.has(mediaType(mime)) || bytes.includes(0)) return undefined;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return undefined;
  }
  if (text.slice(0, 1024).includes("%PDF-")) return undefined;
  if (/<[a-z!?/][^<>]*>|&#?[a-z0-9]+;/i.test(text)) return undefined;
  if (/[A-Za-z0-9+/=]{200,}/.test(text.replaceAll(/\r?\n|\r/g, ""))) return undefined;
  for (const [dump] of text.matchAll(/(?:[0-9a-f]{2,8}\s+){60,}/gi))
    if (dump.split(/\s+/).filter(hexWord).length >= 20) return undefined;
  return text;
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export function refuseUpload(
  ctx: Context,
  kind: string | undefined,
): Forbidden | { readonly error: string } | undefined {
  if (ctx.connection?.selection) return { status: "forbidden", reason: "Upload files on the site." };
  if (ctx.connection?.level === "read")
    return { status: "forbidden", reason: "This connection can only read." };
  if (kind !== undefined && !KIND.test(kind))
    return { error: `kind must look like "transcript" (was "${kind}").` };
  return undefined;
}

/**
 * Kinds that keep a file in the vault, however they're worded: a person or an agent can type any kind, and "id-card" is
 * as private as "national-id". A word too many here costs a passkey check. One too few would show an ID to an agent.
 */
/** Named here because a shipped migration calls it by this name, and those are pinned by their source. */
const isVaultKind = onlyForThem;
const KIND = /^[a-z][a-z0-9-]{0,39}$/;

export type FileClass = "unclassified" | "vault" | "normal" | "sensitive";
export type Checks = "clean" | "found" | "unreadable";

export interface FileRow {
  readonly sha256: string;
  readonly r2Key: string;
  readonly mime: string;
  readonly bytes: number;
  readonly class: FileClass;
  readonly checks: Checks;
  readonly findings: Json<ReadonlyArray<Finding>>;
  readonly kind: string | null;
  readonly confirmedAt: number | null;
  readonly noteId: string | null;
  readonly rev: number;
  readonly pages: number | null;
  readonly pipelineVersion: number;
  readonly uploadedBy: string | null;
  readonly path: string | null;
  readonly name: string | null;
  readonly uploadedAt: number | null;
  readonly sharedAt: number | null;
  readonly shares: number;
  readonly textRead: 0 | 1 | 2;
  readonly textConsent: 0 | 1;
  readonly deletedBy: string | null;
  readonly pageImages: 0 | 1 | null;
  /** Which reading of its text is searched. Null when none is. */
  readonly reading: string | null;
  /** The laptop whose files the person lets open by themselves, when that and no answer of theirs opened it. */
  readonly openedBy: string | null;
}

/** The columns a shipped migration reads (`lockIdentityFiles`), so none is ever added here: a later one isn't there yet. */
const COLUMNS =
  "sha256, r2Key, mime, bytes, pages, class, checks, findings, kind, confirmedAt, noteId, rev, pipelineVersion, uploadedBy, path, name, uploadedAt, sharedAt, shares, textRead, textConsent, deletedBy, pageImages, reading";
const CURRENT = `${COLUMNS}, openedBy`;

export const getFile = (sql: Sql, sha256: string): FileRow | undefined =>
  sql.all<FileRow>(`SELECT ${CURRENT} FROM files WHERE sha256 = ?`, sha256)[0];

export const placedFiles = (sql: Sql): Array<FileRow & { readonly path: string }> =>
  sql.all(`SELECT ${CURRENT} FROM files WHERE deletedBy IS NULL AND path IS NOT NULL ORDER BY rowid DESC`);

export const listFiles = (sql: Sql, connection: Connection | undefined): Array<FileView> =>
  sql
    .all<FileRow>(`SELECT ${CURRENT} FROM files WHERE deletedBy IS NULL ORDER BY rowid`)
    .map((file) => viewFile(connection, file, sql))
    .filter((file) => file !== undefined);

function classOf(file: Pick<FileRow, "checks" | "kind" | "confirmedAt">): FileClass {
  if (file.checks === "found" || (file.kind !== null && isVaultKind(file.kind))) return "vault";
  if (file.checks !== "clean" || file.confirmedAt === null) return "unclassified";
  return "sensitive";
}

const RANK: Record<FileClass, number> = { normal: 0, sensitive: 1, unclassified: 2, vault: 3 };

const UNCLASSIFIED = "Unclassified document, waiting for you.";
const TEXT_SEARCHED =
  "Unclassified document: the person let its text be searched; the file itself opens only for them.";
const VAULTED = "Vault document: only you can open it.";

export type FileView =
  | {
      readonly sha256: string;
      readonly class: FileClass;
      readonly kind: string | null;
      readonly mime: string;
      readonly bytes: number;
      readonly checks: Checks;
      readonly findings: ReadonlyArray<Finding>;
      readonly confirmed: boolean;
      readonly noteId: string | null;
      readonly path: string | null;
      readonly name: string | null;
      readonly shared: boolean;
      /** Opened because the person lets this laptop's files, so nobody has looked at it yet. */
      readonly opened?: boolean;
      readonly text?: "searched" | "waiting";
      readonly pageImages?: boolean | "pending";
      readonly unreadable?: "type" | "size" | "pages";
    }
  | {
      readonly sha256: string;
      readonly class: "unclassified" | "vault";
      readonly summary: string;
      readonly kind?: string | null;
      readonly noteId?: string | null;
    }
  | {
      readonly sha256: string;
      readonly class: "normal" | "sensitive";
      readonly kind: string | null;
      readonly mime: string;
      readonly bytes: number;
    };

const PASSPORT_NOTE = { class: "sensitive", type: "IdDocument" } as const;

export function viewFile(connection: Connection | undefined, file: FileRow, sql?: Sql): FileView | undefined {
  if (connection?.selection && (!sql || !fileReaches(connection, file, sql))) return undefined;
  if (file.deletedBy !== null) return undefined;
  const { sha256 } = file;
  if (connection === undefined) {
    const unreadable = showable(file) ? unreadableBy(file) : undefined;
    return {
      sha256,
      class: file.class,
      kind: file.kind,
      mime: file.mime,
      bytes: file.bytes,
      checks: file.checks,
      findings: fromJson(file.findings),
      confirmed: file.confirmedAt !== null,
      noteId: file.noteId,
      path: file.path,
      name: file.name,
      shared: file.sharedAt !== null,
      ...(file.openedBy !== null && { opened: true }),
      ...(file.textRead > 0 &&
        file.class === "unclassified" && { text: textClass(file) ? "searched" : "waiting" }),
      ...(file.pageImages !== null
        ? { pageImages: file.pageImages === 1 }
        : isPdf(file.mime) && file.pipelineVersion === 0
          ? { pageImages: "pending" as const }
          : {}),
      ...(unreadable !== undefined && { unreadable }),
    };
  }
  if (file.class === "unclassified")
    return { sha256, class: file.class, summary: textClass(file) ? TEXT_SEARCHED : UNCLASSIFIED };
  if (file.class === "vault") {
    return !connection.selection && canSee(connection, PASSPORT_NOTE)
      ? { sha256, class: file.class, summary: VAULTED, kind: file.kind, noteId: file.noteId }
      : { sha256, class: file.class, summary: VAULTED };
  }
  if (!connection.selection && !canSee(connection, { class: file.class, type: null })) return undefined;
  return { sha256, class: file.class, kind: file.kind, mime: file.mime, bytes: file.bytes };
}

/** What a file is called when nobody has said and its name doesn't tell. */
const PLAIN_KIND = "document";

/**
 * Opens a laptop's file without waiting for the person, and says whether it did. They let this laptop's files do so
 * before it was added, the checks read all of it and found nothing, and neither its kind nor its name suggests
 * something only they may open. `clean` alone leaves out every photo, scan and PDF with a picture, since no check can
 * vouch for those.
 */
function openByItself(sql: Sql, sha256: string, now: number): boolean {
  const file = getFile(sql, sha256);
  if (!file || file.confirmedAt !== null || file.checks !== "clean" || file.uploadedBy === null) return false;
  const connection = connectionOf(sql, file.uploadedBy);
  if (connection?.kind !== "cli" || connection.filesOpenSince === undefined) return false;
  // One added before the person said so, and only read now, was never part of what they agreed to.
  if ((file.uploadedAt ?? 0) < connection.filesOpenSince) return false;
  const name = file.name ?? "";
  const kind = file.kind ?? likelyKind(name) ?? PLAIN_KIND;
  if (kind === "photo" || isVaultKind(kind) || namesPrivate(name)) return false;
  confirm(sql, file, kind, now, true);
  sql.all("UPDATE files SET openedBy = ? WHERE sha256 = ?", connection.id, sha256);
  return true;
}

export function insertFile(sql: Sql, row: FileRow): void {
  sql.all(
    `INSERT INTO files (${CURRENT}, encrypted) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    row.sha256,
    row.r2Key,
    row.mime,
    row.bytes,
    row.pages,
    row.class,
    row.checks,
    row.findings,
    row.kind,
    row.confirmedAt,
    row.noteId,
    row.rev,
    row.pipelineVersion,
    row.uploadedBy,
    row.path,
    row.name,
    row.uploadedAt,
    row.sharedAt,
    row.shares,
    row.textRead,
    row.textConsent,
    row.deletedBy,
    row.pageImages,
    row.reading,
    row.openedBy,
  );
}

export interface Upload {
  readonly sha256: string;
  readonly r2Key: string;
  readonly mime: string;
  readonly bytes: number;
  readonly text: string | undefined;
  readonly kind?: string;
  readonly name?: string;
}

export type Uploaded =
  | {
      readonly file: FileView | undefined;
      readonly note?: MutationResult;
      readonly sidecar?: string;
    }
  | Forbidden
  | { readonly error: string };

export function recordUpload(sql: Sql, key: Uint8Array, upload: Upload, ctx: Context): Uploaded {
  const kind = upload.kind;
  const refused = refuseUpload(ctx, kind);
  if (refused) return refused;
  try {
    return sql.transaction((): Uploaded => {
      const existing = getFile(sql, upload.sha256);
      if (existing) {
        const undecided = existing.confirmedAt === null || existing.openedBy !== null;
        if (ctx.connection === undefined && kind !== undefined && undecided)
          confirm(sql, existing, kind, ctx.now, true);
        const sidecar = placed(sql, existing, upload.name, ctx);
        return withSidecar(
          { file: viewFile(ctx.connection, getFile(sql, upload.sha256) ?? existing) },
          sidecar,
        );
      }
      const passport = upload.text === undefined ? undefined : parsePassport(upload.text, ctx.now);
      const scanned = upload.text === undefined ? [] : scan(upload.text);
      const findings = passport && !scanned.includes("mrz") ? (["mrz", ...scanned] as const) : scanned;
      const checks: Checks =
        upload.text === undefined ? "unreadable" : findings.length > 0 ? "found" : "clean";
      const confirmedAt = ctx.connection === undefined && kind !== undefined ? ctx.now : null;
      const written = passport && writePassport(sql, key, upload.sha256, passport, ctx);
      const row: FileRow = {
        sha256: upload.sha256,
        r2Key: upload.r2Key,
        mime: upload.mime,
        bytes: upload.bytes,
        pages: null,
        class: classOf({ checks, kind: kind ?? null, confirmedAt }),
        checks,
        findings: toJson(findings),
        kind: kind ?? null,
        confirmedAt,
        noteId: written?.noteId ?? null,
        rev: 0,
        pipelineVersion: extracts(upload.mime) ? 0 : PIPELINE,
        uploadedBy: ctx.actor,
        path: null,
        name: null,
        uploadedAt: ctx.now,
        sharedAt: null,
        shares: 0,
        textRead: 0,
        textConsent: confirmedAt === null ? 0 : 1,
        deletedBy: null,
        pageImages: null,
        reading: null,
        openedBy: null,
      };
      insertFile(sql, row);
      followUp(sql, row);
      const sidecar = placed(sql, row, upload.name, ctx);
      openByItself(sql, row.sha256, ctx.now);
      const file = viewFile(ctx.connection, getFile(sql, row.sha256) ?? row);
      const seesNote = canSee(ctx.connection, PASSPORT_NOTE);
      return withSidecar(written && seesNote ? { file, note: written.result } : { file }, sidecar);
    });
  } catch (error) {
    if (!(error instanceof NotWritten)) throw error;
    const { result } = error;
    const why = result.status === "invalid" ? result.issues.map((issue) => issue.message).join(" ") : "";
    return { error: `This file's note couldn't be written. ${why}`.trim() };
  }
}

const withSidecar = <U extends { readonly file: FileView | undefined }>(
  uploaded: U,
  sidecar: string | undefined,
) => (sidecar === undefined ? uploaded : { ...uploaded, sidecar });

function cleanName(name: string): string | undefined {
  const base = (name.normalize("NFC").split(/[/\\]/).at(-1) ?? "").replaceAll(/[\p{Cc}\p{Cf}]/gu, "").trim();
  return base === "" ? undefined : [...base].slice(0, 200).join("");
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  [WORD]: "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

const UNORGANIZED = "unorganized";

function placed(
  sql: Sql,
  file: Pick<FileRow, "sha256" | "mime" | "path" | "name" | "uploadedAt" | "deletedBy">,
  filename: string | undefined,
  ctx: Context,
  existingUpload?: true,
): string | undefined {
  const name = filename === undefined ? undefined : cleanName(filename);
  if (file.name === null && name !== undefined)
    sql.all("UPDATE files SET name = ? WHERE sha256 = ?", name, file.sha256);
  let path = file.path;
  if (path === null) {
    const stem = `upload-${new Date(file.uploadedAt ?? ctx.now).toISOString().slice(0, 10)}-${file.sha256.slice(0, 12)}`;
    const extension = EXTENSIONS[mediaType(file.mime)] ?? "bin";
    const used = usedPaths(sql);
    path = `${UNORGANIZED}/files/${stem}.${extension}`;
    for (let n = 2; findClash(used, path) !== undefined; n++)
      path = `${UNORGANIZED}/files/${stem}-${n}.${extension}`;
    sql.all("UPDATE files SET path = ? WHERE sha256 = ?", path, file.sha256);
  }
  const found = sidecarOf(sql, path);
  if (found) return canSee(ctx.connection, found) ? found.id : undefined;
  const stem = path.slice(path.lastIndexOf("/") + 1, path.lastIndexOf("."));
  const id = ulid(ctx.now);
  const adjacent = path.slice(0, path.lastIndexOf("/files/") + 1) + `${stem}.md`;
  const notePath = existingUpload ? freeAt(sql, adjacent, id) : adjacent;
  const raw = [
    "---",
    `id: ${id}`,
    "type: Document",
    "title: Uploaded document",
    `file: ${relationTo(notePath, path)}`,
    "---",
    "",
  ].join("\n");
  const result = mutate(
    sql,
    { op: "create", path: notePath, raw, class: "sensitive", ...(existingUpload && { existingUpload }) },
    ctx,
  );
  if (!kept(result)) throw new NotWritten(result);
  if (result.status === "applied" && file.deletedBy !== null)
    sql.all("UPDATE files SET deletedBy = NULL WHERE sha256 = ?", file.sha256);
  return result.status === "applied" && canSee(ctx.connection, SIDECAR) ? id : undefined;
}

export function placeExistingUploads(sql: Sql): void {
  const uploads = sql.all<{ sha256: string; path: string | null }>("SELECT sha256, path FROM files");
  if (uploads.length === 0) return;

  // Older tombstones only have a relative file path. Preserve the attachment now, before a new sidecar moves it.
  const files = new Map(
    uploads.flatMap(({ path, sha256 }) => (path === null ? [] : [[pathKey(path), sha256] as const])),
  );
  const live = new Set<string>();
  const hidden = new Map<string, string>();
  const sidecars = sql.all<Pick<NoteRow, "id" | "path" | "fm" | "deletedAt">>(
    "SELECT id, path, fm, deletedAt FROM notes WHERE fm ->> '$.file' IS NOT NULL ORDER BY deletedAt",
  );
  for (const sidecar of sidecars) {
    const path = attachmentPath(sidecar);
    const sha256 = path === undefined ? undefined : files.get(pathKey(path));
    if (sha256 === undefined) continue;
    if (sidecar.deletedAt === null) live.add(sha256);
    else {
      sql.all("UPDATE notes SET deletedFile = ? WHERE id = ?", sha256, sidecar.id);
      hidden.set(sha256, sidecar.id);
    }
  }
  for (const [sha256, sidecar] of hidden)
    if (!live.has(sha256)) sql.all("UPDATE files SET deletedBy = ? WHERE sha256 = ?", sidecar, sha256);
  // A file whose old sidecar was purged is still a live upload, just like one that never had a sidecar.
  // Read only the columns that exist at this migration, never `getFile` (which selects columns later migrations add).
  const ctx = { actor: "migration", now: Date.now() };
  for (const { sha256 } of uploads) {
    if (live.has(sha256) || hidden.has(sha256)) continue;
    const [file] = sql.all<Pick<FileRow, "sha256" | "mime" | "path" | "name" | "uploadedAt" | "deletedBy">>(
      "SELECT sha256, mime, path, name, uploadedAt, deletedBy FROM files WHERE sha256 = ?",
      sha256,
    );
    if (file) placed(sql, file, undefined, ctx, true);
  }
}

const SIDECAR = { class: "sensitive", type: "Document" } as const;

function sidecarOf(sql: Sql, path: string) {
  const key = pathKey(path);
  const notes = sql.all<{ id: string; path: string; fm: string }>(
    "SELECT id, path, fm FROM notes WHERE deletedAt IS NULL AND type = 'Document'",
  );
  for (const note of notes) {
    const file = attachmentPath(note);
    if (file !== undefined && pathKey(file) === key) return getNote(sql, note.id);
  }
  return undefined;
}

function writePassport(
  sql: Sql,
  key: Uint8Array,
  sha256: string,
  passport: Passport,
  ctx: Context,
): { readonly result: MutationResult; readonly noteId: string | null } {
  const issuer = passport.issuer.toLowerCase();
  const name = passportSecret(passport, sha256);
  const id = ulid(ctx.now);
  const raw = [
    "---",
    `id: ${id}`,
    "type: IdDocument",
    `title: ${JSON.stringify(`Passport, ${passport.issuer}`)}`,
    "kind: passport",
    `issuer: ${JSON.stringify(passport.issuer)}`,
    `number: ${JSON.stringify(`secret:${name}`)}`,
    ...(passport.surname === "" ? [] : [`surname: ${JSON.stringify(passport.surname)}`]),
    ...(passport.givenNames === "" ? [] : [`given_names: ${JSON.stringify(passport.givenNames)}`]),
    ...(passport.nationality === "" ? [] : [`nationality: ${JSON.stringify(passport.nationality)}`]),
    `birth_date: ${passport.birthDate}`,
    ...(passport.sex === "" ? [] : [`sex: ${passport.sex}`]),
    `expires: ${passport.expires}`,
    "---",
    "",
  ].join("\n");
  const path = `identity/passport-${issuer}-${passport.expires}.md`;
  let result: MutationResult;
  try {
    result = sql.transaction(() => {
      // Base64 text rather than a BLOB: the engines return blobs as different types, and nothing reads it back
      // but the fill path.
      const added =
        sql.all(
          `INSERT INTO secrets (name, ciphertext, policy, domain) VALUES (?, ?, 'ask', NULL)
           ON CONFLICT (name) DO NOTHING RETURNING name`,
          name,
          Buffer.from(seal(key, Buffer.from(passport.number), `secret:${name}`)).toString("base64"),
        ).length > 0;
      const created = mutate(sql, { op: "create", path, raw, class: "sensitive" }, ctx);
      if (!kept(created)) throw new NotWritten(created);
      if (created.status === "proposed" && added)
        sql.all("UPDATE secrets SET proposalId = ? WHERE name = ?", created.proposalId, name);
      return created;
    });
  } catch (error) {
    if (!(error instanceof NotWritten)) throw error;
    result = error.result;
  }
  return { result, noteId: result.status === "applied" ? id : null };
}

export function forgetProposed(sql: Sql, proposalId: string): void {
  const secrets = sql.all<{ name: string }>("SELECT name FROM secrets WHERE proposalId = ?", proposalId);
  for (const { name } of secrets) {
    const ref = `secret:${name}`;
    const names = ({ text }: { text: string }) => namesSecret(text, ref);
    const named =
      sql.all<{ text: string }>("SELECT raw AS text FROM notes WHERE instr(raw, ?) > 0", ref).some(names) ||
      sql
        .all<{ text: string }>(
          `SELECT patch || char(10) || coalesce(action, '') AS text FROM proposals
           WHERE status = 'open' AND instr(patch || char(10) || coalesce(action, ''), ?) > 0`,
          ref,
        )
        .some(names);
    if (!named) sql.all("DELETE FROM secrets WHERE name = ?", name);
  }
}

function namesSecret(text: string, ref: string): boolean {
  for (let at = text.indexOf(ref); at !== -1; at = text.indexOf(ref, at + 1))
    if (!/[a-z0-9._-]/.test(text[at + ref.length] ?? "")) return true;
  return false;
}

const passportSecret = (passport: Passport, sha256: string) =>
  `passport.${passport.issuer.toLowerCase()}.${sha256.slice(0, 12)}`;

const kept = (result: MutationResult) => result.status === "applied" || result.status === "proposed";

class NotWritten extends Error {
  readonly result: MutationResult;
  constructor(result: MutationResult) {
    super("not written");
    this.result = result;
  }
}

export type Classified =
  | { readonly file: FileView | undefined }
  | { readonly status: "needsApproval"; readonly challenge: string }
  | Forbidden
  | { readonly error: string };

const kindPlan = (file: FileRow, kind: string) => ({
  kind: { sha256: file.sha256, kind, from: file.class, rev: file.rev },
});

export const kindHash = (file: FileRow, kind: string): string =>
  createHash("sha256")
    .update(canonical(kindPlan(file, kind)))
    .digest("base64url");

export function classifyFile(
  sql: Sql,
  sha256: string,
  kind: string,
  ctx: Context,
  signed?: { readonly challenge: string; readonly signature: Signature },
): Classified {
  if (ctx.connection !== undefined)
    return { status: "forbidden", reason: "Only you can say what a file is." };
  if (!KIND.test(kind)) return { error: `kind must look like "transcript" (was "${kind}").` };
  return sql.transaction((): Classified => {
    const file = getFile(sql, sha256);
    if (!file || file.deletedBy !== null) return { error: "No such file." };
    const next = classOf({ checks: file.checks, kind, confirmedAt: ctx.now });
    const after = { class: next, textRead: file.textRead === 1 ? 2 : file.textRead };
    const loosens = file.confirmedAt !== null && reach(after) < reach(file);
    if (loosens) {
      const challenge = kindHash(file, kind);
      if (!signed) return { status: "needsApproval", challenge };
      if (signed.challenge !== challenge) return { error: "This file changed since you signed. Sign again." };
      if (!recordCheck(sql, challenge, kindPlan(file, kind), signed.signature, ctx.now))
        return { error: "This passkey signature was already used." };
    }
    return confirm(sql, file, kind, ctx.now, file.confirmedAt === null || loosens);
  });
}

function confirm(
  sql: Sql,
  file: FileRow,
  kind: string,
  now: number,
  consents: boolean,
): { file: FileView | undefined } {
  const textConsent = consents ? 1 : file.textConsent;
  const textRead = textConsent === 1 && file.textRead === 1 ? 2 : file.textRead;
  const next: FileRow = {
    ...file,
    kind,
    confirmedAt: now,
    rev: file.rev + 1,
    textRead,
    textConsent,
    openedBy: null,
  };
  const updated = { ...next, class: classOf(next) };
  sql.all(
    "UPDATE files SET kind = ?, confirmedAt = ?, class = ?, rev = rev + 1, textRead = ?, textConsent = ?, openedBy = NULL WHERE sha256 = ?",
    kind,
    now,
    updated.class,
    textRead,
    textConsent,
    file.sha256,
  );
  followUp(sql, updated, file.class);
  return { file: viewFile(undefined, updated) };
}

export const showable = (file: Pick<FileRow, "mime" | "class">) =>
  isImage(file.mime) || (isPdf(file.mime) && (file.class === "unclassified" || file.class === "vault"));

const sharePlan = (file: FileRow) => ({ share: { sha256: file.sha256, shares: file.shares } });

export const shareHash = (file: FileRow): string =>
  createHash("sha256")
    .update(canonical(sharePlan(file)))
    .digest("base64url");

export function shareFile(
  sql: Sql,
  sha256: string,
  on: boolean,
  ctx: Context,
  signed?: { readonly challenge: string; readonly signature: Signature },
): Classified {
  if (ctx.connection !== undefined)
    return { status: "forbidden", reason: "Only you can let agents see a file." };
  return sql.transaction((): Classified => {
    const file = getFile(sql, sha256);
    if (!file || file.deletedBy !== null) return { error: "No such file." };
    if (!showable(file)) return { error: "Only a photo or a scan can be shown to your agents." };
    if (on === (file.sharedAt !== null)) return { file: viewFile(undefined, file) };
    if (on) {
      const challenge = shareHash(file);
      if (!signed) return { status: "needsApproval", challenge };
      if (signed.challenge !== challenge) return { error: "This file changed since you signed. Sign again." };
      if (!recordCheck(sql, challenge, sharePlan(file), signed.signature, ctx.now))
        return { error: "This passkey signature was already used." };
    }
    sql.all(
      "UPDATE files SET sharedAt = ?, shares = shares + 1 WHERE sha256 = ?",
      on ? ctx.now : null,
      sha256,
    );
    return { file: viewFile(undefined, getFile(sql, sha256) ?? file) };
  });
}

/** The photo types a model reads, and the largest it takes (Claude's per-image limit). */
const READABLE: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

interface PhotoBase {
  readonly id: string;
  readonly path: string;
  readonly rev: number;
  readonly uploaded: string | null;
  readonly mime: string;
  readonly unreadable?: string;
}

export type PhotoView =
  | (PhotoBase & { readonly shared: false })
  | (PhotoBase & {
      readonly shared: true;
      readonly bytes: number;
      readonly kind: string | null;
      readonly class: FileClass;
      readonly found: ReadonlyArray<Finding>;
      readonly note: string | null;
    });

const unreadableBy = (
  file: Pick<FileRow, "mime" | "bytes" | "pageImages">,
): "type" | "size" | "pages" | undefined =>
  isPdf(file.mime)
    ? file.pageImages === 0
      ? "pages"
      : undefined
    : !READABLE.has(mediaType(file.mime))
      ? "type"
      : file.bytes > PHOTO_MAX_BYTES
        ? "size"
        : undefined;

const NO_PAGE_IMAGES = "This scan's pages aren't images Kipi can hand over. Ask the person what it shows.";

export function photoUnreadable(file: Pick<FileRow, "mime" | "bytes" | "pageImages">): string | undefined {
  const why = unreadableBy(file);
  if (why === undefined) return undefined;
  switch (why) {
    case "type":
      return "Models don't read this kind of picture. Ask the person what it shows.";
    case "size":
      return "It's larger than the 5 MB a model takes. Ask the person what it shows.";
    case "pages":
      return NO_PAGE_IMAGES;
    default: {
      const unknown: never = why;
      return unknown;
    }
  }
}

function photoOf(sql: Sql, connection: Connection, noteId: string) {
  if (!connection.sensitive) return undefined;
  const note = getNote(sql, noteId);
  if (!note || note.deletedAt !== null || !canSee(connection, note)) return undefined;
  const file = fileOf(sql, note);
  return file && showable(file) && fileReaches(connection, file, sql) ? { note, file } : undefined;
}

export function fileOf(sql: Sql, note: NoteRow): FileRow | undefined {
  const path = attachmentPath(note);
  if (path === undefined) return undefined;
  const [exact] = sql.all<FileRow>(`SELECT ${CURRENT} FROM files WHERE path = ? AND deletedBy IS NULL`, path);
  if (exact) return exact;
  const key = pathKey(path);
  return sql
    .all<FileRow>(`SELECT ${CURRENT} FROM files WHERE path IS NOT NULL AND deletedBy IS NULL`)
    .find((row) => pathKey(row.path ?? "") === key);
}

function photoView(sql: Sql, connection: Connection, note: NoteRow, file: FileRow): PhotoView {
  const base = {
    id: note.id,
    path: note.path,
    rev: note.rev,
    uploaded: file.uploadedAt === null ? null : new Date(file.uploadedAt).toISOString().slice(0, 10),
    mime: mediaType(file.mime),
  };
  const unreadable = photoUnreadable(file);
  if (file.sharedAt === null)
    return { ...base, shared: false, ...(unreadable !== undefined && { unreadable }) };
  const parsed = file.noteId === null ? undefined : getNote(sql, file.noteId);
  return {
    ...base,
    shared: true,
    bytes: file.bytes,
    kind: file.kind,
    class: file.class,
    found: fromJson(file.findings),
    note: parsed && parsed.deletedAt === null && canSee(connection, parsed) ? parsed.id : null,
    ...(unreadable !== undefined && { unreadable }),
  };
}

export function unorganizedPhotos(sql: Sql, connection: Connection): Array<PhotoView> {
  return sql
    .all<{ id: string }>(
      "SELECT id FROM notes WHERE deletedAt IS NULL AND type = 'Document' AND path LIKE ? ORDER BY path",
      `${UNORGANIZED}/%`,
    )
    .flatMap(({ id }) => {
      const photo = photoOf(sql, connection, id);
      return photo ? [photoView(sql, connection, photo.note, photo.file)] : [];
    })
    .toSorted((a, b) => (a.uploaded ?? "").localeCompare(b.uploaded ?? ""));
}

export function photoFor(
  sql: Sql,
  connection: Connection,
  noteId: string,
): { readonly view: PhotoView; readonly file: FileRow } | { readonly error: string } {
  const photo = photoOf(sql, connection, noteId);
  if (!photo) return { error: `No photo's note with id ${noteId}.` };
  const unreadable = photoUnreadable(photo.file);
  if (unreadable !== undefined) return { error: unreadable };
  const view = photoView(sql, connection, photo.note, photo.file);
  if (!view.shared)
    return {
      error:
        'The person hasn\'t let you see this photo. Ask them to open it on the site and turn on "Let your Claude see it".',
    };
  return { view, file: photo.file };
}

export interface PhotoImage {
  readonly data: string;
  readonly mimeType: string;
}

const SCAN_PAGES = 8;
const SCAN_MAX_BYTES = 20 * 1024 * 1024;

export function photoImages(
  mime: string,
  bytes: Uint8Array,
): { readonly images: ReadonlyArray<PhotoImage>; readonly left?: string } | { readonly error: string } {
  if (!isPdf(mime))
    return { images: [{ data: Buffer.from(bytes).toString("base64"), mimeType: mediaType(mime) }] };
  const found = pdfJpegs(bytes, SCAN_PAGES + 1);
  const pages = found.slice(0, SCAN_PAGES);
  if (pages.length === 0) return { error: NO_PAGE_IMAGES };
  if (
    pages.some((page) => page.length > PHOTO_MAX_BYTES) ||
    pages.reduce((sum, page) => sum + page.length, 0) > SCAN_MAX_BYTES
  )
    return { error: "This scan is larger than a model takes in one answer. Ask the person what it shows." };
  return {
    images: pages.map((page) => ({ data: Buffer.from(page).toString("base64"), mimeType: "image/jpeg" })),
    ...(found.length > SCAN_PAGES && {
      left: `This scan has more than ${SCAN_PAGES} page images; these are its first ${SCAN_PAGES}. Ask the person for what the rest say.`,
    }),
  };
}

const FILE_TOKEN = /^brf_([0-9a-f]{1,128})_([\w-]{43})$/;
const FILE_TOKEN_MS = 60_000;

const fileTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export const fileTokenBase = (token: string): string | undefined => FILE_TOKEN.exec(token)?.[1];

export type FileToken =
  | { readonly token: string; readonly expiresAt: number }
  | { readonly status: "needsPasskey" }
  | Forbidden
  | { readonly error: string };

export function mintFileToken(
  sql: Sql,
  baseId: string,
  sha256: string,
  ctx: Context,
  opts: { readonly origin: string; readonly passkey: boolean },
): FileToken {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Files open only on the site." };
  if (!/^[0-9a-f]{1,128}$/.test(baseId)) throw new Error(`Not a record id: ${baseId}`);
  if (!/^https?:\/\/[^/?#\s]+$/.test(opts.origin)) return { error: "Not a site origin." };
  const file = getFile(sql, sha256);
  if (!file || file.deletedBy !== null) return { error: "No such file." };
  if ((file.class === "unclassified" || file.class === "vault") && !opts.passkey)
    return { status: "needsPasskey" };
  const token = `brf_${baseId}_${randomBytes(32).toString("base64url")}`;
  const expiresAt = ctx.now + FILE_TOKEN_MS;
  sql.transaction(() => {
    sql.all("DELETE FROM file_tokens WHERE expiresAt <= ?", ctx.now);
    sql.all(
      "INSERT INTO file_tokens (hash, sha256, origin, expiresAt) VALUES (?, ?, ?, ?)",
      fileTokenHash(token),
      sha256,
      opts.origin,
      expiresAt,
    );
  });
  return { token, expiresAt };
}

export function takeFileToken(
  sql: Sql,
  token: string,
  now: number,
): { readonly file: FileRow; readonly origin: string } | undefined {
  if (!FILE_TOKEN.test(token)) return undefined;
  return sql.transaction(() => {
    const [row] = sql.all<{ sha256: string; origin: string; expiresAt: number }>(
      "DELETE FROM file_tokens WHERE hash = ? RETURNING sha256, origin, expiresAt",
      fileTokenHash(token),
    );
    if (!row || row.expiresAt <= now) return undefined;
    const file = getFile(sql, row.sha256);
    return file?.deletedBy === null ? { file, origin: row.origin } : undefined;
  });
}

const cleared = <F extends Pick<FileRow, "class">>(file: F): file is F & { class: "normal" | "sensitive" } =>
  file.class === "normal" || file.class === "sensitive";

export const textClass = (file: Pick<FileRow, "class" | "textRead">): "normal" | "sensitive" | undefined =>
  cleared(file) ? file.class : file.class === "unclassified" && file.textRead === 2 ? "sensitive" : undefined;

const reach = (file: Pick<FileRow, "class" | "textRead">) => RANK[textClass(file) ?? file.class];

/**
 * Moves the files already called an ID, in any words, into the vault, as saying so now does. It only ever tightens:
 * their text leaves search, and what the person let an agent see stays as they chose.
 */
export function lockIdentityFiles(sql: Sql): void {
  const files = sql
    .all<FileRow>(`SELECT ${COLUMNS} FROM files WHERE class <> 'vault' AND kind IS NOT NULL`)
    .filter((file) => file.kind !== null && isVaultKind(file.kind));
  for (const { sha256, rev } of files) {
    sql.all("UPDATE files SET class = 'vault', rev = rev + 1 WHERE sha256 = ?", sha256);
    putFileChunks(sql, sha256, rev + 1, []);
  }
}

/** Has the Word files added before Kipi could read one read now. */
export function readWordFiles(sql: Sql): void {
  for (const { sha256, rev } of sql.all<{ sha256: string; rev: number }>(
    "UPDATE files SET pipelineVersion = 0 WHERE lower(substr(mime, 1, ?)) = ? RETURNING sha256, rev",
    WORD.length,
    WORD,
  ))
    enqueue(sql, "file", fileOwner(sha256), rev);
}

function followUp(sql: Sql, file: FileRow, before: FileClass = file.class): void {
  if (!textClass(file) || file.class !== before) putFileChunks(sql, file.sha256, file.rev, []);
  if (needsJob(file)) enqueue(sql, "file", fileOwner(file.sha256), file.rev);
}

export const needsJob = (file: Pick<FileRow, "mime" | "class" | "pipelineVersion" | "textRead">): boolean =>
  (extracts(file.mime) || PLAIN.has(mediaType(file.mime))) &&
  (file.pipelineVersion < PIPELINE || textClass(file) !== undefined);

export const mayClear = (file: FileRow): boolean =>
  file.findings === "[]" &&
  cleared({ class: classOf({ checks: "clean", kind: file.kind, confirmedAt: file.confirmedAt }) });

export interface Extracted {
  readonly text: string | undefined;
  readonly pages: ReadonlyArray<string> | undefined;
  readonly more?: boolean;
  readonly ocr?: ReadonlyArray<OcrReading>;
  readonly pageImages?: boolean;
}

export interface OcrReading {
  readonly text: string;
  readonly printed: string;
}

/**
 * The passport in one image OCR read, keeping only what that image's printed zone says too: no check digit covers
 * a name, a country code or the sex, and OCR can misread one (`KARIN` for `KARIM`, `AUS` for `RUS`).
 */
function corroborated(image: OcrReading, now: number): Passport | undefined {
  const passport = parsePassport(image.text, now);
  if (!passport) return undefined;
  const printed = new Set(image.printed.toUpperCase().split(/[^A-Z]+/));
  const seen = (words: string) => words.split(" ").every((word) => word.length > 1 && printed.has(word));
  if (!seen(passport.issuer)) return undefined;
  const named = seen(passport.surname) && seen(passport.givenNames);
  return {
    ...passport,
    surname: named ? passport.surname : "",
    givenNames: named ? passport.givenNames : "",
    nationality: seen(passport.nationality) ? passport.nationality : "",
    sex: "",
  };
}

export function installFile(
  sql: Sql,
  key: Uint8Array,
  jobId: string,
  extracted: Extracted,
  vectors: ReadonlyArray<Uint8Array>,
  now: number,
): "installed" | "dropped" {
  return finishJob(sql, jobId, (job) => {
    const file = getFile(sql, job.noteId.slice("file:".length));
    if (!file) return;
    const { text, pages, more = false, ocr } = extracted;
    const passport =
      (text === undefined ? undefined : parsePassport(text, now)) ??
      ocr?.reduce<Passport | undefined>((found, image) => found ?? corroborated(image, now), undefined);
    const findings = [
      ...new Set<Finding>([
        ...fromJson(file.findings),
        ...(passport ? (["mrz"] as const) : []),
        ...(text === undefined ? [] : scan(text)),
        ...(ocr ?? []).flatMap((image) => scan(image.text, "ocr")),
      ]),
    ];
    const unreadText =
      text === undefined ||
      pages === undefined ||
      !pages.every((page) => text.includes(page)) ||
      isImage(file.mime) ||
      (isPdf(file.mime) && pages.some(needsReading)) ||
      (extracts(file.mime) && pages.every((page) => page.trim() === ""));
    const unread = unreadText || more;
    const checks: Checks =
      findings.length > 0
        ? "found"
        : unread
          ? "unreadable"
          : file.pipelineVersion < PIPELINE
            ? "clean"
            : file.checks;
    let noteId = file.noteId;
    const parsed =
      passport &&
      sql.all("SELECT 1 FROM secrets WHERE name = ?", passportSecret(passport, file.sha256)).length > 0;
    if (passport && !parsed && noteId === null && file.uploadedBy !== null) {
      const connection = connectionOf(sql, file.uploadedBy);
      if (connection || !file.uploadedBy.startsWith("connection:")) {
        const ctx: Context = { actor: file.uploadedBy, now, ...(connection && { connection }) };
        noteId = writePassport(sql, key, file.sha256, passport, ctx).noteId;
      }
    }
    const textRead = !more || unreadText || findings.length > 0 ? 0 : file.textConsent === 1 ? 2 : 1;
    const pageImages = extracted.pageImages === undefined ? file.pageImages : extracted.pageImages ? 1 : 0;
    const next: FileRow = {
      ...file,
      checks,
      findings: toJson(findings),
      noteId,
      textRead,
      pageImages,
    };
    const updated = {
      ...next,
      class: classOf(next),
      pipelineVersion: PIPELINE,
      pages: pages?.length ?? null,
    };
    sql.all(
      `UPDATE files SET checks = ?, findings = ?, class = ?, noteId = ?, pipelineVersion = ?, pages = ?,
         textRead = ?, pageImages = ?
       WHERE sha256 = ?`,
      updated.checks,
      updated.findings,
      updated.class,
      updated.noteId,
      updated.pipelineVersion,
      updated.pages,
      updated.textRead,
      updated.pageImages,
      file.sha256,
    );
    // Its text goes into search with the reading that follows, as when a person says what a file is.
    if (openByItself(sql, file.sha256, now)) return;
    const family = textClass(updated);
    if (!family || pages === undefined) return putFileChunks(sql, file.sha256, file.rev, []);
    putFileChunks(
      sql,
      file.sha256,
      file.rev,
      chunkFile(file, pages).map((chunk, i) => {
        const vector = vectors[i];
        return { ...chunk, family, ...(vector && { vector }) };
      }),
    );
  });
}

function reading(sql: Sql, file: Pick<FileRow, "sha256" | "rev">): "pending" | "failed" | undefined {
  const [job] = sql.all<{ status: string }>(
    "SELECT status FROM jobs WHERE kind = 'file' AND noteId = ? AND rev = ? ORDER BY rowid DESC LIMIT 1",
    fileOwner(file.sha256),
    file.rev,
  );
  return job === undefined ? undefined : job.status === "failed" ? "failed" : "pending";
}

export type AgentReach =
  | {
      readonly via: "text";
      readonly confirmed: boolean;
      readonly reading: "pending" | "failed" | "done";
      readonly pages: number;
      readonly whole: boolean;
    }
  | {
      readonly via: "photo";
      readonly scan: boolean;
      readonly shared: boolean;
      readonly unreadable?: "type" | "size" | "pages";
      readonly reading?: "pending" | "failed";
    }
  | { readonly via: "none"; readonly why: "secret" | "unsupported" };

export function agentReach(sql: Sql, file: FileRow): AgentReach {
  const job = reading(sql, file);
  if (textClass(file) !== undefined) {
    const [row] = sql.all<{ n: number }>(
      "SELECT count(*) AS n FROM chunks WHERE noteId = ?",
      fileOwner(file.sha256),
    );
    const pages = row?.n ?? 0;
    return {
      via: "text",
      confirmed: true,
      reading: pages > 0 ? "done" : (job ?? "done"),
      pages,
      whole: cleared(file),
    };
  }
  if (file.class !== "vault") {
    const confirmed = file.confirmedAt !== null && file.textConsent === 1;
    if (job !== undefined && !isImage(file.mime))
      return { via: "text", confirmed, reading: job, pages: 0, whole: file.textRead === 0 };
    if (file.checks === "clean" || file.textRead === 1)
      return { via: "text", confirmed: false, reading: "done", pages: 0, whole: file.textRead === 0 };
  }
  if (showable(file)) {
    const pdf = isPdf(file.mime);
    const unreadable = unreadableBy(file);
    const waiting = pdf && file.pipelineVersion === 0 && file.pageImages === null ? job : undefined;
    return {
      via: "photo",
      scan: pdf,
      shared: file.sharedAt !== null,
      ...(unreadable !== undefined && { unreadable }),
      ...(waiting !== undefined && { reading: waiting }),
    };
  }
  return { via: "none", why: file.class === "vault" ? "secret" : "unsupported" };
}

export const fileReaches = (connection: Connection | undefined, file: FileRow, sql?: Sql): boolean =>
  file.deletedBy === null &&
  (!connection || connection.sensitive || textClass(file) === "normal") &&
  (!connection?.selection || (!!sql && namedFiles(sql, principalOf(connection)).has(file.sha256)));

export const FILE_TEXT_CHARS = 40_000;

const WHITESPACE = /\s/;
const WORD_REACH = 200;

const MIN_CUT = 1_000;

export interface FilePage {
  readonly page: number;
  readonly text: string;
  readonly cut?: true;
}

export function fileText(
  sql: Sql,
  connection: Connection | undefined,
  file: FileRow,
  room: number = FILE_TEXT_CHARS,
  range?: { readonly from?: number; readonly to?: number },
): { readonly pages: ReadonlyArray<FilePage>; readonly left: number } | undefined {
  if (!cleared(file) || !fileReaches(connection, file, sql)) return undefined;
  const owner = fileOwner(file.sha256);
  const all = sql.all<{ id: number; page: number }>(
    "SELECT id, page FROM chunks WHERE noteId = ? AND family = ? ORDER BY page",
    owner,
    file.class,
  );
  const numbers = range
    ? all.filter(
        ({ page }) =>
          (range.from === undefined || page >= range.from) && (range.to === undefined || page <= range.to),
      )
    : all;
  const pages: Array<FilePage> = [];
  let left = room;
  for (const { id, page } of numbers) {
    if (left <= 0) break;
    // At most one character past the room (SQLite counts code points, each at least one of JavaScript's units), so a
    // one-page upload of many megabytes is never copied into the Worker to hand out its first 40,000 characters.
    const [row] = sql.all<{ text: string }>(
      "SELECT substr(text, 1, ?) AS text FROM chunks WHERE id = ?",
      left + 1,
      id,
    );
    if (!row) continue;
    if (row.text.length <= left) {
      pages.push({ page, text: row.text });
      left -= row.text.length;
      continue;
    }
    if (left < MIN_CUT) break;
    const cut = row.text.slice(0, left);
    const floor = Math.max(0, cut.length - WORD_REACH);
    let end = cut.length;
    while (end > floor && !WHITESPACE.test(cut[end - 1] ?? "")) end--;
    const found = end > floor;
    if (found) while (end > 0 && WHITESPACE.test(cut[end - 1] ?? "")) end--;
    // No space near the room's end: stop at the room, never inside a character written as two.
    const text = found && end > 0 ? cut.slice(0, end) : cut.replace(/[\uD800-\uDBFF]$/, "");
    pages.push({ page, text, cut: true });
    break;
  }
  const whole = pages.filter((page) => !page.cut).length;
  return { pages, left: numbers.length - whole };
}

export interface FileWords {
  readonly pages: ReadonlyArray<{ readonly page: number; readonly text: string }>;
  readonly reach: AgentReach;
}

/** The most of a file's text one answer holds: what Kipi reads of any PDF or Word file (`TEXT_MAX` in word.ts). */
const WORDS_CHARS = 4_000_000;

/** What Kipi read in a file, page by page, which is what agents are given of it. For the person alone. */
export function fileWords(
  sql: Sql,
  sha256: string,
  ctx: Context,
  passkey: boolean,
): FileWords | { readonly status: "needsPasskey" } | Forbidden | { readonly error: string } {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you see this." };
  const file = getFile(sql, sha256);
  if (!file || file.deletedBy !== null) return { error: "No such file." };
  // As its pages are: a file that isn't cleared opens only after a passkey check.
  if (!cleared(file) && !passkey) return { status: "needsPasskey" };
  const pages: Array<{ page: number; text: string }> = [];
  let room = WORDS_CHARS;
  for (const { id, page } of sql.all<{ id: number; page: number }>(
    "SELECT id, page FROM chunks WHERE noteId = ? ORDER BY page",
    fileOwner(sha256),
  )) {
    if (room <= 0) break;
    const [row] = sql.all<{ text: string }>(
      "SELECT substr(text, 1, ?) AS text FROM chunks WHERE id = ?",
      room,
      id,
    );
    pages.push({ page, text: row?.text ?? "" });
    room -= row?.text.length ?? 0;
  }
  return { pages, reach: agentReach(sql, file) };
}

export function retryFile(
  sql: Sql,
  sha256: string,
  ctx: Context,
): { readonly retried: boolean } | Forbidden | { readonly error: string } {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you can ask for that." };
  return sql.transaction(() => {
    const file = getFile(sql, sha256);
    if (!file || file.deletedBy !== null) return { error: "No such file." };
    if (reading(sql, file) !== "failed") return { retried: false };
    sql.all("DELETE FROM jobs WHERE kind = 'file' AND noteId = ?", fileOwner(sha256));
    enqueue(sql, "file", fileOwner(sha256), file.rev);
    filesChanged(sql);
    return { retried: true };
  });
}
