import { DatabaseSync } from "node:sqlite";

import { patch } from "@kipi/core";
import type { ClientMessage, ServerMessage } from "@kipi/core";
import { getNote, migrate, mutate, PERSON, purge, serve } from "@kipi/base";
import type { NoteRow, Sql } from "@kipi/base";
import { nodeSql } from "@kipi/base/node";

import { emptyState, SyncClient } from "../src/index.ts";
import type { State, Store } from "../src/index.ts";

interface Link {
  up: Array<ClientMessage>;
  down: Array<ServerMessage>;
  connected: boolean;
}

export interface Device {
  readonly name: string;
  readonly client: SyncClient;
  readonly link: Link;
  actor: string;
}

const migrated = (() => {
  const db = new DatabaseSync(":memory:");
  migrate(nodeSql(db));
  return db.serialize();
})();

export class World {
  readonly sql: Sql;
  readonly devices: Array<Device> = [];
  #ids = 0;
  #now = Date.UTC(2026, 10, 14);

  constructor() {
    const db = new DatabaseSync(":memory:");
    db.deserialize(migrated);
    this.sql = nodeSql(db);
  }

  seed(id: string, path: string, body = "## Log\n\nstart\n", cls: "normal" | "sensitive" = "normal"): void {
    const raw = `---\nid: ${id}\ntype: Note\ntitle: "${path}"\n---\n${body}`;
    mutate(this.sql, { op: "create", path, raw, class: cls }, { actor: "site", now: this.#now });
  }

  seedRaw(path: string, raw: string): void {
    mutate(this.sql, { op: "create", path, raw, class: "normal" }, { actor: "site", now: this.#now });
  }

  later(ms: number): void {
    this.#now += ms;
    purge(this.sql, this.#now);
  }

  device(name: string, state: State = emptyState(this.newClientId()), store?: Store): Device {
    const link: Link = { up: [], down: [], connected: false };
    const client = new SyncClient(state, {
      send: (message) => link.connected && link.up.push(message),
      newClientId: () => this.newClientId(),
      schemaVersion: 1,
      appVersion: "test",
      ...(store && { store }),
    });
    const device = { name, client, link, actor: "human" };
    this.devices.push(device);
    return device;
  }

  async restart(device: Device, store: Store): Promise<Device> {
    this.retire(device);
    return this.device(device.name, (await store.load()) ?? emptyState(this.newClientId()), store);
  }

  retire(device: Device): void {
    this.disconnect(device);
    this.devices.splice(this.devices.indexOf(device), 1);
  }

  newClientId(): string {
    return `client-${++this.#ids}`;
  }

  connect(device: Device): void {
    device.link.connected = true;
    device.client.connect();
  }

  disconnect(device: Device): void {
    Object.assign(device.link, { up: [], down: [], connected: false });
    device.client.disconnect();
  }

  up(device: Device, pick = 0): boolean {
    const [message] = device.link.up.splice(pick % Math.max(device.link.up.length, 1), 1);
    if (!message) return false;
    const { replies, push } = serve(this.sql, message, { actor: device.actor, now: ++this.#now }, PERSON);
    device.link.down.push(...replies);
    const pushed = push?.(PERSON);
    if (pushed) for (const other of this.devices) if (other.link.connected) other.link.down.push(pushed);
    return true;
  }

  down(device: Device, pick = 0): boolean {
    const [message] = device.link.down.splice(pick % Math.max(device.link.down.length, 1), 1);
    if (!message) return false;
    device.client.receive(message);
    return true;
  }

  settle(): void {
    for (const device of this.devices) if (!device.link.connected) this.connect(device);
    for (let round = 0; round < 10_000; round++) {
      let moved = false;
      for (const device of this.devices) moved = this.up(device) || this.down(device) || moved;
      if (!moved) return;
    }
    throw new Error("the network never went quiet");
  }

  live(): Map<string, { rev: number; raw: string }> {
    const rows = this.sql.all<NoteRow>("SELECT * FROM notes WHERE deletedAt IS NULL");
    return new Map(rows.map((row) => [row.id, { rev: row.rev, raw: row.raw }]));
  }

  note(id: string): NoteRow | undefined {
    return getNote(this.sql, id);
  }

  reverts(): Array<[string, string, unknown]> {
    const rows = this.sql.all<{ noteId: string; patch: string }>(
      "SELECT noteId, patch FROM revisions ORDER BY noteId, rev",
    );
    const replaced = new Map<string, Set<unknown>>();
    const found: Array<[string, string, unknown]> = [];
    for (const row of rows) {
      const fields: Record<string, { before?: unknown; after?: unknown }> = JSON.parse(row.patch).fields;
      for (const [field, change] of Object.entries(fields)) {
        const seen = replaced.get(`${row.noteId}/${field}`) ?? new Set();
        if ("after" in change && seen.has(change.after)) found.push([row.noteId, field, change.after]);
        if ("before" in change) seen.add(change.before);
        replaced.set(`${row.noteId}/${field}`, seen);
      }
    }
    return found;
  }

  kept(noteId: string, token: string): boolean {
    const [hit] = this.sql.all<{ n: number }>(
      `SELECT (SELECT count(*) FROM revisions WHERE noteId = ?1 AND instr(raw, ?2) > 0)
            + (SELECT count(*) FROM proposals WHERE noteId = ?1 AND instr(patch, ?2) > 0) AS n`,
      noteId,
      token,
    );
    return (hit?.n ?? 0) > 0;
  }
}

export function setField(device: Device, noteId: string, field: string, value: string): boolean {
  const text = device.client.working(noteId);
  if (text === undefined) return false;
  let edited: string;
  try {
    edited = patch(text, [{ op: "set", path: [field], value }]);
  } catch {
    return false;
  }
  device.client.edit(noteId, edited);
  return true;
}

export function addLine(device: Device, noteId: string, line: string): boolean {
  const text = device.client.working(noteId);
  if (text === undefined) return false;
  device.client.edit(noteId, `${text}${line}\n`);
  return true;
}
