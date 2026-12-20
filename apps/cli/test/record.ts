// A record for the daemon tests: the same `serve` the Base DO runs, on bun:sqlite, with links that deliver
// each message on a later turn of the event loop, like a socket. Other clients (the site, a phone) are real
// SyncClients on the same record.
import { Database } from "bun:sqlite";

import { bunSql } from "@kipi/base/bun";
import {
  changesSince,
  connect,
  currentSeq,
  getConnection,
  getNote,
  getNoteByPath,
  migrate,
  mutate,
  waitingPlans,
  PERSON,
  principalOf,
  recordApproval,
  restrict,
  SCHEMA_VERSION,
  serve,
} from "@kipi/base";
import type { Connection, NoteClass, NoteRow, Principal } from "@kipi/base";
import type { PlanItem } from "@kipi/core";
import { emptyState, SyncClient } from "@kipi/sync";

import type { Connect } from "../src/daemon.ts";

interface Peer {
  readonly on: Parameters<Connect>[0];
  open: boolean;
}

export class TestRecord {
  readonly sql = bunSql(new Database(":memory:", { strict: true }));
  readonly #peers = new Set<Peer>();
  #now = Date.UTC(2026, 10, 14);
  #ids = 0;
  #signatures = 0;
  readonly #events = new Set<() => void>();

  /** What every client may read: the person's view, or a connection's with fewer scopes. */
  reader: Principal;
  /** Who every client syncs as. */
  #actor = "laptop";

  constructor(reader: Principal = PERSON) {
    this.reader = reader;
    migrate(this.sql);
  }

  /** From now on every client syncs as a new CLI connection: at the floor, or with the sensitive scope. */
  asConnection(sensitive = false): Connection {
    const { id } = connect(this.sql, { kind: "cli" }, this.#now);
    // As a passkey grant would leave it; the grant's own checks are packages/base's to test.
    if (sensitive) this.sql.all("UPDATE connections SET sensitive = 1 WHERE id = ?", id);
    const connection = getConnection(this.sql, id)!;
    this.#actor = `connection:${id}`;
    this.reader = principalOf(connection);
    return connection;
  }

  /** Tightens the connection clients sync as, as the site would; they read with it from their next hello. */
  restrict(connectionId: string, change: Parameters<typeof restrict>[2]): void {
    const result = restrict(this.sql, connectionId, change);
    if (!("connection" in result)) throw new Error(result.error);
    this.reader = principalOf(result.connection);
  }

  /** A note made in the record directly, as the site would. */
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

  /** Sets a note's class in the record, as the site would, and pushes the change to every client. */
  classify(id: string, cls: NoteClass): void {
    const before = currentSeq(this.sql);
    const baseRev = getNote(this.sql, id)?.rev ?? 0;
    mutate(this.sql, { op: "classify", noteId: id, baseRev, class: cls }, { actor: "site", now: this.#now });
    const pushed = changesSince(this.sql, before, this.reader);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message(pushed));
  }

  /**
   * Stands a note in for one from an older version of the record, of the class it had then, as no write can now
   * leave it; the clients that load after see it as it was.
   */
  stale(id: string, path: string, raw: string, cls: NoteClass): void {
    mutate(this.sql, { op: "create", path, raw, class: cls }, { actor: "site", now: this.#now });
    this.sql.all("UPDATE notes SET class = ? WHERE id = ?", cls, id);
  }

  /** Runs the grades migration and the ones after it again, as a deploy waking the record would, and pushes what changed. */
  migrateGrades(): void {
    const before = currentSeq(this.sql);
    this.sql.all("ALTER TABLE files DROP COLUMN pageImages");
    this.sql.all("ALTER TABLE audit DROP COLUMN searched");
    this.sql.all("DROP TABLE last_searches");
    this.sql.all("ALTER TABLE approvals DROP COLUMN requesters");
    this.sql.all("ALTER TABLE connections DROP COLUMN directReads");
    this.sql.all("DROP INDEX audit_created");
    this.sql.all("ALTER TABLE audit DROP COLUMN createdNote");
    this.sql.all("ALTER TABLE audit DROP COLUMN successSeq");
    this.sql.all("DROP TABLE export_rows");
    this.sql.all("DROP TABLE exports");
    this.sql.all("UPDATE meta SET value = ? WHERE key = 'schemaVersion'", String(SCHEMA_VERSION - 9));
    migrate(this.sql);
    const pushed = changesSince(this.sql, before, this.reader);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message(pushed));
  }

  /** Moves a note in the record, as the site or an agent would, and pushes the change to every client. */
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

  /** Marks a note's title as checked, as the person would on the site with their passkey, and pushes it. */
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

  /** The plans waiting for the person, as the site's Approvals page lists them. */
  waiting(): ReturnType<typeof waitingPlans> {
    return waitingPlans(this.sql);
  }

  /** The person signs each waiting plan on the site, and the record tells every open socket. */
  approveWaiting(): void {
    const approvals = this.waiting().map((plan) => ({
      planHash: plan.planHash,
      approvalId: this.#sign(plan.items),
    }));
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message({ type: "approved", approvals }));
  }

  /** A passkey signature the DO has checked, recorded over `items`. */
  #sign(items: ReadonlyArray<PlanItem>): string {
    const signature = { credentialId: "passkey", counter: ++this.#signatures, assertion: "{}" };
    const approved = recordApproval(this.sql, items, signature, this.#now);
    if (!("approvalId" in approved)) throw new Error(approved.error);
    return approved.approvalId;
  }

  note(id: string): NoteRow | undefined {
    return getNote(this.sql, id);
  }

  byPath(path: string): NoteRow | undefined {
    return getNoteByPath(this.sql, path);
  }

  /**
   * From now on every note needs a title, as a record's manifest can require, and every open socket hears the
   * manifest changed, as the DO tells them.
   */
  requireTitles(): void {
    const manifest =
      "schema_version: 1\ntypes:\n  Note:\n    version: 1\n    fields:\n      title: {kind: text, required: true}\n";
    this.sql.all("INSERT INTO schema (version, manifest) VALUES (1, ?)", manifest);
    for (const peer of this.#peers) this.#later(peer, () => peer.on.message({ type: "manifest" }));
  }

  liveCount(): number {
    return this.sql.all<{ n: number }>("SELECT count(*) AS n FROM notes WHERE deletedAt IS NULL")[0]?.n ?? 0;
  }

  /** Resolves on the next message delivered to anyone. */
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

  /** How many sockets clients have opened. */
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

  /** Another client of the record (the site, a phone), connected and catching up. */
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
