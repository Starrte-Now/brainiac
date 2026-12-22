import { createHash } from "node:crypto";

import { pathKey, merge, NoteParseError, parseNote } from "@kipi/core";
import type {
  ClientMessage,
  Diff,
  Fields,
  Hello,
  Mutate,
  NoteState,
  Result,
  ServerMessage,
} from "@kipi/core";

import { alsoRequested, unused } from "./approvals.ts";
import { connectionOf } from "./connections.ts";
import { mutate, propose } from "./mutate.ts";
import type { Context, MutationResult } from "./mutate.ts";
import { getNote, TOMBSTONE_MS } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { proposalNotes } from "./proposals.ts";
import { project } from "./project.ts";
import type { Principal } from "./project.ts";
import { fromJson, toJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export interface Disclosed {
  seq: number;
  readonly revisions: Map<string, number>;
}

interface ClientRow {
  readonly highWater: number;
  readonly ackedUpTo: number;
  readonly reader: string | null;
}

export function currentSeq(sql: Sql): number {
  const [row] = sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'seq'");
  return row ? Number(row.value) : 0;
}

const stateOf = (note: NoteRow): NoteState =>
  note.deletedAt === null
    ? {
        noteId: note.id,
        seq: note.seq,
        deleted: false,
        rev: note.rev,
        path: note.path,
        raw: note.raw,
        class: note.class,
      }
    : { noteId: note.id, seq: note.seq, deleted: true };

const withheld = (note: Pick<NoteRow, "id" | "seq">): NoteState => ({
  noteId: note.id,
  seq: note.seq,
  deleted: true,
  withheld: true,
});

/** The purged notes the feed still names, and whether each was sensitive when it went. */
const purgedSince = (sql: Sql, cursor: number) =>
  sql.all<{ id: string; seq: number; sensitive: number }>(
    `SELECT noteId AS id, max(seq) AS seq, max(sensitive) AS sensitive FROM changes
     WHERE seq > ? AND noteId NOT IN (SELECT id FROM notes) GROUP BY noteId`,
    cursor,
  );

export function changesSince(
  sql: Sql,
  cursor: number | null,
  reader: Principal,
  attempt: number | null = null,
  disclosed?: Disclosed,
): ServerMessage {
  if (reader.selection && disclosed && cursor !== null) {
    const from = disclosed.seq;
    const items: Array<NoteState> = [];
    for (const note of sql.all<NoteRow>("SELECT * FROM notes WHERE seq > ? ORDER BY seq", cursor)) {
      if (note.deletedAt === null && project(note, reader)) {
        disclosed.revisions.set(note.id, note.rev);
        items.push(stateOf({ ...note, seq: from + 1 }));
      } else if (disclosed.revisions.delete(note.id)) items.push(withheld({ id: note.id, seq: from + 1 }));
    }
    for (const row of sql.all<{ id: string }>(
      "SELECT DISTINCT noteId AS id FROM changes WHERE seq > ? AND noteId NOT IN (SELECT id FROM notes)",
      cursor,
    ))
      if (disclosed.revisions.delete(row.id)) items.push(withheld({ id: row.id, seq: from + 1 }));
    if (items.length) disclosed.seq++;
    return { type: "changes", from, to: disclosed.seq, items };
  }
  if (reader.selection) {
    const notes = sql
      .all<NoteRow>("SELECT * FROM notes WHERE deletedAt IS NULL ORDER BY id")
      .flatMap((note) => (project(note, reader) ? [stateOf({ ...note, seq: 0 })] : []));
    return { type: "snapshot", selected: true, seq: 0, notes, attempt };
  }
  const seq = currentSeq(sql);
  const [oldest] = sql.all<{ seq: number | null }>("SELECT min(seq) AS seq FROM changes");
  const reaches =
    cursor !== null && cursor <= seq && (cursor === seq || (oldest?.seq ?? Infinity) <= cursor + 1);
  if (!reaches) {
    const notes = sql.all<NoteRow>("SELECT * FROM notes ORDER BY seq");
    return {
      type: "snapshot",
      seq,
      notes: [
        ...notes.flatMap((note) =>
          !project(note, reader) ? [withheld(note)] : note.deletedAt === null ? [stateOf(note)] : [],
        ),
        ...purgedSince(sql, 0).flatMap((row) => (row.sensitive && !reader.sensitive ? [withheld(row)] : [])),
      ],
      attempt,
    };
  }
  const notes = sql.all<NoteRow>("SELECT * FROM notes WHERE seq > ? ORDER BY seq", cursor);
  const items = [
    ...notes.map((note) => (project(note, reader) ? stateOf(note) : withheld(note))),
    ...purgedSince(sql, cursor).map((row) =>
      row.sensitive && !reader.sensitive
        ? withheld(row)
        : { noteId: row.id, seq: row.seq, deleted: true as const },
    ),
  ];
  return { type: "changes", from: cursor, to: seq, items };
}

function asSeen(sql: Sql, result: Result, about: string | null, reader: Principal, replay = true): Result {
  if (
    reader.selection &&
    (result.needsApproval
      ? !proposalNotes(
          sql,
          { kind: "change", patch: toJson(result.needsApproval.items), noteId: about },
          reader,
        )
      : (replay && (!result.ok || result.conflict)) ||
        about === null ||
        !project(getNote(sql, about), reader))
  ) {
    const { type, clientId, clientSeq, changeId } = result;
    const ok = result.ok && !result.conflict;
    return { type, clientId, clientSeq, changeId, ok, ...(!ok && { error: "This change is unavailable." }) };
  }
  if (about === null || project(getNote(sql, about), reader)) return result;
  const { type, clientId, clientSeq, changeId, ok, rev } = result;
  return {
    type,
    clientId,
    clientSeq,
    changeId,
    ok,
    ...(rev !== undefined && { rev }),
    ...(!ok && { error: `No note with id ${about}.` }),
  };
}

export function approvalsFor(sql: Sql, actor: string, reader: Principal, hash?: string) {
  return unused(
    sql,
    reader.selection
      ? (row) =>
          (row.actor === actor || alsoRequested(row, actor)) &&
          !!proposalNotes(sql, { kind: "change", patch: row.items, noteId: null }, reader)
      : undefined,
    hash,
  );
}

function acknowledge(sql: Sql, clientId: string, ackedUpTo: number): void {
  sql.all("UPDATE clients SET ackedUpTo = max(ackedUpTo, ?) WHERE clientId = ?", ackedUpTo, clientId);
  sql.all("DELETE FROM results WHERE clientId = ? AND clientSeq <= ?", clientId, ackedUpTo);
}

const reset = (message: Mutate, reason: string): ServerMessage => ({
  type: "reset",
  clientId: message.clientId,
  clientSeq: message.clientSeq,
  reason,
});

function claim(sql: Sql, clientId: string, actor: string): boolean {
  sql.all("INSERT OR IGNORE INTO clients (clientId, actor) VALUES (?, ?)", clientId, actor);
  sql.all("UPDATE clients SET actor = ? WHERE clientId = ? AND actor IS NULL", actor, clientId);
  const [row] = sql.all<{ actor: string }>("SELECT actor FROM clients WHERE clientId = ?", clientId);
  return row?.actor === actor;
}

const taken = (clientId: string): ServerMessage => ({
  type: "reset",
  clientId,
  reason: "This client id belongs to another connection.",
});

export function hello(
  sql: Sql,
  message: Hello,
  ctx: Pick<Context, "actor" | "now">,
  reader: Principal,
): Array<ServerMessage> {
  const key = reader.selection
    ? "selected"
    : JSON.stringify([reader.sensitive, reader.types?.toSorted() ?? null]);
  return sql.transaction(() => {
    const [before] = sql.all<ClientRow>("SELECT * FROM clients WHERE clientId = ?", message.clientId);
    if (!claim(sql, message.clientId, ctx.actor)) return [taken(message.clientId)];
    sql.all(
      `INSERT INTO clients (clientId, lastSeenAt, appVersion, reader) VALUES (?, ?, ?, ?)
       ON CONFLICT (clientId) DO UPDATE SET lastSeenAt = excluded.lastSeenAt, appVersion = excluded.appVersion,
         reader = excluded.reader`,
      message.clientId,
      ctx.now,
      message.appVersion,
      key,
    );
    acknowledge(sql, message.clientId, message.ackedUpTo);
    const [client] = sql.all<ClientRow>("SELECT * FROM clients WHERE clientId = ?", message.clientId);
    const results = sql.all<{ result: Json<Result>; noteId: string | null }>(
      "SELECT result, noteId FROM results WHERE clientId = ? ORDER BY clientSeq",
      message.clientId,
    );
    const connection = connectionOf(sql, ctx.actor);
    const approvals = approvalsFor(sql, ctx.actor, reader);
    const [schema] = sql.all<{ manifest: string }>(
      "SELECT manifest FROM schema ORDER BY version DESC LIMIT 1",
    );
    return [
      {
        type: "welcome",
        clientId: message.clientId,
        highWater: client?.highWater ?? 0,
        ackedUpTo: client?.ackedUpTo ?? 0,
        ...(connection && {
          connection: {
            level: connection.level,
            sensitive: connection.sensitive,
            holdDays: connection.holdDays,
            ...(connection.selection && { selected: true as const }),
          },
          manifest: reader.selection ? null : (schema?.manifest ?? null),
        }),
      },
      changesSince(sql, before?.reader === key ? message.cursor : null, reader, message.attempt),
      ...results.map((row) => asSeen(sql, fromJson(row.result), row.noteId, reader)),
      ...(approvals.length > 0 ? [{ type: "approved", approvals } as const] : []),
    ];
  });
}

export function receive(sql: Sql, message: Mutate, ctx: Context, reader: Principal): ServerMessage {
  const digest = createHash("sha256")
    .update(JSON.stringify([message.changeId, message.noteId, message.baseRev, message.change]))
    .digest("hex");
  return sql.transaction(() => {
    if (!claim(sql, message.clientId, ctx.actor)) return taken(message.clientId);
    const [client] = sql.all<ClientRow>("SELECT * FROM clients WHERE clientId = ?", message.clientId);
    if (!client || message.ackedUpTo > client.highWater) {
      return reset(message, "This copy is ahead of what the record has seen from it.");
    }
    acknowledge(sql, message.clientId, message.ackedUpTo);
    if (message.clientSeq <= client.highWater) {
      const [stored] = sql.all<{ digest: string; result: Json<Result>; noteId: string | null }>(
        "SELECT digest, result, noteId FROM results WHERE clientId = ? AND clientSeq = ?",
        message.clientId,
        message.clientSeq,
      );
      if (stored?.digest === digest) return asSeen(sql, fromJson(stored.result), stored.noteId, reader);
      return reset(message, "Another device is using this client id.");
    }
    if (message.clientSeq > client.highWater + 1) {
      return { type: "gap", clientId: message.clientId, highWater: client.highWater };
    }
    const change = createHash("sha256")
      .update(JSON.stringify([message.changeId, message.noteId, message.change]))
      .digest("hex");
    const [landed] = sql.all<{ result: Json<Result>; noteId: string | null; digest: string | null }>(
      "SELECT result, noteId, digest FROM landed WHERE changeId = ?",
      message.changeId,
    );
    let result: Result;
    let about: string | null;
    if (landed && landed.digest !== change) {
      result = {
        type: "result",
        clientId: message.clientId,
        clientSeq: message.clientSeq,
        changeId: message.changeId,
        ok: false,
        error: "This change id was already used for another change.",
      };
      about = null;
    } else if (landed) {
      result = { ...fromJson(landed.result), clientId: message.clientId, clientSeq: message.clientSeq };
      about = landed.noteId;
    } else {
      result = apply(
        sql,
        message,
        { ...ctx, reader, ...(message.approvalId !== undefined && { approvalId: message.approvalId }) },
        reader,
      );
      about = getNote(sql, message.noteId) ? message.noteId : null;
      sql.all(
        "INSERT INTO landed (changeId, result, at, noteId, digest) VALUES (?, ?, ?, ?, ?)",
        message.changeId,
        toJson(result),
        ctx.now,
        about,
        change,
      );
    }
    sql.all("UPDATE clients SET highWater = ? WHERE clientId = ?", message.clientSeq, message.clientId);
    sql.all(
      "INSERT INTO results (clientId, clientSeq, digest, result, noteId) VALUES (?, ?, ?, ?, ?)",
      message.clientId,
      message.clientSeq,
      digest,
      toJson(result),
      about,
    );
    return asSeen(sql, result, about, reader, !!landed);
  });
}

const side = (data: Fields, key: string, name: "before" | "after") =>
  Object.hasOwn(data, key) ? { [name]: data[key] } : {};

function conflictDiff(theirs: string, mine: string, fields: ReadonlyArray<string>, body: boolean): Diff {
  const t = parseNote(theirs);
  const m = parseNote(mine);
  return {
    fields: Object.fromEntries(
      fields.map((key) => [key, { ...side(t.data, key, "before"), ...side(m.data, key, "after") }]),
    ),
    ...(body && { body: { before: t.body, after: m.body } }),
  };
}

function parseError(raw: string): string | undefined {
  try {
    parseNote(raw);
    return undefined;
  } catch (error) {
    if (error instanceof NoteParseError) return error.message;
    throw error;
  }
}

function refused(done: Omit<Result, "ok">, result: Exclude<MutationResult, { status: "applied" }>): Result {
  if (result.status === "needsApproval") {
    const { planHash, items } = result;
    return {
      ...done,
      ok: false,
      needsApproval: { planHash, items },
      error: "This needs your approval with a passkey: approve it in Kipi, under Approvals.",
    };
  }
  const error =
    result.status === "invalid"
      ? result.issues.map((issue) => issue.message).join(" ")
      : result.status === "forbidden"
        ? result.reason
        : result.status === "proposed"
          ? "This change waits as a proposal."
          : "The note changed.";
  return { ...done, ok: false, error };
}

function apply(sql: Sql, message: Mutate, ctx: Context, reader: Principal): Result {
  const { change, noteId } = message;
  const done = {
    type: "result",
    clientId: message.clientId,
    clientSeq: message.clientSeq,
    changeId: message.changeId,
  } as const;
  if (ctx.readOnly) return { ...done, ok: false, error: "This connection can only read." };
  const current = project(getNote(sql, noteId), reader);

  if (change.kind === "move") {
    if (!current) return { ...done, ok: false, error: `No note with id ${noteId}.` };
    const moved = mutate(sql, { op: "move", noteId, baseRev: current.rev, path: change.path }, ctx);
    return moved.status === "applied" ? { ...done, ok: true, rev: moved.rev } : refused(done, moved);
  }

  if (change.kind === "restore") {
    if (
      !current ||
      current.deletedAt === null ||
      current.deletedAt + TOMBSTONE_MS <= ctx.now ||
      current.rev !== change.rev
    )
      return { ...done, ok: false, restoreFailure: { gone: true } };
    if (reader.selection && change.rename !== undefined)
      return { ...done, ok: false, error: "Move this note on the site." };
    const paths = new Set(
      sql
        .all<{ path: string }>("SELECT path FROM notes WHERE deletedAt IS NULL")
        .map(({ path }) => pathKey(path)),
    );
    const alternate = (rename: number) => `${current.path.replace(/\.md$/i, "")}-restored-${rename}.md`;
    const path = change.rename === undefined ? current.path : alternate(change.rename);
    if (paths.has(pathKey(path))) {
      if (reader.selection) return { ...done, ok: false, error: "Cannot restore this note." };
      let rename = 1;
      while (paths.has(pathKey(alternate(rename)))) rename++;
      return { ...done, ok: false, restoreFailure: { path: alternate(rename), rename } };
    }
    const written = mutate(sql, { op: "put", noteId, baseRev: change.rev, raw: current.raw, path }, ctx);
    return written.status === "applied" ? { ...done, ok: true, rev: written.rev } : refused(done, written);
  }

  const unreadable = change.kind === "delete" ? undefined : parseError(change.raw);
  if (unreadable !== undefined) return { ...done, ok: false, error: unreadable };
  if (change.kind === "create" && !current) {
    const id = parseNote(change.raw).data["id"];
    if (id !== noteId) return { ...done, ok: false, error: "The note's id must match noteId." };
    const created = mutate(
      sql,
      { op: "create", path: change.path, raw: change.raw, class: change.class },
      ctx,
    );
    return created.status === "applied" ? { ...done, ok: true, rev: created.rev } : refused(done, created);
  }
  if (!current) return { ...done, ok: false, error: `No note with id ${noteId}.` };

  if (change.kind === "delete") {
    if (current.deletedAt !== null) return { ...done, ok: true, rev: current.rev };
    if (typeof change.base === "number" ? current.rev !== change.base : current.raw !== change.base) {
      const proposalId = propose(sql, noteId, { fields: {}, live: { before: true, after: false } }, ctx);
      return {
        ...done,
        ok: false,
        rev: current.rev,
        conflict: { proposalId, fields: [], body: false, deleted: true },
      };
    }
    const deleted = mutate(sql, { op: "delete", noteId, baseRev: current.rev }, ctx);
    return deleted.status === "applied" ? { ...done, ok: true, rev: deleted.rev } : refused(done, deleted);
  }

  const mine = change.raw;
  const base = change.kind === "put" && parseError(change.base) === undefined ? change.base : "";
  const merged = merge(base, mine, current.raw);
  if (merged.raw === current.raw && merged.fields.length === 0 && !merged.body) {
    return { ...done, ok: true, rev: current.rev };
  }
  const deleted = current.deletedAt !== null;
  const written = mutate(sql, { op: "put", noteId, baseRev: current.rev, raw: merged.raw }, ctx);
  if (written.status !== "applied") return refused(done, written);
  if (merged.fields.length === 0 && !merged.body && !deleted) return { ...done, ok: true, rev: written.rev };
  const diff = conflictDiff(current.raw, mine, merged.fields, merged.body);
  const proposalId = propose(
    sql,
    noteId,
    deleted ? { ...diff, live: { before: true, after: false } } : diff,
    ctx,
  );
  return {
    ...done,
    ok: true,
    rev: written.rev,
    conflict: { proposalId, fields: merged.fields, body: merged.body, deleted },
  };
}

export interface Served {
  readonly replies: ReadonlyArray<ServerMessage>;
  readonly push?: (reader: Principal, disclosed?: Disclosed) => ServerMessage;
}

export function serve(sql: Sql, message: ClientMessage, ctx: Context, reader: Principal): Served {
  if (message.type === "hello") return { replies: hello(sql, message, ctx, reader) };
  const before = currentSeq(sql);
  const reply = receive(sql, message, ctx, reader);
  const replies: Array<ServerMessage> = [reply];
  if (reply.type === "result" && reply.needsApproval) {
    const approvals = approvalsFor(sql, ctx.actor, reader, reply.needsApproval.planHash);
    if (approvals.length && approvals[0]?.approvalId !== message.approvalId)
      replies.push({ type: "approved", approvals });
  }
  return {
    replies,
    ...(currentSeq(sql) > before && {
      push: (other: Principal, disclosed?: Disclosed) => changesSince(sql, before, other, null, disclosed),
    }),
  };
}
