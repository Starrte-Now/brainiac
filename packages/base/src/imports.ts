// Imports (docs/product/onboarding.md): what `brainiac import` sends, the notes it read from a LinkedIn export or an
// OKF vault (packages/core/src/imports.ts) and the text of a CV. Each note waits as a proposal for the person,
// whatever the connection's level: they look at what came in before it counts. Inbox text is raw input, added the
// way `add` adds it. What the record already has is left out, so importing the same files again changes nothing:
// a note the caller can see, or an open proposal, of the same type with the same key fields (the type's `key`, else
// its title), or an inbox item with the same text.
import {
  BUILT_IN_TYPES,
  holdsGrades,
  isUlid,
  NoteParseError,
  normalizePath,
  parseNote,
  patch,
  PathError,
  sameValue,
  splitNote,
  ulid,
} from "@brainiac/core";
import type { PlanItem } from "@brainiac/core";

import { principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { manifestOf } from "./hold.ts";
import { mutate } from "./mutate.ts";
import type { Context, MutationResult } from "./mutate.ts";
import { freeAt, freePath, getNote, listNotes } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { project } from "./project.ts";
import type { Sql } from "./sql.ts";

export interface ImportNote {
  /** The whole markdown, with a `type`. Its `id` is kept if the record has no note with it, and given otherwise. */
  readonly raw: string;
  /** Where it goes; the end of its id is added when a note or an open proposal has the path. */
  readonly path?: string;
  readonly sensitive?: boolean;
}

export interface ImportText {
  readonly text: string;
  readonly sensitive?: boolean;
}

export type Imported =
  /**
   * `of`: the path of the note, proposal or inbox item it matches. `differs`: the fields both set to different
   * values, so the person hears that two copies disagree (a CGPA of 3.71 here, 3.74 there) rather than one
   * being kept in silence.
   */
  | {
      readonly status: "duplicate";
      readonly path?: string;
      readonly of: string;
      readonly differs?: ReadonlyArray<string>;
      readonly message?: string;
    }
  | { readonly path?: string; readonly result: MutationResult };

const fold = (value: unknown) =>
  typeof value === "string" ? value.normalize("NFKC").toLowerCase().trim() : value;

/**
 * What makes two notes of a type one item: its key's values when it has a key and they are all set, else its title,
 * else where it is (a template nobody named yet), so importing it again doesn't propose it again.
 */
function identity(
  keys: Readonly<Record<string, ReadonlyArray<string>>>,
  data: Readonly<Record<string, unknown>>,
  path: string | undefined,
) {
  const type = data["type"];
  if (typeof type !== "string") return undefined;
  const key = keys[type];
  const values = key?.map((field) => data[field]);
  if (key && values?.every((value) => value !== undefined && value !== null))
    return JSON.stringify([type, key, values.map(fold)]);
  if (typeof data["title"] === "string") return JSON.stringify([type, "title", fold(data["title"])]);
  return path === undefined ? undefined : JSON.stringify([type, "path", fold(path)]);
}

/**
 * A note with neither key, title nor path is one item by everything it says: the same fields and text sent twice
 * is the same note, or each import of it would propose it again.
 */
const sameText = (data: Readonly<Record<string, unknown>>, body: string) => {
  const { id: _id, verified: _verified, ...says } = data;
  return JSON.stringify(["text", says, body.trim()]);
};

/** Fields that say nothing about the item itself: its id here, the label it goes by, and who checked which values. */
const NOT_ITS_VALUES = new Set(["id", "title", "verified"]);

/** The fields `a` and `b` both set, to different values. */
const differing = (a: Readonly<Record<string, unknown>>, b: Readonly<Record<string, unknown>>) =>
  Object.keys(a).filter(
    (field) =>
      !NOT_ITS_VALUES.has(field) &&
      a[field] !== undefined &&
      a[field] !== null &&
      b[field] !== undefined &&
      b[field] !== null &&
      !sameValue(fold(a[field]), fold(b[field])),
  );

const after = (item: PlanItem): Record<string, unknown> =>
  Object.fromEntries(Object.entries(item.patch.fields).map(([field, change]) => [field, change.after]));

/**
 * Imports `notes` and `inbox` as `ctx`'s connection, one transaction each, in order. Notes are proposed at the
 * connection's level or propose, whichever is lower: a read-level connection is refused, and a write-level one
 * still only proposes. A sensitive note needs the sensitive scope. Duplicates are found among what `ctx` may see, so
 * the answer never tells of a hidden note.
 */
export function importInto(
  sql: Sql,
  { notes, inbox }: { readonly notes: ReadonlyArray<ImportNote>; readonly inbox: ReadonlyArray<ImportText> },
  ctx: Context & { readonly connection: Connection },
): Array<Imported> {
  const reader = principalOf(ctx.connection);
  const connection: Connection = {
    ...ctx.connection,
    level: ctx.connection.level === "read" ? "read" : "propose",
  };
  const types = { ...BUILT_IN_TYPES, ...manifestOf(sql)?.types };
  const keys = Object.fromEntries(
    Object.entries(types).flatMap(([name, spec]) => (spec.key ? [[name, spec.key]] : [])),
  );
  // Every item the caller may see, by identity, to the path that has it and what it says.
  const known = new Map<string, { path: string; data: Readonly<Record<string, unknown>> }>();
  const learn = (id: string | undefined, path: string, data: Readonly<Record<string, unknown>>) => {
    if (id !== undefined && !known.has(id)) known.set(id, { path, data });
  };
  for (const note of listNotes(sql))
    if (project(note, reader)) {
      const data = JSON.parse(note.fm);
      learn(identity(keys, data, note.path), note.path, data);
      if (identity(keys, data, undefined) === undefined)
        learn(sameText(data, splitNote(note.raw).body), note.path, data);
    }
  const proposedIds = new Set<string>();
  for (const row of sql.all<{ patch: string }>(
    "SELECT patch FROM proposals WHERE status = 'open' AND kind = 'change'",
  ))
    for (const item of JSON.parse(row.patch) as Array<PlanItem>) {
      if (item.baseRev !== 0 || item.patch.live?.after !== true) continue;
      proposedIds.add(item.noteId);
      const data = after(item);
      if (!project({ class: item.class, type: String(data["type"]) }, reader)) continue;
      learn(identity(keys, data, item.path), item.path, data);
      if (identity(keys, data, undefined) === undefined)
        learn(sameText(data, item.patch.body?.after ?? ""), item.path, data);
    }

  const results: Array<Imported> = [];
  for (const note of notes) {
    let data: Readonly<Record<string, unknown>>;
    try {
      data = parseNote(note.raw).data;
    } catch (error) {
      if (!(error instanceof NoteParseError)) throw error;
      results.push(invalid(note.path, "front-matter", error.message));
      continue;
    }
    // A note holding grades is made sensitive whatever the caller said (mutate.ts).
    const sensitive = note.sensitive === true || holdsGrades(data);
    if (sensitive && !reader.sensitive) {
      results.push({ ...(note.path !== undefined && { path: note.path }), result: BLIND });
      continue;
    }
    if (typeof data["type"] !== "string") {
      results.push(invalid(note.path, "type", "A note needs a type. Example: type: Role"));
      continue;
    }
    const twin = identity(keys, data, note.path) ?? sameText(data, splitNote(note.raw).body);
    const seen = known.get(twin);
    const given = data["id"];
    const same = typeof given === "string" && isUlid(given) ? getNote(sql, given) : undefined;
    const has =
      seen ??
      (same && same.deletedAt === null && project(same, reader)
        ? { path: same.path, data: JSON.parse(same.fm) as Readonly<Record<string, unknown>> }
        : undefined);
    if (has !== undefined) {
      const differs = differing(data, has.data);
      results.push({
        status: "duplicate",
        ...(note.path !== undefined && { path: note.path }),
        of: has.path,
        ...(differs.length > 0 && {
          differs,
          message: `It is the same item as ${has.path}, but the two disagree on ${differs.join(", ")}. Nothing changed: ask the person which is right.`,
        }),
      });
      continue;
    }
    // A note's own id is kept unless another note (even a deleted or hidden one) or an open proposal has it.
    const id =
      typeof given === "string" && isUlid(given) && !same && !proposedIds.has(given) ? given : ulid(ctx.now);
    let path: string;
    try {
      if (note.path !== undefined && !note.path.toLowerCase().endsWith(".md"))
        throw new PathError(`A note's path ends in .md: ${note.path}`);
      path =
        note.path === undefined
          ? freePath(sql, data["type"], typeof data["title"] === "string" ? data["title"] : "", id)
          : freeAt(sql, normalizePath(note.path), id);
    } catch (error) {
      if (!(error instanceof PathError)) throw error;
      results.push(invalid(note.path, "path", error.message));
      continue;
    }
    const raw = id === given ? note.raw : patch(note.raw, [{ op: "set", path: ["id"], value: id }]);
    const result = mutate(
      sql,
      { op: "create", path, raw, class: sensitive ? "sensitive" : "normal" },
      { ...ctx, connection },
    );
    if (result.status === "proposed") known.set(twin, { path, data });
    if (result.status === "proposed") proposedIds.add(id);
    results.push({ path, result });
  }

  // Inbox items the caller may see, by their text. Ones filed or deleted since count while the record still has
  // them (a tombstone, 30 days): a CV sent again after it was filed must not go through the inbox a second time.
  const texts = new Map<string, { path: string; gone: boolean }>();
  for (const item of sql.all<NoteRow>(
    "SELECT * FROM notes WHERE type = 'InboxItem' ORDER BY deletedAt IS NOT NULL, path",
  )) {
    const body = splitNote(item.raw).body.trim();
    if (project(item, reader) && !texts.has(body))
      texts.set(body, { path: item.path, gone: (item.deletedAt ?? null) !== null });
  }
  for (const { text, sensitive } of inbox) {
    if (sensitive && !reader.sensitive) {
      results.push({ result: BLIND });
      continue;
    }
    const twin = texts.get(text.trim());
    if (twin !== undefined) {
      results.push({
        status: "duplicate",
        of: twin.path,
        ...(twin.gone && {
          message: "This text was in the inbox before, and has been filed or deleted since.",
        }),
      });
      continue;
    }
    const id = ulid(ctx.now);
    const path = `inbox/${id.toLowerCase()}.md`;
    const raw =
      patch("", [
        { op: "set", path: ["id"], value: id },
        { op: "set", path: ["type"], value: "InboxItem" },
      ]) + text;
    // Not as the connection, like add: an inbox item is raw input, so it never waits as a proposal. The actor
    // still says who added it, and the approval list still applies.
    const result = mutate(
      sql,
      { op: "create", path, raw, class: sensitive ? "sensitive" : "normal" },
      { actor: ctx.actor, now: ctx.now, reader },
    );
    if (result.status === "applied") texts.set(text.trim(), { path, gone: false });
    results.push({ path, result });
  }
  return results;
}

// It couldn't see what it made, nor tell next time that the record has it.
const BLIND: MutationResult = {
  status: "forbidden",
  reason:
    "This connection can't see sensitive notes, so it can't import one. Grant it the sensitive scope on the account page, then import again.",
};

const invalid = (path: string | undefined, field: string, message: string): Imported => ({
  ...(path !== undefined && { path }),
  result: { status: "invalid", issues: [{ field, message }] },
});
