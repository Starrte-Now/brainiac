import { Database } from "bun:sqlite";

import { createHash } from "node:crypto";

import { bunSql } from "@kipi/base/bun";
import {
  changesSince,
  classifyFile,
  connect,
  connectionOf,
  currentSeq,
  dataKey,
  getConnection,
  getFile,
  getNote,
  getNoteByPath,
  laptopChunks,
  laptopFiles,
  laptopFilesDigest,
  laptopFileText,
  migrate,
  mutate,
  overLimit,
  waitingPlans,
  PERSON,
  principalOf,
  readText,
  PIPELINE,
  putFileChunks,
  recordApproval,
  recordUpload,
  refuseUpload,
  restrict,
  savingInFolder,
  sealFile,
  serve,
} from "@kipi/base";
import type { Connection, Mutation, NoteClass, NoteRow, Principal, Sql } from "@kipi/base";
import type { PlanItem } from "@kipi/core";
import { emptyState, SyncClient } from "@kipi/sync";

import type { Connect } from "../src/daemon.ts";
import { Refused } from "../src/file-cloud.ts";
import type { FileCloud } from "../src/file-cloud.ts";

interface Peer {
  readonly on: Parameters<Connect>[0];
  open: boolean;
}

const BEFORE_GRADES = 30;

export function restoreBeforeGrades(sql: Sql) {
  sql.all("ALTER TABLE files DROP COLUMN openedBy");
  sql.all("ALTER TABLE connections DROP COLUMN opensFiles");
  sql.all("DROP TABLE kept_projects");
  sql.all("ALTER TABLE connections DROP COLUMN companies");
  sql.all("ALTER TABLE files DROP COLUMN reading");
  sql.all("ALTER TABLE files DROP COLUMN pageImages");
  sql.all("ALTER TABLE audit DROP COLUMN searched");
  sql.all("DROP TABLE last_searches");
  sql.all("ALTER TABLE changes DROP COLUMN sensitive");
  sql.all("ALTER TABLE approvals DROP COLUMN requesters");
  sql.all("ALTER TABLE connections DROP COLUMN directReads");
  sql.all("DROP INDEX audit_created");
  sql.all("ALTER TABLE audit DROP COLUMN createdNote");
  sql.all("ALTER TABLE audit DROP COLUMN successSeq");
  sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(BEFORE_GRADES));
}

export class TestRecord {
  readonly sql = bunSql(new Database(":memory:", { strict: true }));
  readonly #peers = new Set<Peer>();
  #now = Date.UTC(2026, 10, 14);
  #ids = 0;
  #signatures = 0;
  readonly #events = new Set<() => void>();

  reader: Principal;
  #actor = "laptop";

  constructor(reader: Principal = PERSON) {
    this.reader = reader;
    migrate(this.sql);
  }

