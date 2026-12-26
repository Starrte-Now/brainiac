import { isUlid, patch, str } from "@kipi/core";
import type { Fields, PatchOp } from "@kipi/core";

import { mutate } from "./mutate.ts";
import type { Context, Forbidden } from "./mutate.ts";
import { freeAt, freePath, getNote } from "./notes.ts";
import type { Sql } from "./sql.ts";

export interface TypedNote {
  /** Made where it is typed, so one sent twice is kept once. */
  readonly id: string;
  readonly type: string;
  readonly fields: Fields;
  readonly text: string;
}

/**
 * Keeps a fact the person typed in, in the folder of its type. It goes to the record at once and not through the tab's
 * queue: a score is sensitive, and what a tab still has to send is kept on the device.
 */
export function keepTyped(
  sql: Sql,
  { id, type, fields, text }: TypedNote,
  ctx: Context,
): { readonly noteId: string } | Forbidden | { readonly error: string } {
  if (ctx.connection !== undefined) return { status: "forbidden", reason: "Only you type here." };
  if (!isUlid(id)) return { error: "Reload Kipi, then add this again." };
  if (getNote(sql, id)) return { noteId: id };
  const title = str(fields["title"])?.trim();
  if (!title) return { error: "Give it a name." };
  const ops: Array<PatchOp> = [];
  for (const [name, value] of Object.entries(fields)) {
    if (name === "id" || name === "type" || name === "verified")
      return { error: `${name} can't be set here.` };
    ops.push({ op: "set", path: [name], value });
  }
  const raw = patch("", [
    { op: "set", path: ["id"], value: id },
    { op: "set", path: ["type"], value: type },
    ...ops,
    ...(text.trim() === "" ? [] : [{ op: "body", content: `${text.trim()}\n` } as const]),
  ]);
  // A passport is private whether or not the record has learned that type yet.
  const document = type === "IdDocument";
  const free = freePath(sql, type, title, id);
  const path = document && !free.includes("/") ? freeAt(sql, `identity/${free}`, id) : free;
  const result = mutate(sql, { op: "create", path, raw, class: document ? "sensitive" : "normal" }, ctx);
  if (result.status === "applied") return { noteId: id };
  return {
    error:
      result.status === "invalid"
        ? result.issues.map(({ message }) => message).join(" ")
        : "That couldn't be saved. Try again.",
  };
}
