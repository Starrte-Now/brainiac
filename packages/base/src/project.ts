import { pathKey } from "@brainiac/core";
import type { Selection } from "@brainiac/core";
import type { NoteRow } from "./notes.ts";

/**
 * Who is reading, as the record knows it from the session or the connection's own row, never from the request:
 * the person, or a connection with its scopes (`principalOf`). Secrets are no part of it, since no read surface
 * returns them.
 */
export interface Principal {
  /** The owner’s selection. An empty selection permits nothing. */
  readonly selection?: Selection;
  /** May see sensitive notes: the person, or a connection granted the sensitive scope (off by default). */
  readonly sensitive: boolean;
  /** A token's type scope ("Education and Roles only"): notes of these types only. Absent means every type. */
  readonly types?: ReadonlyArray<string>;
}

/** The person themself, on the site or a device of theirs: every class. */
export const PERSON: Principal = { sensitive: true };

/**
 * The one permission check for every read surface (docs/internals/retrieval.md): the note as `principal`
 * may see it, or `undefined` when it may not see it at all. The sync feed, search and `canSee` use it, and every
 * tool, resource, file URL, cache and proposal (which holds its note's values) must; `getNote` and `listNotes` don't, so whatever answers a reader with
 * their rows passes each one through here.
 * shortcut: a note is seen whole or not at all, since the manifest marks no field sensitive on its own; a field
 * class there would need chunk families per field too.
 */
export function project<N extends Pick<NoteRow, "class" | "type"> & Partial<Pick<NoteRow, "id" | "path">>>(
  note: N | undefined,
  principal: Principal,
): N | undefined {
  if (!note) return undefined;
  // Any class but normal needs the scope, so a class added later starts hidden.
  if (note.class !== "normal" && !principal.sensitive) return undefined;
  if (principal.types && !principal.types.includes(note.type ?? "")) return undefined;
  const selection = principal.selection;
  if (
    selection &&
    !(note.id && selection.notes.includes(note.id)) &&
    !(note.type && selection.types.includes(note.type)) &&
    !(
      note.path &&
      selection.folders.some((folder) => pathKey(note.path ?? "").startsWith(pathKey(folder) + "/"))
    )
  )
    return undefined;
  return note;
}
