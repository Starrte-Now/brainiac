import { deepEqual, splitNote } from "@kipi/core";
import type { Diff, Fields, YamlValue } from "@kipi/core";

import { fieldsOf } from "./notes.ts";
import type { NoteClass, NoteRow } from "./notes.ts";

export interface State {
  readonly data: Fields;
  readonly body: string;
  readonly live: boolean;
  readonly class?: NoteClass;
  readonly path?: string;
}

const NOTHING: State = { data: {}, body: "", live: false };

export const stateOf = (
  note: Pick<NoteRow, "raw" | "fm" | "deletedAt" | "class" | "path"> | undefined,
): State =>
  note
    ? {
        data: fieldsOf(note),
        body: splitNote(note.raw).body,
        live: note.deletedAt === null,
        class: note.class,
        path: note.path,
      }
    : NOTHING;

export const side = <T>(
  key: "before" | "after",
  has: boolean,
  value: T | undefined,
): { readonly before?: T; readonly after?: T } =>
  !has || value === undefined ? {} : key === "before" ? { before: value } : { after: value };

export function diff(before: State, after: State): Diff {
  const fields: Record<string, { before?: YamlValue; after?: YamlValue }> = {};
  for (const key of new Set([...Object.keys(before.data), ...Object.keys(after.data)])) {
    const had = Object.hasOwn(before.data, key);
    const has = Object.hasOwn(after.data, key);
    if (had === has && deepEqual(before.data[key], after.data[key])) continue;
    fields[key] = { ...side("before", had, before.data[key]), ...side("after", has, after.data[key]) };
  }
  return {
    fields,
    ...(before.body !== after.body && { body: { before: before.body, after: after.body } }),
    ...(before.live !== after.live && { live: { before: before.live, after: after.live } }),
    ...(before.class &&
      after.class &&
      before.class !== after.class && { class: { before: before.class, after: after.class } }),
    ...(before.path !== undefined &&
      after.path !== undefined &&
      before.path !== after.path && { path: { before: before.path, after: after.path } }),
  };
}