  asConnection(sensitive = false): Connection {
    const { id } = connect(this.sql, { kind: "cli" }, this.#now);
    if (sensitive) this.sql.all("UPDATE connections SET sensitive = 1 WHERE id = ?", id);
    const connection = getConnection(this.sql, id)!;
    this.#actor = `connection:${id}`;
    this.reader = principalOf(connection);
    return connection;
  }

  restrict(connectionId: string, change: Parameters<typeof restrict>[2]): void {
    const result = restrict(this.sql, connectionId, change);
    if (!("connection" in result)) throw new Error(result.error);
    this.reader = principalOf(result.connection);
  }

  seed(
    id: string,
    path: string,
    body = "start\n",
    cls: "normal" | "sensitive" = "normal",
    title = path,
  ): void {
    const raw = `---\nid: ${id}\ntype: Note\ntitle: "${title}"\n---\n${body}`;
    mutate(this.sql, { op: "create", path, raw, class: cls }, { actor: "site", now: this.#now });
  }

  classify(id: string, cls: NoteClass): void {
    const before = currentSeq(this.sql);
    const baseRev = getNote(this.sql, id)?.rev ?? 0;
    mutate(this.sql, { op: "classify", noteId: id, baseRev, class: cls }, { actor: "site", now: this.#now });
    const pushed = changesSince(this.sql, before, this.reader);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message(pushed));
  }

  stale(id: string, path: string, raw: string, cls: NoteClass): void {
    mutate(this.sql, { op: "create", path, raw, class: cls }, { actor: "site", now: this.#now });
    this.sql.all("UPDATE notes SET class = ? WHERE id = ?", cls, id);
  }

  migrateGrades(): void {
    const before = currentSeq(this.sql);
    restoreBeforeGrades(this.sql);
    migrate(this.sql);
    const pushed = changesSince(this.sql, before, this.reader);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message(pushed));
  }

  move(id: string, path: string): void {
    const before = currentSeq(this.sql);
    const baseRev = getNote(this.sql, id)?.rev ?? 0;
    const moved = mutate(
      this.sql,
      { op: "move", noteId: id, baseRev, path },
      { actor: "site", now: this.#now },
    );
    if (moved.status !== "applied") throw new Error(JSON.stringify(moved));
    const pushed = changesSince(this.sql, before, this.reader);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message(pushed));
  }

  verify(id: string): void {
    const before = currentSeq(this.sql);
    const mutation = {
      op: "patch",
      noteId: id,
      baseRev: getNote(this.sql, id)?.rev ?? 0,
      ops: [{ op: "set", path: ["verified"], value: { by: "human", fields: ["title"] } }],
    } as const;
    const ctx = { actor: "site", now: this.#now };
    const held = mutate(this.sql, mutation, ctx);
    if (held.status !== "needsApproval") throw new Error(JSON.stringify(held));
    const approvalId = this.#sign(held.items);
    const done = mutate(this.sql, mutation, { ...ctx, approvalId });
    if (done.status !== "applied") throw new Error(JSON.stringify(done));
    const pushed = changesSince(this.sql, before, this.reader);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message(pushed));
  }

  waiting(): ReturnType<typeof waitingPlans> {
    return waitingPlans(this.sql);
  }

  approveWaiting(): void {
    const approvals = this.waiting().map((plan) => ({
      planHash: plan.planHash,
      approvalId: this.#sign(plan.items),
    }));
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message({ type: "approved", approvals }));
  }

  #sign(items: ReadonlyArray<PlanItem>): string {
    const signature = { credentialId: "passkey", counter: ++this.#signatures, assertion: "{}" };
    const approved = recordApproval(this.sql, items, signature, this.#now);
    if (!("approvalId" in approved)) throw new Error(approved.error);
    return approved.approvalId;
  }

  readonly blobs = new Map<string, Uint8Array>();
  /** How many times each file's bytes were sent here, by file name. */
  readonly saves: Array<string> = [];
  readonly opens: Array<string> = [];
  /** The files whose text was asked for. */
  readonly texts: Array<string> = [];

  get #key() {
    return dataKey(this.sql, { current: "a test vault key", previous: undefined });
  }

  #store(
    bytes: Uint8Array,
    name: string,
    mime: string,
    ctx: Parameters<typeof recordUpload>[3],
    kind?: string,
  ) {
    const { sha256 } = sealFile(this.#key, bytes);
    const full = this.blobs.has(sha256)
      ? undefined
      : overLimit(this.sql, ctx.now, { notes: 1, bytes: bytes.length });
    if (full !== undefined) throw new Refused(full);
    this.blobs.set(sha256, bytes);
    const upload = { sha256, r2Key: sha256, mime, bytes: bytes.length, text: readText(bytes, mime), name };
    const result = this.#telling(() =>
      recordUpload(this.sql, this.#key, { ...upload, ...(kind && { kind }) }, ctx),
    );
    if ("status" in result) throw new Refused(result.reason);
    if ("error" in result) throw new Refused(result.error);
    return { id: sha256, sidecar: result.sidecar };
  }

  /** The person's upload on the site. A `kind` confirms it, so it clears if the checks find nothing. */
  upload(text: string, kind?: string): { readonly id: string; readonly sidecar: string } {
    const ctx = { actor: "human", now: ++this.#now };
    const { id, sidecar } = this.#store(new TextEncoder().encode(text), "Nadia.txt", "text/plain", ctx, kind);
    if (sidecar === undefined) throw new Error("The upload made no note.");
    return { id, sidecar };
  }

  /** The record's job has read the file's text, as `installFile` leaves it. */
  reads(id: string, pages: ReadonlyArray<string>): void {
    this.#telling(() => {
      this.sql.all("UPDATE files SET pipelineVersion = ? WHERE sha256 = ?", PIPELINE, id);
      const { class: cls, kind, mime } = getFile(this.sql, id)!;
      if (cls !== "normal" && cls !== "sensitive") return;
      const chunks = laptopChunks(
        { id, class: cls, text: { reading: "", mime, kind } },
        pages.map((text, i) => ({ page: i + 1, text })),
      );
      putFileChunks(this.sql, id, 0, chunks);
    });
  }

  confirm(id: string, kind: string): void {
    const result = this.#telling(() =>
      classifyFile(this.sql, id, kind, { actor: "human", now: ++this.#now }),
    );
    if (!("file" in result)) throw new Error(JSON.stringify(result));
  }

  /** Runs a change and tells the open sockets, as the record does. */
  #telling<T>(change: () => T): T {
    const connection = connectionOf(this.sql, this.#actor);
    const digest = () => connection && laptopFilesDigest(this.sql, connection);
    const [before, files] = [currentSeq(this.sql), digest()];
    const result = change();
    const pushed = changesSince(this.sql, before, this.reader);
    for (const peer of this.#peers) {
      if (currentSeq(this.sql) > before) this.#later(peer, () => peer.on.message(pushed));
      if (digest() !== files) this.#later(peer, () => peer.on.message({ type: "files" }));
    }
    return result;
  }

  /** The site changes a note, and every open socket hears of it. */
  site(mutation: Mutation): void {
    const result = this.#telling(() => mutate(this.sql, mutation, { actor: "site", now: ++this.#now }));
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
  }

  delete(id: string): void {
    const baseRev = getNote(this.sql, id)?.rev ?? 0;
    const ctx = { actor: "human", now: ++this.#now };
    const result = this.#telling(() => mutate(this.sql, { op: "delete", noteId: id, baseRev }, ctx));
    if (result.status !== "applied") throw new Error(JSON.stringify(result));
  }

  cloud(keepsSensitive = false): FileCloud {
    const connection = () => {
      const found = connectionOf(this.sql, this.#actor);
      if (!found) throw new Error("Kipi refused this device's token.");
      return found;
    };
    return {
      list: async () => {
        const refused = refuseUpload({ actor: "", now: 0, connection: connection() }, undefined);
        return {
          files: laptopFiles(this.sql, connection(), keepsSensitive),
          ...(refused && "reason" in refused && { refused: refused.reason }),
        };
      },
      open: async (id) => {
        this.opens.push(id);
        const bytes = this.blobs.get(id);
        if (!bytes || !laptopFiles(this.sql, connection(), keepsSensitive).some((file) => file.id === id))
          return undefined;
        return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
      },
      text: async (id) => {
        this.texts.push(id);
        return laptopFileText(this.sql, connection(), keepsSensitive, id);
      },
      save: async ({ bytes, name }) => {
        this.saves.push(name);
        const ctx = { actor: this.#actor, connection: savingInFolder(connection()), now: ++this.#now };
        const mime = name.endsWith(".txt") ? "text/plain" : "application/octet-stream";
        return { id: this.#store(bytes, name, mime, ctx).id };
      },
    };
  }

  note(id: string): NoteRow | undefined {
    return getNote(this.sql, id);
  }

  byPath(path: string): NoteRow | undefined {
    return getNoteByPath(this.sql, path);
  }

  requireTitles(): void {
    const manifest =
      "schema_version: 1\ntypes:\n  Note:\n    version: 1\n    fields:\n      title: {kind: text, required: true}\n";
    this.sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", manifest);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message({ type: "manifest" }));
  }

  liveCount(): number {
    return this.sql.all<{ n: number }>("SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL")[0]?.n ?? 0;
  }

  nextEvent(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        this.#events.delete(done);
        resolve();
      };
      this.#events.add(done);
    });
  }

  #later(peer: Peer, deliver: () => void): void {
    setTimeout(() => {
      if (!peer.open) return;
      deliver();
      for (const done of this.#events) done();
    }, 0);
  }

  connections = 0;

  readonly connect: Connect = (on) => {
    this.connections++;
    const peer: Peer = { on, open: true };
    this.#peers.add(peer);
    this.#later(peer, () => on.open());
    return {
      send: (message) =>
        this.#later(peer, () => {
          const { replies, push } = serve(
            this.sql,
            message,
            { actor: this.#actor, now: ++this.#now },
            this.reader,
          );
          for (const reply of replies) this.#later(peer, () => peer.on.message(reply));
          const pushed = push?.(this.reader);
          if (pushed) for (const other of this.#peers) this.#later(other, () => other.on.message(pushed));
        }),
      close: () => {
        peer.open = false;
        this.#peers.delete(peer);
        on.close();
      },
    };
  };

  client(): SyncClient {
    const client: SyncClient = new SyncClient(emptyState(`peer-${++this.#ids}`), {
      send: (message) => link.send(message),
      newClientId: () => `peer-${++this.#ids}`,
      schemaVersion: 1,
      appVersion: "test",
    });
    const link = this.connect({
      open: () => client.connect(),
      message: (message) => client.receive(message),
      close: () => client.disconnect(),
    });
    return client;
  }
}
