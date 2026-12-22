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
  str,
  ulid,
  startsSensitive,
} from "@kipi/core";
import type { Fields, PlanItem } from "@kipi/core";

import { principalOf } from "./connections.ts";
import type { Connection } from "./connections.ts";
import { manifestOf } from "./hold.ts";
import { mutate } from "./mutate.ts";
import type { Context, MutationResult } from "./mutate.ts";
import { fieldsOf, freeAt, freePath, getNote, listNotes } from "./notes.ts";
import type { NoteRow } from "./notes.ts";
import { project } from "./project.ts";
import { fromJson } from "./sql.ts";
import type { Json, Sql } from "./sql.ts";

export interface ImportNote {
  readonly raw: string;
  readonly path?: string;
  readonly sensitive?: boolean;
}

export interface ImportText {
  readonly text: string;
  readonly sensitive?: boolean;
}

export type Imported =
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

const DATED = /^\d{4}(?:-\d{2}){1,2}$/;

/** The same item with each of its key's dates known less well: 2025-07-01 is also 2025-07, and 2025. */
function vaguer(keys: Readonly<Record<string, ReadonlyArray<string>>>, data: Fields): Array<Fields> {
  const dates = (keys[str(data["type"]) ?? ""] ?? []).flatMap((field) => {
    const value = str(data[field]);
    return value !== undefined && DATED.test(value) ? [[field, value] as const] : [];
  });
  if (dates.length === 0) return [];
  return [7, 4].flatMap((length) => {
    const cut = {
      ...data,
      ...Object.fromEntries(dates.map(([field, value]) => [field, value.slice(0, length)])),
    };
    return dates.some(([, value]) => value.length > length) ? [cut] : [];
  });
}

/** Whether one is the other as far as both go, as 2025-07 and 2025-07-01 are. */
const agree = (a: unknown, b: unknown) =>
  typeof a === "string" &&
  typeof b === "string" &&
  (DATED.test(a) || DATED.test(b)) &&
  a.slice(0, b.length) === b.slice(0, a.length);

function identity(
  keys: Readonly<Record<string, ReadonlyArray<string>>>,
  data: Fields,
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

const sameText = (data: Fields, body: string) => {
  const { id: _id, verified: _verified, ...says } = data;
  return JSON.stringify(["text", says, body.trim()]);
};

const NOT_ITS_VALUES = new Set(["id", "title", "verified"]);

const differing = (a: Fields, b: Fields) =>
  Object.keys(a).filter(
    (field) =>
      !NOT_ITS_VALUES.has(field) &&
      a[field] !== undefined &&
      a[field] !== null &&
      b[field] !== undefined &&
      b[field] !== null &&
      !agree(a[field], b[field]) &&
      !sameValue(fold(a[field]), fold(b[field])),
  );

const after = (item: PlanItem): Fields =>
  Object.fromEntries(
    Object.entries(item.patch.fields).flatMap(([field, change]) =>
      change.after === undefined ? [] : [[field, change.after] as const],
    ),
  );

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
  const known = new Map<string, { path: string; data: Fields }>();
  const vague = new Map<string, { path: string; data: Fields }>();
  const learn = (id: string | undefined, path: string, data: Fields) => {
    if (id === undefined || known.has(id)) return;
    known.set(id, { path, data });
    for (const less of vaguer(keys, data)) {
      const loose = identity(keys, less, path);
      if (loose !== undefined && !vague.has(loose)) vague.set(loose, { path, data });
    }
  };
  for (const note of listNotes(sql))
    if (project(note, reader)) {
      const data = fieldsOf(note);
      learn(identity(keys, data, note.path), note.path, data);
      if (identity(keys, data, undefined) === undefined)
        learn(sameText(data, splitNote(note.raw).body), note.path, data);
    }
  const proposedIds = new Set<string>();
  for (const row of sql.all<{ patch: Json<ReadonlyArray<PlanItem>> }>(
    "SELECT patch FROM proposals WHERE status = 'open' AND kind = 'change'",
  ))
    for (const item of fromJson(row.patch)) {
      if (item.baseRev !== 0 || item.patch.live?.after !== true) continue;
      proposedIds.add(item.noteId);
      const data = after(item);
      if (!project({ class: item.class, type: str(data["type"]) ?? null }, reader)) continue;
      learn(identity(keys, data, item.path), item.path, data);
      if (identity(keys, data, undefined) === undefined)
        learn(sameText(data, item.patch.body?.after ?? ""), item.path, data);
    }

  const results: Array<Imported> = [];
  for (const note of notes) {
    let data: Fields;
    try {
      data = parseNote(note.raw).data;
    } catch (error) {
      if (!(error instanceof NoteParseError)) throw error;
      results.push(invalid(note.path, "front-matter", error.message));
      continue;
    }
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
    const seen =
      known.get(twin) ??
      vague.get(twin) ??
      vaguer(keys, data)
        .map((less) => known.get(identity(keys, less, note.path) ?? ""))
        .find((found) => found !== undefined);
    const given = data["id"];
    const same = typeof given === "string" && isUlid(given) ? getNote(sql, given) : undefined;
    const has =
      seen ??
      (same && same.deletedAt === null && project(same, reader)
        ? { path: same.path, data: fieldsOf(same) }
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
    if (!reader.sensitive && startsSensitive(data, path)) {
      // Not `path`: a renamed one would say a note it can't see is already there.
      results.push({ ...(note.path !== undefined && { path: note.path }), result: BLIND });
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

const BLIND: MutationResult = {
  status: "forbidden",
  reason:
    "This connection can't see sensitive notes, so it can't import one. Grant it the sensitive scope on the account page, then import again.",
};

const invalid = (path: string | undefined, field: string, message: string): Imported => ({
  ...(path !== undefined && { path }),
  result: { status: "invalid", issues: [{ field, message }] },
});
